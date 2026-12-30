import fs from 'node:fs';
import path from 'node:path';
import type { Job, Stage } from '../core/types.js';
import { verifyDesignApprovals } from '../core/approvals.js';
import { git, currentBranch, worktreeClean, localMerge, removeWorktree, mergeBaseRemote } from '../core/git.js';
import { runGate, type GateDeps } from '../quality/gate.js';
import { githubReady, runGh } from '../sources/github.js';
import { jobDir as resolveJobDir } from '../core/jobs.js';

interface DeliveryResult {
  ok: boolean;
  reason?: string;
  error?: string;
  resumeStage?: Stage;
}

interface DeliveryDeps {
  gateDeps?: GateDeps;
}

function fail(reason: string, error: string, resumeStage?: Stage): DeliveryResult {
  return { ok: false, reason, error, ...(resumeStage ? { resumeStage } : {}) };
}

/**
 * Ensure a GitHub draft PR exists for the job (called after the first build, before gate).
 * Pushes only the ds-factory/* job branch.
 */
export function ensureDraftPr(repoRoot: string, job: Job): DeliveryResult {
  if (job.prNumber) return { ok: true };
  if (!githubReady(repoRoot)) {
    return fail('github-not-ready', 'GitHub is not ready: needs origin remote and authenticated gh CLI', 'gate');
  }
  const worktree = path.join(repoRoot, job.worktree);
  const push = git(worktree, ['push', 'origin', `HEAD:refs/heads/${job.branch}`], { allowFail: true });
  if (push.status !== 0) {
    return fail('github-push-failed', `git push failed: ${(push.stderr || push.stdout).trim()}`, 'gate');
  }
  const body = [
    ...(job.issue !== undefined ? [`Closes #${job.issue}`, ''] : []),
    `ds-factory job \`${job.id}\`: ${job.title}`,
    '',
    'This draft PR is managed by the ds-factory runtime. Human approval happens locally with the ds-factory CLI or dashboard, not in GitHub comments.',
    '',
  ].join('\n');
  const res = runGh(
    [
      'pr',
      'create',
      '--draft',
      '--base',
      job.baseBranch,
      '--head',
      job.branch,
      '--title',
      `ds-factory: ${job.title}`.slice(0, 120),
      '--body-file',
      '-',
    ],
    repoRoot,
    { input: body, timeoutMs: 60_000 },
  );
  if (!res.ok) {
    return fail('github-pr-failed', `gh pr create failed: ${(res.stderr || res.stdout).trim()}`, 'gate');
  }
  const urlMatch = (res.stdout + '\n' + res.stderr).match(/https?:\/\/\S+\/pull\/(\d+)/);
  job.prUrl = urlMatch ? urlMatch[0] : res.stdout.trim().split(/\r?\n/).pop() ?? undefined;
  if (urlMatch) job.prNumber = Number(urlMatch[1]);
  if (!job.prNumber || !job.prUrl) {
    return fail('github-pr-failed', `Could not parse PR URL from gh output: ${res.stdout.trim()}`, 'gate');
  }
  return { ok: true };
}

export async function deliverJob(repoRoot: string, job: Job, deps: DeliveryDeps = {}): Promise<DeliveryResult> {
  const jobDir = resolveJobDir(repoRoot, job.id);
  const approvals = verifyDesignApprovals(jobDir, job);
  if (!approvals.ok) {
    return fail('approval-invalid', `Approval hashes are invalid: ${approvals.errors.join('; ')}`);
  }

  if (job.deliveryMode === 'local') {
    const branch = currentBranch(repoRoot);
    if (branch !== job.baseBranch) {
      return fail(
        'local-merge-blocked',
        `Local merge needs the main checkout on "${job.baseBranch}" but it is on "${branch}". Check out "${job.baseBranch}" and run "ds-factory retry ${job.id}".`,
        'delivering',
      );
    }
    if (!worktreeClean(repoRoot) || fs.existsSync(path.join(repoRoot, '.git', 'MERGE_HEAD'))) {
      return fail(
        'local-merge-blocked',
        'Local merge needs a clean main checkout with no pending changes. Commit/stash your changes and run "ds-factory retry <job>".',
        'delivering',
      );
    }
    try {
      localMerge(repoRoot, job.branch, `Merge ds-factory job ${job.id}: ${job.title}`);
    } catch (err) {
      return fail(
        'local-merge-conflict',
        `${(err as Error).message}. Resolve in the main checkout, then run "ds-factory feedback ${job.id} -m \\"...\\"" to rebuild or "ds-factory retry ${job.id}" to retry delivery.`,
        'delivering',
      );
    }
    removeWorktree(repoRoot, job.worktree, job.branch);
    return { ok: true };
  }

  // GitHub delivery: draft PR -> sync base -> re-gate -> push -> ready -> merge.
  const draft = ensureDraftPr(repoRoot, job);
  if (!draft.ok) return draft;
  const worktree = path.join(repoRoot, job.worktree);
  try {
    mergeBaseRemote(repoRoot, worktree, job.baseBranch);
  } catch (err) {
    return fail('github-sync-failed', `${(err as Error).message}`, 'delivering');
  }

  // Re-gate after syncing base. Failure pauses in needs-human without spending a round.
  const report = await runGate({
    repoRoot,
    job,
    jobDir,
    deps: { ...(deps.gateDeps ?? {}), writeReport: true },
  });
  if (!report.ok) {
    if (report.approvalInvalid) {
      return fail('approval-invalid', report.reasons.join('; '));
    }
    return fail(
      'delivery-regate-failed',
      `Re-gate after syncing base failed: ${report.reasons.join('; ')}`,
      'delivering',
    );
  }

  const push = git(worktree, ['push', 'origin', `HEAD:refs/heads/${job.branch}`], { allowFail: true });
  if (push.status !== 0) {
    return fail('github-push-failed', `git push failed: ${(push.stderr || push.stdout).trim()}`, 'delivering');
  }
  const ready = runGh(['pr', 'ready', String(job.prNumber)], repoRoot, { timeoutMs: 60_000 });
  if (!ready.ok) {
    return fail('github-ready-failed', `gh pr ready failed: ${(ready.stderr || ready.stdout).trim()}`, 'delivering');
  }
  const methodFlag = job.config.merge_method === 'merge' ? '--merge' : job.config.merge_method === 'rebase' ? '--rebase' : '--squash';
  const merge = runGh(['pr', 'merge', String(job.prNumber), methodFlag], repoRoot, { timeoutMs: 120_000 });
  if (!merge.ok) {
    return fail('github-merge-failed', `gh pr merge failed: ${(merge.stderr || merge.stdout).trim()}`, 'delivering');
  }
  removeWorktree(repoRoot, job.worktree, job.branch);
  // After merge, origin/base contains the change; fast-forward local base if possible (best effort).
  git(repoRoot, ['fetch', 'origin', job.baseBranch], { allowFail: true });
  if (currentBranch(repoRoot) === job.baseBranch && worktreeClean(repoRoot)) {
    git(repoRoot, ['merge', '--ff-only', `origin/${job.baseBranch}`], { allowFail: true });
  }
  return { ok: true };
}
