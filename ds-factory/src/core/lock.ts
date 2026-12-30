import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ensureDir } from './fs.js';
import { JOBS_REL } from './config.js';

interface LockData {
  pid: number;
  token: string;
  startedAt: string;
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface LockHandle {
  path: string;
  release(): void;
}

export function tryAcquireLock(lockPath: string): LockHandle | null {
  ensureDir(path.dirname(lockPath));
  const data: LockData = { pid: process.pid, token: randomBytes(8).toString('hex'), startedAt: new Date().toISOString() };
  try {
    const fd = fs.openSync(lockPath, 'wx');
    try {
      fs.writeSync(fd, JSON.stringify(data));
    } finally {
      fs.closeSync(fd);
    }
    return {
      path: lockPath,
      release() {
        try {
          const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockData;
          if (cur.token === data.token) fs.unlinkSync(lockPath);
        } catch {
          /* already gone */
        }
      },
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    try {
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockData;
      if (!isPidAlive(cur.pid)) {
        fs.unlinkSync(lockPath);
        return tryAcquireLock(lockPath);
      }
    } catch {
      // Corrupt or removed lock: try once to clear if old.
      try {
        fs.unlinkSync(lockPath);
        return tryAcquireLock(lockPath);
      } catch {
        /* fallthrough */
      }
    }
    return null;
  }
}

function runLockPath(repoRoot: string): string {
  return path.join(repoRoot, JOBS_REL, '.run.lock');
}

export function acquireRunLock(repoRoot: string): LockHandle {
  const handle = tryAcquireLock(runLockPath(repoRoot));
  if (!handle) {
    throw new Error('Another "ds-factory run" is already active in this repository.');
  }
  return handle;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Async variant: holds the lock across awaited work (agents, CLI/dashboard mutations). */
export async function withJobLockAsync<T>(jobDir: string, fn: () => Promise<T>, waitMs = 15_000): Promise<T> {
  const lockPath = path.join(jobDir, '.lock');
  const deadline = Date.now() + waitMs;
  for (;;) {
    const handle = tryAcquireLock(lockPath);
    if (handle) {
      try {
        return await fn();
      } finally {
        handle.release();
      }
    }
    if (Date.now() >= deadline) throw new Error('Job is busy (another ds-factory process is working on it)');
    await sleep(40);
  }
}
