import fs from 'node:fs';
import path from 'node:path';
import { JOBS_REL } from './config.js';
import { ensureDir, writeFileAtomic } from './fs.js';
import { isPidAlive } from './lock.js';

/** A running dashboard leaves its address here. Without the token, which would let every agent decide. */
const fileOf = (repoRoot: string): string => path.join(repoRoot, JOBS_REL, '.dashboard.json');

interface Running {
  pid: number;
  port: number;
}

function read(repoRoot: string): Running | undefined {
  try {
    return JSON.parse(fs.readFileSync(fileOf(repoRoot), 'utf8')) as Running;
  } catch {
    return undefined;
  }
}

/** Returns what removes the note again. */
export function noteDashboard(repoRoot: string, port: number): () => void {
  ensureDir(path.dirname(fileOf(repoRoot)));
  writeFileAtomic(fileOf(repoRoot), `${JSON.stringify({ pid: process.pid, port } satisfies Running)}\n`);
  return () => {
    const now = read(repoRoot);
    if (now?.pid === process.pid && now.port === port) fs.rmSync(fileOf(repoRoot), { force: true });
  };
}

/** The address of the dashboard of this project, if it is running. It is asked, because a closed window leaves the note behind. */
export async function dashboardAddress(repoRoot: string): Promise<string | undefined> {
  const running = read(repoRoot);
  if (!running || !isPidAlive(running.pid)) return undefined;
  const address = `http://127.0.0.1:${running.port}`;
  try {
    const res = await fetch(`${address}/api/jobs`, { signal: AbortSignal.timeout(3000) });
    return ((await res.json()) as { project?: string }).project === path.basename(repoRoot) ? address : undefined;
  } catch {
    return undefined;
  }
}
