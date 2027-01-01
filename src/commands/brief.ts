import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_REL, loadConfig } from '../core/config.js';
import { createJob, jobDir, nextJobId, worktreePath } from '../core/jobs.js';
import { gitOut, isGitRepo, repoRootOf, resolveBaseBranch } from '../core/git.js';
import { writeFileAtomic } from '../core/fs.js';
import { folderOfBrief } from '../core/references.js';
import { githubProblems, resolveDeliveryMode } from '../sources/github.js';
import type { Job, JobType } from '../core/types.js';

function titleFromContent(content: string, fallback: string): string {
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.replace(/^#+\s*/, '').trim();
    if (heading) return heading.slice(0, 100);
  }
  return fallback;
}

/** Create a local job from a brief file. Returns the new job. */
export function createBriefJob(cwd: string, file: string, title?: string, type?: JobType): Job {
  if (!isGitRepo(cwd)) throw new Error('Not inside a git repository. Run "ds-factory init" first.');
  const repoRoot = repoRootOf(cwd);
  const config = loadConfig(repoRoot);
  const absFile = path.resolve(cwd, file);
  if (!fs.existsSync(absFile) || !fs.statSync(absFile).isFile()) {
    throw new Error(`Brief file not found: ${file}`);
  }
  const content = fs.readFileSync(absFile, 'utf8');
  if (!content.trim()) throw new Error(`Brief file is empty: ${file}`);
  const references = folderOfBrief(repoRoot, absFile);
  const deliveryMode = resolveDeliveryMode(repoRoot, config);
  if (deliveryMode === 'github') {
    const problems = githubProblems(repoRoot);
    if (problems.length > 0) {
      throw new Error(`GitHub delivery needs ${problems.join('; ')}. To work without GitHub, set "delivery: local" in ${CONFIG_REL}.`);
    }
  }
  const jobTitle = (title?.trim() || titleFromContent(content, path.basename(absFile))).slice(0, 120);
  const baseBranch = resolveBaseBranch(repoRoot, config);
  const baseSha = gitOut(repoRoot, ['rev-parse', baseBranch]);
  const id = nextJobId(repoRoot, jobTitle);
  const job = createJob(repoRoot, {
    id,
    title: jobTitle,
    source: 'local',
    baseBranch,
    baseSha,
    worktree: path.relative(repoRoot, worktreePath(repoRoot, id)).replace(/\\/g, '/'),
    branch: `ds-factory/${id}`,
    config,
    deliveryMode,
    ...(type ? { type } : {}),
    ...(references ? { references } : {}),
  });
  writeFileAtomic(path.join(jobDir(repoRoot, job.id), 'brief.md'), content);
  return job;
}
