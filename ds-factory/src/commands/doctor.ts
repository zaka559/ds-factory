import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { CONFIG_REL, REFERENCES_REL, RULES_REL, loadConfig } from '../core/config.js';
import { currentBranch, gitIdentity, hasHead, isGitRepo, repoRootOf, resolveBaseBranch } from '../core/git.js';
import { verifySkillPins } from '../core/skills.js';
import { githubProblems } from '../sources/github.js';
import type { ProjectConfig } from '../core/types.js';

// createRequire is needed because this package is ESM.
const require = createRequire(import.meta.url);

type DoctorStatus = 'ok' | 'warn' | 'error';

interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
}

interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

export function commandExists(command: string): boolean {
  const first = command.trim().split(/\s+/)[0]?.replace(/^"|"$/g, '') ?? '';
  if (!first) return false;
  if (first.includes('/') || first.includes('\\')) return fs.existsSync(first);
  const finder = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(finder, [first], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  return res.status === 0 && Boolean((res.stdout ?? '').trim());
}

const PLACEHOLDER_RE = /provider\/(fast|smart|vision)-model|your-|replace|placeholder/i;

export function modelIdsConfigured(config: ProjectConfig): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  for (const [name, harness] of Object.entries(config.harnesses)) {
    for (const [alias, model] of Object.entries(harness.models)) {
      if (PLACEHOLDER_RE.test(model)) problems.push(`harnesses.${name}.models.${alias} is still the placeholder "${model}"`);
    }
  }
  return { ok: problems.length === 0, problems };
}

function chromiumInstalled(): { ok: boolean; detail: string } {
  try {
    const pw = require('playwright') as typeof import('playwright');
    const exe = pw.chromium.executablePath();
    if (fs.existsSync(exe)) return { ok: true, detail: exe };
    return { ok: false, detail: `Playwright Chromium is not installed (expected ${exe}). Run "npx playwright install chromium".` };
  } catch (err) {
    return { ok: false, detail: `Could not load playwright: ${(err as Error).message}` };
  }
}

