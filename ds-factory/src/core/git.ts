import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './fs.js';
import type { ProjectConfig } from './types.js';

interface GitResult {
  stdout: string;
  stderr: string;
  status: number;
}

export function git(cwd: string, args: string[], opts: { allowFail?: boolean } = {}): GitResult {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  const stdout = (res.stdout ?? '').toString();
  const stderr = (res.stderr ?? '').toString();
  const status = res.status ?? 1;
  if (status !== 0 && !opts.allowFail) {
    throw new Error(`git ${args.join(' ')} failed (${status}): ${stderr.trim() || stdout.trim()}`);
  }
  return { stdout, stderr, status };
}

export function gitOut(cwd: string, args: string[], opts: { allowFail?: boolean } = {}): string {
  return git(cwd, args, opts).stdout.trim();
}

export function isGitRepo(cwd: string): boolean {
  try {
    return gitOut(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
  } catch {
    return false;
  }
}

export function repoRootOf(cwd: string): string {
  return gitOut(cwd, ['rev-parse', '--show-toplevel']);
}

export function hasHead(cwd: string): boolean {
  return git(cwd, ['rev-parse', '--verify', 'HEAD'], { allowFail: true }).status === 0;
}

export function branchExists(repoRoot: string, branch: string): boolean {
  return git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true }).status === 0;
}

export function detectBaseBranch(repoRoot: string): string {
  const originHead = gitOut(repoRoot, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], {
    allowFail: true,
  });
  if (originHead) {
    const name = originHead.replace(/^origin\//, '');
    if (name) return name;
  }
  for (const candidate of ['main', 'master']) {
    if (branchExists(repoRoot, candidate)) {
      return candidate;
    }
  }
  const current = gitOut(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
  if (current && current !== 'HEAD') return current;
  return 'main';
}

export function resolveBaseBranch(repoRoot: string, config: Pick<ProjectConfig, 'base_branch'>): string {
  if (config.base_branch && config.base_branch !== 'auto') {
    if (!branchExists(repoRoot, config.base_branch)) {
      throw new Error(
        `Base branch "${config.base_branch}" from .ds-factory/config.yaml does not exist locally. Create it (for example "git switch -c ${config.base_branch}") or set base_branch: auto.`,
      );
    }
    return config.base_branch;
  }
  return detectBaseBranch(repoRoot);
}

export function currentBranch(cwd: string): string {
  return gitOut(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

export function gitUserConfigured(repoRoot: string): boolean {
  const name = gitOut(repoRoot, ['config', 'user.name'], { allowFail: true });
  const email = gitOut(repoRoot, ['config', 'user.email'], { allowFail: true });
  return Boolean(name && email);
}

export function commitAll(cwd: string, message: string): void {
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-m', message]);
}

interface WorktreeRequest {
  repoRoot: string;
  worktreeRel: string;
  branch: string;
  baseSha: string;
}

export function createWorktree(req: WorktreeRequest): string {
  const abs = path.join(req.repoRoot, req.worktreeRel);
  ensureDir(path.dirname(abs));
  if (fs.existsSync(abs)) {
    // Reuse only if it is already this job's clean worktree.
    throw new Error(`Worktree path already exists: ${req.worktreeRel}`);
  }
  git(req.repoRoot, ['worktree', 'add', '-b', req.branch, abs, req.baseSha]);
  return abs;
}

export function removeWorktree(repoRoot: string, worktreeRel: string, branch: string): void {
  const abs = path.join(repoRoot, worktreeRel);
  if (fs.existsSync(abs)) {
    git(repoRoot, ['worktree', 'remove', '--force', abs], { allowFail: true });
  }
  if (fs.existsSync(abs)) fs.rmSync(abs, { recursive: true, force: true });
  git(repoRoot, ['worktree', 'prune'], { allowFail: true });
  git(repoRoot, ['branch', '-D', branch], { allowFail: true });
}

export function worktreeSnapshot(cwd: string): string {
  const head = gitOut(cwd, ['rev-parse', 'HEAD'], { allowFail: true });
  const status = gitOut(cwd, ['status', '--porcelain'], { allowFail: true });
  return `${head}\n${status}`;
}

export function worktreeClean(cwd: string): boolean {
  return gitOut(cwd, ['status', '--porcelain'], { allowFail: true }) === '';
}

export function hasNewCommits(cwd: string, baseSha: string): boolean {
  // Count only commits made on the job branch since it diverged from base.
  // If base was merged in during delivery, the merge-base moves to the new base.
  const mergeBase = gitOut(cwd, ['merge-base', baseSha, 'HEAD'], { allowFail: true });
  if (!mergeBase) {
    return Number(gitOut(cwd, ['rev-list', '--count', `${baseSha}..HEAD`], { allowFail: true }) || '0') > 0;
  }
  const count = Number(gitOut(cwd, ['rev-list', '--count', `${mergeBase}..HEAD`], { allowFail: true }) || '0');
  return count > 0;
}

export function mergeBaseRemote(repoRoot: string, worktreeCwd: string, baseBranch: string): boolean {
  // Returns true when base moved and was merged; false when already up to date. Throws on conflict.
  const fetched = git(repoRoot, ['fetch', 'origin', baseBranch], { allowFail: true });
  if (fetched.status !== 0) throw new Error(`git fetch origin ${baseBranch} failed: ${fetched.stderr.trim()}`);
  const remoteRef = `origin/${baseBranch}`;
  const behind = Number(gitOut(worktreeCwd, ['rev-list', '--count', `HEAD..${remoteRef}`], { allowFail: true }) || '0');
  if (behind === 0) return false;
  const res = git(worktreeCwd, ['merge', '--no-edit', remoteRef], { allowFail: true });
  if (res.status !== 0) {
    git(worktreeCwd, ['merge', '--abort'], { allowFail: true });
    throw new Error(`Merging ${remoteRef} failed: ${(res.stderr || res.stdout).trim()}`);
  }
  return true;
}

export function localMerge(repoRoot: string, branch: string, message: string): void {
  const res = git(repoRoot, ['merge', '--no-ff', branch, '-m', message], { allowFail: true });
  if (res.status !== 0) {
    git(repoRoot, ['merge', '--abort'], { allowFail: true });
    throw new Error(`Local merge failed: ${(res.stderr || res.stdout).trim()}`);
  }
}
