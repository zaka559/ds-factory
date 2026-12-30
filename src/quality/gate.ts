import fs from 'node:fs';
import path from 'node:path';
import type { Job } from '../core/types.js';
import { verifyDesignApprovals } from '../core/approvals.js';
import { parsePlan } from '../core/contracts.js';
import { gitOut, worktreeClean, hasNewCommits } from '../core/git.js';
import { writeFileAtomic } from '../core/fs.js';
import { runCommandList, startDevServer, type CommandResult } from './checks.js';
import { DEFAULT_VIEWPORTS, type BrowserRunner } from './browser.js';
import { playwrightBrowserRunner } from './browser.js';
import { findFreePort } from './port.js';

export interface GateDeps {
  browserRunner?: BrowserRunner;
  checkTimeoutMs?: number;
  readyTimeoutMs?: number;
  writeReport?: boolean;
}

export interface GateEvidence {
  round: number;
  timestamp: string;
  ok: boolean;
  reasons: string[];
  approvalInvalid: boolean;
  protectedPaths: string[];
  cleanTree: boolean;
  newCommits: boolean;
  commands: Array<{ command: string; ok: boolean; code: number | null; timedOut: boolean; stdout?: string; stderr?: string }>;
  browser?: {
    ran: boolean;
    skippedReason?: string;
    routes?: string[];
    errors?: string[];
    shots?: string[];
  };
}

interface GateReport {
  ok: boolean;
  approvalInvalid: boolean;
  reasons: string[];
  evidence: GateEvidence;
  shots: string[];
  reportPath: string;
  markdown: string;
}

export function isProtectedPath(rel: string): boolean {
  const norm = rel.replace(/\\/g, '/');
  return (
    norm === '.ds-factory/config.yaml' ||
    norm === 'docs/rules.md' ||
    norm === 'AGENTS.md' ||
    norm === 'CLAUDE.md' ||
    norm === 'docs/references' ||
    norm.startsWith('docs/references/')
  );
}

export function protectedChanges(worktree: string, baseSha: string, baseBranch?: string): string[] {
  // Three-dot diff: only changes introduced on the job branch, excluding commits
  // merged in from the base branch (GitHub delivery sync). When the remote base
  // ref is available it is the better comparison point, because once upstream is
  // merged into the job branch the old baseSha is an ancestor of both sides.
  // Uncommitted changes are compared against HEAD for the same reason.
  let compare = baseSha;
  if (baseBranch) {
    const remoteRef = `refs/remotes/origin/${baseBranch}`;
    const exists = gitOut(worktree, ['rev-parse', '--verify', '--quiet', remoteRef], { allowFail: true });
    if (exists) compare = remoteRef;
  }
  const committed = gitOut(worktree, ['diff', '--name-only', `${compare}...HEAD`], { allowFail: true })
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const working = gitOut(worktree, ['diff', '--name-only', 'HEAD'], { allowFail: true })
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const all = new Set([...committed, ...working].map((p) => p.replace(/\\/g, '/')));
  return [...all].filter(isProtectedPath).sort();
}

function truncate(text: string, max = 4000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n...[truncated ${text.length - max} chars]`;
}

function fence(text: string): string {
  return '```text\n' + text.replace(/```/g, '``\\`') + '\n```';
}

