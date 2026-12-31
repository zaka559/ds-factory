import fs from 'node:fs';
import path from 'node:path';
import type { AgentRequest, AgentResult, RunReport } from '../core/types.js';
import { AgentLimitError, AgentProcessError, AgentTimeoutError } from './types.js';
import { spawnCommand } from './process.js';
import { exportedPictures, readRun } from './runReport.js';
import { ensureDir } from '../core/fs.js';
import { LOG_END } from '../core/progress.js';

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
        const { error, limited } = readRun(JSON.stringify(obj));
        throw limited ? new AgentLimitError(`OpenCode stopped: ${error}`) : new AgentProcessError(`OpenCode reported error: ${error ?? 'unknown'}`);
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
  // Written while the agent works, so that nothing is lost when ds-factory itself is stopped.
  const log = path.join(req.logDir, `opencode-${req.role}${req.taskId ? `-${req.taskId}` : ''}-${Date.now()}.log`);
  fs.writeFileSync(log, '', 'utf8');
  const res = await spawnCommand(req.command, args, {
    cwd: req.cwd,
    timeoutMs: req.timeoutMs,
    shell: process.platform === 'win32',
    onStdout: (chunk) => fs.appendFileSync(log, chunk, 'utf8'),
  });
  fs.appendFileSync(log, `\n${LOG_END}\n${res.stderr}\n`, 'utf8');
  const report = readRun(res.stdout);
  try {
    if (res.timedOut) throw new AgentTimeoutError(`OpenCode timed out after ${req.timeoutMs}ms`, res.stdout, res.stderr);
    if (res.code !== 0 && !report.error) {
      throw new AgentProcessError(`OpenCode exited with code ${res.code}: ${(res.stderr || res.stdout).slice(-1500)}`, res.stdout, res.stderr, res.code);
    }
    const result = parseOpencodeOutput(res.stdout);
    return { ...result, ...(report.steps > 0 ? { usage: { tokens: report.tokens, costUsd: report.costUsd } } : {}), report };
  } catch (err) {
    if (err instanceof AgentProcessError || err instanceof AgentTimeoutError) err.report = report;
    throw err;
  }
}

const ask = (command: string, args: string[], cwd: string) => spawnCommand(command, args, { cwd, timeoutMs: 30_000, shell: process.platform === 'win32' });

/** An answer of the running OpenCode server. */
async function askServer<T>(command: string, cwd: string, operation: string, params: Record<string, string>): Promise<T[]> {
  const args = Object.entries(params).flatMap(([key, value]) => ['--param', `${key}=${value}`]);
  const { stdout } = await ask(command, ['api', operation, ...args], cwd);
  return (JSON.parse(stdout.slice(stdout.indexOf('{'))) as { data: T[] }).data;
}

/** The tokens that one step sent. */
export async function opencodeChatSize(command: string, chatId: string, cwd: string): Promise<{ start: number; now: number } | undefined> {
  type Message = { tokens?: { input?: number; cache?: { read?: number; write?: number } } };
  const step = async (order: 'asc' | 'desc'): Promise<number | undefined> => {
    const messages = await askServer<Message>(command, cwd, 'session.message.list', { sessionID: chatId, type: 'assistant', limit: '20', order });
    return messages.map((m) => (m.tokens?.input ?? 0) + (m.tokens?.cache?.read ?? 0) + (m.tokens?.cache?.write ?? 0)).find((tokens) => tokens > 0);
  };
  const [start, now] = await Promise.all([step('asc'), step('desc')]);
  return now === undefined ? undefined : { start: start ?? 0, now };
}

/** Pictures from the helpers of the chat that leads the job. */
async function picturesFromHelpers(req: AgentRequest, since: number, leadId: string): Promise<RunReport | undefined> {
  const helpers = await askServer<{ id: string; time: { updated: number } }>(req.command, req.cwd, 'session.list', { parentID: leadId });
  const pictures = [];
  for (const helper of helpers.filter((h) => h.time.updated >= since).sort((a, b) => a.time.updated - b.time.updated)) {
    const { stdout } = await ask(req.command, ['session', 'export', helper.id], req.cwd);
    pictures.push(...exportedPictures(JSON.parse(stdout.slice(stdout.indexOf('{')))));
  }
  return pictures.length > 0 ? { steps: 0, tokens: 0, costUsd: 0, texts: [], pictures } : undefined;
}

/** Pictures from the chat of a role. A chat window has no output to read, but OpenCode keeps the chat. */
export async function picturesFromChat(req: AgentRequest, since: number, leadId?: string): Promise<RunReport | undefined> {
  const run = (args: string[]) => ask(req.command, args, req.cwd);
  try {
    const fromHelpers = leadId ? await picturesFromHelpers(req, since, leadId).catch(() => undefined) : undefined;
    if (fromHelpers) return fromHelpers;
    const list = JSON.parse((await run(['session', 'list', '--format', 'json', '-n', '10'])).stdout) as Array<{ id: string; directory: string; updated: number }>;
    const chat = list.filter((s) => s.updated >= since && path.resolve(s.directory) === path.resolve(req.cwd)).sort((a, b) => b.updated - a.updated)[0];
    if (!chat) return undefined;
    const { stdout } = await run(['session', 'export', chat.id]);
    return { steps: 0, tokens: 0, costUsd: 0, texts: [], pictures: exportedPictures(JSON.parse(stdout.slice(stdout.indexOf('{')))) };
  } catch {
    return undefined; // validation says what is missing
  }
}
