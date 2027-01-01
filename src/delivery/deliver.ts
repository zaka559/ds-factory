import fs from 'node:fs';
import path from 'node:path';
import type { Job, Stage } from '../core/types.js';
import { verifyDesignApprovals } from '../core/approvals.js';
import {
  currentBranch,
  git,
  headSha,
  isAncestor,
  localMerge,
  mergeBaseInto,
  mergeBaseRemote,
  removeWorktree,
  trackedClean,
} from '../core/git.js';
import { runGate, type GateDeps } from '../quality/gate.js';
import { githubProblems, runGh } from '../sources/github.js';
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

/** Gate the synced branch again. Returns the failure, or undefined after recording the new gated commit. */
async function regate(repoRoot: string, job: Job, jobDir: string, deps: DeliveryDeps): Promise<DeliveryResult | undefined> {
  const report = await runGate({ repoRoot, job, jobDir, deps: { ...(deps.gateDeps ?? {}), writeReport: true } });
  if (report.ok) {
    job.gatedSha = report.evidence.headSha;
    return undefined;
  }
  if (report.approvalInvalid) return fail('approval-invalid', report.reasons.join('; '));
  return fail('delivery-regate-failed', `Re-gate after syncing base failed: ${report.reasons.join('; ')}`, 'delivering');
}

/**
 * Ensure a GitHub draft PR exists for the job (called after the first build, before gate).
 * Pushes only the ds-factory/* job branch.
 */
export function ensureDraftPr(repoRoot: string, job: Job): DeliveryResult {
  if (job.prNumber) return { ok: true };
  const problems = githubProblems(repoRoot);
  if (problems.length > 0) {
    return fail('github-not-ready', `GitHub delivery needs ${problems.join('; ')}`, 'gate');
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

/** Why the main checkout cannot take a local merge right now, if anything. */
function localMergeBlocker(repoRoot: string, job: Job): DeliveryResult | undefined {
  const branch = currentBranch(repoRoot);
  if (branch !== job.baseBranch) {
    return fail(
      'local-merge-blocked',
      `Local merge needs the main checkout on "${job.baseBranch}" but it is on "${branch}". Check out "${job.baseBranch}" and run "ds-factory retry ${job.id}".`,
      'delivering',
    );
  }
  if (!trackedClean(repoRoot) || fs.existsSync(path.join(repoRoot, '.git', 'MERGE_HEAD'))) {
    return fail(
      'local-merge-blocked',
      `Local merge needs a clean main checkout: files that git tracks have changes that are not committed. Commit or stash them and run "ds-factory retry ${job.id}". New files that git does not know yet are no problem.`,
      'delivering',
    );
  }
  return undefined;
}

export async function deliverJob(repoRoot: string, job: Job, deps: DeliveryDeps = {}): Promise<DeliveryResult> {
  const jobDir = resolveJobDir(repoRoot, job.id);
  const approvals = verifyDesignApprovals(jobDir, job);
  if (!approvals.ok) {
    return fail('approval-invalid', `Approval hashes are invalid: ${approvals.errors.join('; ')}`);
  }

  // A crash after the merge but before the job was saved: nothing left to deliver.
  if (job.deliveryMode === 'local' && job.gatedSha && isAncestor(repoRoot, job.gatedSha, `refs/heads/${job.baseBranch}`)) {
    removeWorktree(repoRoot, job.worktree, job.branch);
    return { ok: true };
  }

  // Only the commit that passed gate and review may be delivered.
  const worktree = path.join(repoRoot, job.worktree);
  if (!fs.existsSync(worktree)) {
    return fail('worktree-missing', `${job.worktree} is missing. Retry restores it from the job branch and gates it again.`, 'gate');
  }
  const head = headSha(worktree);
  if (head !== job.gatedSha && head !== job.syncedSha) {
    return fail('delivery-head-changed', `The job branch moved to ${head.slice(0, 12)} after the gate. Retry gates and reviews it again.`, 'gate');
  }

  if (job.deliveryMode === 'local') {
    const blocked = localMergeBlocker(repoRoot, job);
    if (blocked) return blocked;
    try {
      // The base may have moved since the gate: test the combination before it lands.
      job.baseSha = mergeBaseInto(worktree, `refs/heads/${job.baseBranch}`);
      job.syncedSha = headSha(worktree);
      if (job.syncedSha !== job.gatedSha) {
        const failed = await regate(repoRoot, job, jobDir, deps);
        if (failed) return failed;
        const blockedNow = localMergeBlocker(repoRoot, job);
        if (blockedNow) return blockedNow;
        if (headSha(repoRoot) !== job.baseSha) {
          return fail('local-merge-blocked', `"${job.baseBranch}" moved again during the re-gate. Run "ds-factory retry ${job.id}".`, 'delivering');
        }
      }
      localMerge(repoRoot, job.gatedSha!, `Merge ds-factory job ${job.id}: ${job.title}`);
    } catch (err) {
      if (/untracked working tree files would be overwritten/.test((err as Error).message)) {
        return fail(
          'local-merge-blocked',
          `The job adds files that are in your project folder already, but that git does not know. Nothing was overwritten. Move them away or commit them, then run "ds-factory retry ${job.id}". ${(err as Error).message}`,
          'delivering',
        );
      }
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
  try {
    job.baseSha = mergeBaseRemote(repoRoot, worktree, job.baseBranch);
    job.syncedSha = headSha(worktree);
  } catch (err) {
    return fail('github-sync-failed', `${(err as Error).message}`, 'delivering');
  }

  // Re-gate after syncing base. Failure pauses in needs-human without spending a round.
  const failed = await regate(repoRoot, job, jobDir, deps);
  if (failed) return failed;

  const push = git(worktree, ['push', 'origin', `${job.gatedSha}:refs/heads/${job.branch}`], { allowFail: true });
  if (push.status !== 0) {
    return fail('github-push-failed', `git push failed: ${(push.stderr || push.stdout).trim()}`, 'delivering');
  }
  const ready = runGh(['pr', 'ready', String(job.prNumber)], repoRoot, { timeoutMs: 60_000 });
  if (!ready.ok) {
    return fail('github-ready-failed', `gh pr ready failed: ${(ready.stderr || ready.stdout).trim()}`, 'delivering');
  }
  const methodFlag = job.config.merge_method === 'merge' ? '--merge' : job.config.merge_method === 'rebase' ? '--rebase' : '--squash';
  // --match-head-commit: refuse if someone pushed to the PR branch after our gate.
  const merge = runGh(['pr', 'merge', String(job.prNumber), methodFlag, '--match-head-commit', job.gatedSha!], repoRoot, { timeoutMs: 120_000 });
  if (!merge.ok) {
    return fail('github-merge-failed', `gh pr merge failed: ${(merge.stderr || merge.stdout).trim()}`, 'delivering');
  }
  removeWorktree(repoRoot, job.worktree, job.branch);
  // After merge, origin/base contains the change; fast-forward local base if possible (best effort).
  git(repoRoot, ['fetch', 'origin', job.baseBranch], { allowFail: true });
  if (currentBranch(repoRoot) === job.baseBranch && trackedClean(repoRoot)) {
    git(repoRoot, ['merge', '--ff-only', `origin/${job.baseBranch}`], { allowFail: true });
  }
  return { ok: true };
}