export function buildGateMarkdown(report: Omit<GateReport, 'markdown'>): string {
  const e = report.evidence;
  const lines: string[] = [];
  lines.push('## Summary');
  lines.push(`- Round ${e.round} gate result: ${report.ok ? 'PASS' : 'FAIL'}`);
  if (report.reasons.length === 0) lines.push('- No gate problems detected.');
  for (const reason of report.reasons.slice(0, 8)) lines.push(`- Problem: ${reason.split('\n')[0]}`);
  if (report.reasons.length > 8) lines.push(`- ...and ${report.reasons.length - 8} more problem(s); see details below.`);
  lines.push(`- Checks: ${e.commands.filter((c) => c.ok).length}/${e.commands.length} passed`);
  lines.push(`- Browser smoke: ${e.browser?.ran ? (e.browser.errors?.length ? `${e.browser.errors.length} error(s)` : 'passed') : `skipped (${e.browser?.skippedReason ?? 'not configured'})`}`);
  lines.push('');
  lines.push('## Result');
  lines.push(`Status: ${report.ok ? 'PASS' : 'FAIL'}`);
  lines.push(`Approval hashes valid: ${e.approvalInvalid ? 'no' : 'yes'}`);
  lines.push(`Protected paths changed: ${e.protectedPaths.length ? e.protectedPaths.join(', ') : 'none'}`);
  lines.push(`Worktree clean: ${e.cleanTree ? 'yes' : 'no'}`);
  lines.push(`New commits from builder: ${e.newCommits ? 'yes' : 'no'}`);
  lines.push('');
  lines.push('## Commands');
  if (e.commands.length === 0) lines.push('No setup or check commands configured.');
  for (const c of e.commands) {
    const full = c as CommandResult;
    lines.push(`### \`${c.command}\` — ${c.ok ? 'PASS' : 'FAIL'}`);
    lines.push(`Exit: ${c.code ?? 'none'}${c.timedOut ? ' (timed out)' : ''}`);
    if (full.stdout?.trim()) lines.push('stdout:', fence(truncate(full.stdout)));
    if (full.stderr?.trim()) lines.push('stderr:', fence(truncate(full.stderr)));
    lines.push('');
  }
  lines.push('## Browser smoke');
  lines.push('Browser smoke covers public routes only; no authentication flows.');
  if (e.browser?.ran) {
    lines.push(`Routes: ${(e.browser.routes ?? []).join(', ')}`);
    lines.push(`Viewports: ${DEFAULT_VIEWPORTS.map((v) => `${v.name} ${v.width}x${v.height}`).join(', ')}`);
    lines.push(`Screenshots saved: ${(e.browser.shots ?? []).length}`);
    if (e.browser.errors?.length) {
      lines.push('Errors:');
      for (const err of e.browser.errors) lines.push(`- ${err}`);
    }
  } else {
    lines.push(`Skipped: ${e.browser?.skippedReason ?? 'not configured'}`);
  }
  lines.push('');
  lines.push('## Evidence');
  lines.push('```json');
  const evidence = {
    ...e,
    commands: e.commands.map((c) => {
      const full = c as CommandResult;
      return {
        ...c,
        stdout: truncate(full.stdout ?? '', 2000),
        stderr: truncate(full.stderr ?? '', 2000),
      };
    }),
  };
  lines.push(JSON.stringify(evidence, null, 2));
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

export async function runGate(args: { repoRoot: string; job: Job; jobDir: string; deps?: GateDeps }): Promise<GateReport> {
  const { job, jobDir } = args;
  const deps = args.deps ?? {};
  const worktree = path.join(args.repoRoot, job.worktree);
  const round = job.round;
  const roundDir = path.join(jobDir, `round-${round}`);
  const shotsDir = path.join(roundDir, 'shots');
  const reasons: string[] = [];
  let approvalInvalid = false;

  // 1. Approval hashes.
  const approvals = verifyDesignApprovals(jobDir, job);
  if (!approvals.ok) {
    approvalInvalid = true;
    reasons.push(`approval-invalid: ${approvals.errors.join('; ')}`);
  }

  // 2. Protected paths.
  let protectedPaths: string[] = [];
  try {
    protectedPaths = protectedChanges(worktree, job.baseSha, job.baseBranch);
  } catch (err) {
    reasons.push(`protected-check-failed: ${(err as Error).message}`);
  }
  if (protectedPaths.length > 0) {
    reasons.push(`protected-path-modified: ${protectedPaths.join(', ')}`);
  }

  // 3. Clean worktree and commits.
  let cleanTree = false;
  let newCommits = false;
  try {
    cleanTree = worktreeClean(worktree);
  } catch (err) {
    reasons.push(`clean-check-failed: ${(err as Error).message}`);
  }
  if (!cleanTree) reasons.push('worktree-not-clean: builder must commit all source changes and leave no untracked files');
  try {
    newCommits = hasNewCommits(worktree, job.baseSha);
  } catch (err) {
    reasons.push(`commit-check-failed: ${(err as Error).message}`);
  }
  if (!newCommits) reasons.push('no-new-commits: builder must commit at least one change on the job branch');

  // 4. Setup + checks (only if the structural checks are sane).
  const commands: CommandResult[] = [];
  const project = job.config.project;
  if (!approvalInvalid && protectedPaths.length === 0 && cleanTree && newCommits) {
    const all = [...project.setup, ...project.checks];
    const res = await runCommandList(worktree, all, deps.checkTimeoutMs ?? 300_000);
    commands.push(...res.results);
    for (const c of res.results) {
      if (!c.ok) {
        reasons.push(`check-failed: \`${c.command}\` exited ${c.code ?? 'none'}${c.timedOut ? ' (timed out)' : ''}`);
      }
    }
  }

  // 5. Browser smoke.
  const evidenceBrowser: NonNullable<GateEvidence['browser']> = { ran: false };
  if (reasons.length > 0 && commands.length === 0 && (approvalInvalid || protectedPaths.length > 0 || !cleanTree || !newCommits)) {
    evidenceBrowser.skippedReason = 'structural checks failed';
  } else if (reasons.length > 0) {
    evidenceBrowser.skippedReason = 'commands failed or structural checks failed';
  } else if (!project.dev) {
    evidenceBrowser.skippedReason = 'project.dev is not configured';
  } else {
    let routes: string[] = [];
    try {
      const tasks = parsePlan(fs.readFileSync(path.join(jobDir, 'plan.md'), 'utf8'));
      routes = [...new Set(tasks.flatMap((t) => t.app_routes))];
    } catch (err) {
      reasons.push(`plan-invalid: ${(err as Error).message}`);
    }
    if (reasons.length > 0) {
      evidenceBrowser.skippedReason = 'plan could not be read';
    } else if (routes.length === 0) {
      evidenceBrowser.skippedReason = 'plan has no app_routes';
    } else {
      evidenceBrowser.ran = true;
      evidenceBrowser.routes = routes;
      evidenceBrowser.errors = [];
      evidenceBrowser.shots = [];
      const port = await findFreePort();
      let server;
      try {
        server = await startDevServer(worktree, project.dev.command, project.dev.url, port, deps.readyTimeoutMs ?? 30_000);
        const runner = deps.browserRunner ?? playwrightBrowserRunner;
        const result = await runner({
          baseUrl: server.url,
          routes,
          shotsDir,
          viewports: DEFAULT_VIEWPORTS,
        });
        evidenceBrowser.errors = result.errors;
        evidenceBrowser.shots = result.shots.map((s) => path.relative(jobDir, s).replace(/\\/g, '/'));
        for (const err of result.errors) reasons.push(`browser: ${err}`);
      } catch (err) {
        const msg = (err as Error).message;
        if ((err as Error).name === 'BrowserUnavailableError') {
          reasons.push(`browser-unavailable: ${msg}`);
          evidenceBrowser.skippedReason = 'browser unavailable';
        } else {
          reasons.push(`dev-server-or-browser-failed: ${msg}`);
        }
      } finally {
        if (server) await server.stop();
      }
    }
  }

  const reportPath = path.join(roundDir, 'gate.md');
  const evidence: GateEvidence = {
    round,
    timestamp: new Date().toISOString(),
    ok: reasons.length === 0,
    reasons,
    approvalInvalid,
    protectedPaths,
    cleanTree,
    newCommits,
    commands: commands.map((c) => ({
      command: c.command,
      ok: c.ok,
      code: c.code,
      timedOut: c.timedOut,
      stdout: c.stdout,
      stderr: c.stderr,
    })),
    browser: evidenceBrowser,
  };
  const base: Omit<GateReport, 'markdown'> = {
    ok: reasons.length === 0,
    approvalInvalid,
    reasons,
    evidence,
    shots: (evidenceBrowser.shots ?? []).map((rel) => path.join(jobDir, rel)),
    reportPath,
  };
  const markdown = buildGateMarkdown(base);
  const report: GateReport = { ...base, markdown };
  if (deps.writeReport !== false) {
    writeFileAtomic(reportPath, markdown);
  }
  return report;
}