export function runDoctor(cwd: string): DoctorReport {
  const checks: DoctorCheck[] = [];
  const add = (name: string, status: DoctorStatus, detail: string): void => {
    checks.push({ name, status, detail });
  };

  const major = Number(process.versions.node.split('.')[0]);
  add('node', major >= 24 ? 'ok' : 'error', `Node ${process.versions.node} (requires >= 24)`);

  if (!isGitRepo(cwd)) {
    add('git-repo', 'error', 'Not inside a git repository. Run "ds-factory init".');
    add('config', 'error', 'Skipped: no git repository.');
    return { ok: false, checks: [...checks, ...staticChecks()] };
  }
  const repoRoot = repoRootOf(cwd);
  add('git-repo', 'ok', `Repository root: ${repoRoot}`);
  const identity = gitIdentity(repoRoot);
  add(
    'git-identity',
    identity === 'missing' ? 'error' : 'ok',
    identity === 'set'
      ? 'user.name and user.email are set'
      : identity === 'placeholder'
        ? 'Commits use the placeholder author "ds-factory" (local delivery only)'
        : 'No commit author. Run "ds-factory init" to add a placeholder for local delivery, or set git user.name and user.email',
  );
  add('git-head', hasHead(repoRoot) ? 'ok' : 'error', hasHead(repoRoot) ? 'Repository has at least one commit' : 'Repository has no commits yet');

  let config: ProjectConfig | undefined;
  const configFile = path.join(repoRoot, CONFIG_REL);
  if (!fs.existsSync(configFile)) {
    add('config', 'error', `${CONFIG_REL} is missing. Run "ds-factory init".`);
  } else {
    try {
      config = loadConfig(repoRoot);
      add('config', 'ok', `${CONFIG_REL} is valid`);
    } catch (err) {
      add('config', 'error', (err as Error).message);
    }
  }

  if (config) {
    try {
      const base = resolveBaseBranch(repoRoot, config);
      const current = currentBranch(repoRoot);
      const source = config.base_branch === 'auto' ? 'auto' : 'configured';
      const checkout = current === base ? '' : `; currently checked out: "${current}" (local delivery needs "${base}" checked out)`;
      add('base-branch', 'ok', `"${base}" (${source})${checkout}`);
    } catch (err) {
      add('base-branch', 'error', (err as Error).message);
    }

    const seen = new Set<string>();
    for (const [name, harness] of Object.entries(config.harnesses)) {
      if (seen.has(harness.command)) continue;
      seen.add(harness.command);
      const exists = commandExists(harness.command);
      add(`harness:${name}`, exists ? 'ok' : 'error', `command "${harness.command}" ${exists ? 'found' : 'not found in PATH'}`);
    }
    const modelCheck = modelIdsConfigured(config);
    add('models', modelCheck.ok ? 'ok' : 'error', modelCheck.ok ? 'All harness model ids are set' : modelCheck.problems.join('; '));

    add('references', fs.existsSync(path.join(repoRoot, REFERENCES_REL)) ? 'ok' : 'error', fs.existsSync(path.join(repoRoot, REFERENCES_REL)) ? 'docs/references exists' : 'docs/references is missing (run "ds-factory init")');
    add('rules', fs.existsSync(path.join(repoRoot, RULES_REL)) ? 'ok' : 'warn', fs.existsSync(path.join(repoRoot, RULES_REL)) ? 'docs/rules.md exists' : 'docs/rules.md is missing (run "ds-factory init" or create it)');
    add('agents-md', fs.existsSync(path.join(repoRoot, 'AGENTS.md')) ? 'ok' : 'warn', fs.existsSync(path.join(repoRoot, 'AGENTS.md')) ? 'AGENTS.md exists' : 'AGENTS.md is missing (recommended for agent sessions)');
    const oldPaths = ['ds-factory/config.yaml', 'ds-factory/jobs', 'ds-factory/references', '.worktrees'].filter((p) => fs.existsSync(path.join(repoRoot, p)));
    add('layout', oldPaths.length === 0 ? 'ok' : 'warn', oldPaths.length === 0 ? 'New layout (.ds-factory/ + docs/)' : `Old layout paths found: ${oldPaths.join(', ')}. Run "ds-factory migrate-layout".`);

    const commandCount = config.project.setup.length + config.project.checks.length;
    add('project-commands', 'ok', `setup: ${config.project.setup.length}, checks: ${config.project.checks.length}${config.project.dev ? ', dev configured' : ', dev not configured (browser smoke skipped)'}`);
    if (commandCount === 0) add('project-commands-info', 'warn', 'No setup or check commands configured');

    if (config.delivery === 'local') {
      add('github', 'ok', 'delivery: local (GitHub not required)');
    } else {
      const problems = githubProblems(repoRoot);
      const ready = problems.length === 0;
      const detail = ready ? 'commit author, origin remote and gh auth are ready' : `GitHub delivery needs ${problems.join('; ')}`;
      add('github', config.delivery === 'github' ? (ready ? 'ok' : 'error') : ready ? 'ok' : 'warn', config.delivery === 'auto' && !ready ? `${detail}; auto delivery will use local` : detail);
    }
  }

  const chromium = chromiumInstalled();
  add('playwright-chromium', chromium.ok ? 'ok' : 'error', chromium.detail);

  const pins = verifySkillPins();
  add('skills', pins.ok ? 'ok' : 'error', pins.ok ? 'All pinned skills match skills.lock.json' : pins.errors.join('; '));

  return { ok: checks.every((c) => c.status !== 'error'), checks };
}

function staticChecks(): DoctorCheck[] {
  const pins = verifySkillPins();
  const chromium = chromiumInstalled();
  return [
    { name: 'playwright-chromium', status: chromium.ok ? 'ok' : 'error', detail: chromium.detail },
    { name: 'skills', status: pins.ok ? 'ok' : 'error', detail: pins.ok ? 'All pinned skills match skills.lock.json' : pins.errors.join('; ') },
  ];
}
