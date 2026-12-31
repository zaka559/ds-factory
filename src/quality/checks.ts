import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { agentEnv, runShellLine, killTree } from '../adapters/process.js';

export interface CommandResult {
  command: string;
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  ok: boolean;
}

export async function runCommandList(
  worktree: string,
  commands: string[],
  timeoutMs = 300_000,
): Promise<{ ok: boolean; results: CommandResult[] }> {
  const results: CommandResult[] = [];
  let ok = true;
  for (const command of commands) {
    const res = await runShellLine(command, worktree, { timeoutMs });
    const passed = !res.timedOut && res.code === 0;
    results.push({
      command,
      code: res.code,
      timedOut: res.timedOut,
      stdout: res.stdout,
      stderr: res.stderr,
      ok: passed,
    });
    if (!passed) {
      ok = false;
      break;
    }
  }
  return { ok, results };
}

interface DevServerHandle {
  url: string;
  child: ChildProcess;
  logs: () => string;
  stop: () => Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function urlReady(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch(url, { signal: controller.signal });
      return res.status < 500;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

export async function startDevServer(
  worktree: string,
  rawCommand: string,
  rawUrl: string,
  port: number,
  readyTimeoutMs = 30_000,
): Promise<DevServerHandle> {
  const command = rawCommand.split('{port}').join(String(port));
  const url = rawUrl.split('{port}').join(String(port));
  let output = '';
  const child =
    process.platform === 'win32'
      ? spawn(command, { cwd: worktree, env: agentEnv(worktree), shell: true, windowsHide: true })
      : spawn(command, { cwd: worktree, env: agentEnv(worktree), shell: '/bin/sh', windowsHide: true, detached: true });
  child.stdout?.on('data', (d: Buffer | string) => {
    output += d.toString();
  });
  child.stderr?.on('data', (d: Buffer | string) => {
    output += d.toString();
  });
  child.on('error', (err) => {
    output += `\n[spawn error] ${err.message}`;
  });

  const stop = async (): Promise<void> => {
    killTree(child);
    await sleep(50);
  };

  const deadline = Date.now() + readyTimeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      await stop();
      throw new Error(`Dev server exited before becoming ready (code ${child.exitCode}).\n${output.slice(-2000)}`);
    }
    if (await urlReady(url)) {
      return { url, child, logs: () => output, stop };
    }
    await sleep(150);
  }
  await stop();
  throw new Error(`Dev server not ready at ${url} within ${readyTimeoutMs}ms.\n${output.slice(-2000)}`);
}
