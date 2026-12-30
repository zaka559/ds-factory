import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from '../core/fs.js';
import { isGitRepo, repoRootOf } from '../core/git.js';

interface MoveResult { from: string; to: string; moved: boolean; skipped?: string }

function moveIfExists(repoRoot: string, fromRel: string, toRel: string, out: MoveResult[]): void {
  const from = path.join(repoRoot, fromRel);
  const to = path.join(repoRoot, toRel);
  if (!fs.existsSync(from)) return;
  if (fs.existsSync(to)) { out.push({ from: fromRel, to: toRel, moved: false, skipped: 'destination exists' }); return; }
  ensureDir(path.dirname(to));
  fs.renameSync(from, to);
  out.push({ from: fromRel, to: toRel, moved: true });
}

function updateGitignore(repoRoot: string): boolean {
  const file = path.join(repoRoot, '.gitignore');
  if (!fs.existsSync(file)) return false;
  let text = fs.readFileSync(file, 'utf8');
  const before = text;
  const reps: Array<[RegExp, string]> = [
    [/^\/?ds-factory\/jobs\/?$/gm, '/.ds-factory/jobs/'],
    [/^\/?ds-factory\/worktrees\/?$/gm, '/.ds-factory/worktrees/'],
    [/^\/?\.worktrees\/?$/gm, '/.ds-factory/worktrees/'],
  ];
  for (const [re, to] of reps) text = text.replace(re, to);
  if (!text.includes('/.ds-factory/jobs/')) text += (text.endsWith('\n') ? '' : '\n') + '/.ds-factory/jobs/\n';
  if (!text.includes('/.ds-factory/worktrees/')) text += '/.ds-factory/worktrees/\n';
  if (text === before) return false;
  fs.writeFileSync(file, text, 'utf8');
  return true;
}

function rewriteJobWorktrees(repoRoot: string, moved: MoveResult[]): number {
  const jobsDir = path.join(repoRoot, '.ds-factory', 'jobs');
  if (!fs.existsSync(jobsDir)) return 0;
  let changed = 0;
  for (const entry of fs.readdirSync(jobsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const jf = path.join(jobsDir, entry.name, 'job.json');
    if (!fs.existsSync(jf)) continue;
    const raw = fs.readFileSync(jf, 'utf8');
    const json = JSON.parse(raw) as { worktree?: string };
    if (!json.worktree) continue;
    const normalized = json.worktree.replace(/\\/g, '/');
    if (!normalized.includes('/.worktrees/') && !normalized.endsWith('/.worktrees')) continue;
    const next = json.worktree.replace(/[\\/]?\.worktrees[\\/]/, path.sep + '.ds-factory' + path.sep + 'worktrees' + path.sep).replace(/[\\/]?\.worktrees$/, path.sep + '.ds-factory' + path.sep + 'worktrees');
    if (next !== json.worktree) {
      json.worktree = next;
      fs.writeFileSync(jf, JSON.stringify(json, null, 2) + '\n', 'utf8');
      changed++;
    }
  }
  return changed;
}

export function migrateLayout(cwd: string): { repoRoot: string; moves: MoveResult[]; gitignoreUpdated: boolean; jobWorktreesUpdated: number } {
  if (!isGitRepo(cwd)) throw new Error('Not inside a git repository.');
  const repoRoot = repoRootOf(cwd);
  const moves: MoveResult[] = [];
  moveIfExists(repoRoot, path.join('ds-factory', 'config.yaml'), path.join('.ds-factory', 'config.yaml'), moves);
  moveIfExists(repoRoot, path.join('ds-factory', 'jobs'), path.join('.ds-factory', 'jobs'), moves);
  moveIfExists(repoRoot, path.join('ds-factory', 'references'), path.join('docs', 'references'), moves);
  moveIfExists(repoRoot, '.worktrees', path.join('.ds-factory', 'worktrees'), moves);
  const gitignoreUpdated = updateGitignore(repoRoot);
  const jobWorktreesUpdated = rewriteJobWorktrees(repoRoot, moves);
  return { repoRoot, moves, gitignoreUpdated, jobWorktreesUpdated };
}
