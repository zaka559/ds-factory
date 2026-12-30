import fs from 'node:fs';
import path from 'node:path';
import type { AgentRequest, AgentResult } from '../core/types.js';
import { AgentProcessError, AgentTimeoutError } from './types.js';
import { spawnCommand } from './process.js';
import { ensureDir } from '../core/fs.js';

function walkJson(value: unknown, visit: (key: string, val: unknown) => void): void {
  if (Array.isArray(value)) {
    for (const v of value) walkJson(v, visit);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      visit(k, v);
      walkJson(v, visit);
    }
  }
}

export function parseOpencodeOutput(stdout: string): AgentResult {
  const parsed: unknown[] = [];
  const trimmed = stdout.trim();
  if (!trimmed) return { text: '' };
  try {
    parsed.push(JSON.parse(trimmed));
  } catch {
    for (const line of trimmed.split(/\r?\n/)) {
      const s = line.trim();
      if (!s.startsWith('{') && !s.startsWith('[')) continue;
      try {
        parsed.push(JSON.parse(s));
      } catch {
        /* ignore non-json line */
      }
    }
  }
  let text = '';
  let sessionId: string | undefined;
  let tokens: number | undefined;
  let costUsd: number | undefined;
  const textParts: string[] = [];
  for (const item of parsed) {
    walkJson(item, (key, val) => {
      if (!sessionId && typeof val === 'string' && ['sessionID', 'sessionId', 'session_id'].includes(key)) {
        sessionId = val;
      }
      if (!costUsd && typeof val === 'number' && ['cost', 'total_cost_usd', 'costUsd'].includes(key)) {
        costUsd = val;
      }
      if (tokens === undefined && typeof val === 'number' && key === 'total_tokens') tokens = val;
      if (typeof val === 'string' && ['text', 'result'].includes(key) && val.trim()) {
        textParts.push(val);
      }
    });
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      if (obj.type === 'error' || (obj.error && typeof obj.error === 'string')) {
        throw new AgentProcessError(`OpenCode reported error: ${String(obj.error ?? obj.message ?? 'unknown')}`);
      }
    }
  }
  if (textParts.length) text = textParts[textParts.length - 1];
  else if (parsed.length === 1 && parsed[0] && typeof parsed[0] === 'object') {
    const obj = parsed[0] as Record<string, unknown>;
    if (typeof obj.content === 'string') text = obj.content;
    if (!text && typeof obj.message === 'string') text = obj.message;
  }
  if (!text) text = stdout.trim();
  return {
    text,
    ...(sessionId ? { sessionId } : {}),
    ...(tokens !== undefined || costUsd !== undefined
      ? { usage: { ...(tokens !== undefined ? { tokens } : {}), ...(costUsd !== undefined ? { costUsd } : {}) } }
      : {}),
  };
}

export async function runOpencode(req: AgentRequest): Promise<AgentResult> {
  ensureDir(req.logDir);
  const promptFile = path.join(req.logDir, `prompt-${req.role}-${Date.now()}.md`);
  fs.writeFileSync(promptFile, req.prompt, 'utf8');
  const args = [
    'run',
    '--format',
    'json',
    '--auto',
    '--model',
    req.modelId,
    ...(req.sessionId ? ['--session', req.sessionId] : []),
    ...req.extraArgs,
    '--file',
    promptFile,
    'Execute the attached ds-factory role prompt. Follow it exactly.',
  ];
  const res = await spawnCommand(req.command, args, {
    cwd: req.cwd,
    timeoutMs: req.timeoutMs,
    shell: process.platform === 'win32',
  });
  fs.writeFileSync(path.join(req.logDir, `opencode-${req.role}-${Date.now()}.log`), `${res.stdout}\n--- stderr ---\n${res.stderr}\n`, 'utf8');
  if (res.timedOut) {
    throw new AgentTimeoutError(`OpenCode timed out after ${req.timeoutMs}ms`, res.stdout, res.stderr);
  }
  if (res.code !== 0) {
    throw new AgentProcessError(
      `OpenCode exited with code ${res.code}: ${(res.stderr || res.stdout).slice(-1500)}`,
      res.stdout,
      res.stderr,
      res.code,
    );
  }
  return parseOpencodeOutput(res.stdout);
}
