import fs from 'node:fs';
import path from 'node:path';
import { DESIGNS_REL } from './config.js';

/** Of the work on a design, and not of the design. */
const NOT_KEPT = /^(previews|\.check|approval\.json|(feedback|critique)-\d+\.md)$/;
const MAX_EARLIER = 3;

/** Copies the approved pages out of the job folder, which git ignores, so that the next job can go on with the same look. */
export function keepDesign(repoRoot: string, jobId: string, jobDir: string): string {
  const from = path.join(jobDir, 'design');
  const rel = `${DESIGNS_REL}/${jobId}`;
  const to = path.join(repoRoot, rel);
  fs.rmSync(to, { recursive: true, force: true });
  for (const name of fs.readdirSync(from).filter((n) => /^T\d+$/.test(n) || n === 'design.json')) {
    fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true, filter: (file) => !NOT_KEPT.test(path.basename(file)) });
  }
  return rel;
}

/** Folders of designs that were delivered, newest first. */
export function earlierDesigns(repoRoot: string): string[] {
  const dir = path.join(repoRoot, DESIGNS_REL);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => fs.existsSync(path.join(dir, name, 'T1', 'tokens.css')))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .slice(0, MAX_EARLIER)
    .map((name) => path.join(dir, name));
}
