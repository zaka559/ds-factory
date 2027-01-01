import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export type StartRun = (repoRoot: string, jobId: string, logFile: string, done: (problem?: string) => void, env?: Record<string, string>) => void;

/** Starts "ds-factory run <job>" and calls `done` when it ends, with what went wrong if it failed. A process of its own, so that closing the dashboard, or the end of a command in a chat, does not stop the agents. */
export const startRun: StartRun = (repoRoot, jobId, logFile, done, env = {}) => {
  const log = fs.openSync(logFile, 'a');
  const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
  const child = spawn(process.execPath, [cli, 'run', jobId], { cwd: repoRoot, detached: true, windowsHide: true, env: { ...process.env, ...env }, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  child.once('error', (err) => done(err.message));
  child.once('exit', (code) => {
    if (code === 0) return done();
    const lines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
    done((lines.at(-1) || `it ended with code ${code}`).replace(/^Error: /, ''));
  });
  child.unref();
};
