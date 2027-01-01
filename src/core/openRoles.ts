import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, writeFileAtomic } from './fs.js';

/**
 * Chat mode: `run` does the bookkeeping in the background, and one chat leads the job. They talk through small files in
 * logs/. `run` opens a role, `ds-factory next` hands it to the chat, a helper of the chat does the work, and `run` closes
 * the role when its file is there.
 */
export interface OpenRole {
  role: string;
  harness: string;
  /** What the helper reads first. */
  instruction: string;
  output?: string;
  /** Time of the last change of the output before the role started, 0 without a file. */
  outputBefore: number;
  /** Where a helper leaves its notes when the task is too long for one memory. */
  progress?: string;
  /** Why this role works again, in one line for the chat. */
  again?: string;
  startedAt: number;
  /** How often a chat got the text for this role. Whether it started a helper cannot be seen. */
  handedOut: number;
  handedOutAt?: number;
  /** The chat that leads, as its harness names it. */
  chat?: string;
  /** ds-factory sent the chat a message about this role. */
  called?: boolean;
}

/** The chat that called `ds-factory next` last. */
interface LeadChat {
  id?: string;
  at: number;
  full: boolean;
  /** Time of the last decision of the person that it heard about. */
  told?: string;
  /** When it gave the job to a new chat. */
  moved?: number;
  /** The command that reaches an OpenCode chat. Claude Code has no such way, so its chat waits with "next --wait". */
  opencode?: string;
}

/** After this time the person has probably closed the chat. */
export const LEAD_CHAT_MS = 12 * 3_600_000;
/** `next` needs a moment to pick up a new role, so the person is not asked at once. */
const PICKED_UP_MS = 5000;
/** A chat that got a message first has to think. */
const CALLED_MS = 60_000;

const roleFile = (logDir: string, role: string): string => path.join(logDir, `open-${role}.json`);
const leadFile = (logDir: string): string => path.join(logDir, 'lead-chat.json');

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function changedAt(file: string | undefined): number {
  try {
    return file ? fs.statSync(file).mtimeMs : 0;
  } catch {
    return 0;
  }
}

export function writeOpenRole(logDir: string, role: OpenRole): void {
  ensureDir(logDir);
  writeFileAtomic(roleFile(logDir, role.role), `${JSON.stringify(role, null, 2)}\n`);
}

export const readOpenRole = (logDir: string, role: string): OpenRole | undefined => readJson<OpenRole>(roleFile(logDir, role));

export function closeOpenRole(logDir: string, role: string): void {
  fs.rmSync(roleFile(logDir, role), { force: true });
}

export function openRoles(logDir: string): OpenRole[] {
  if (!fs.existsSync(logDir)) return [];
  return fs
    .readdirSync(logDir)
    .filter((name) => /^open-[a-z-]+\.json$/.test(name))
    .sort()
    .flatMap((name) => readJson<OpenRole>(path.join(logDir, name)) ?? []);
}

/** Left by a run that was stopped. */
export function clearOpenRoles(logDir: string): void {
  for (const { role } of openRoles(logDir)) closeOpenRole(logDir, role);
}

/** The file of the role is there, so `run` goes on by itself. */
export const isSaved = (role: OpenRole): boolean => changedAt(role.output) > role.outputBefore;

export function writeLeadChat(logDir: string, chat: LeadChat): void {
  ensureDir(logDir);
  writeFileAtomic(leadFile(logDir), `${JSON.stringify(chat)}\n`);
}

/** The chat that called last, also when it is full or closed. */
export const lastChat = (logDir: string): LeadChat | undefined => readJson<LeadChat>(leadFile(logDir));

/** The chat that can go on with this job, if there is one. */
export function leadChat(logDir: string): LeadChat | undefined {
  const chat = lastChat(logDir);
  return chat && !chat.full && Date.now() - chat.at < LEAD_CHAT_MS ? chat : undefined;
}

/** What the person pastes into a new chat, once. The chat gets everything else from the command. */
export const leadMessage = (jobId: string): string => `Run "npx ds-factory next ${jobId}" and do what it prints.`;

/** The same for a chat that takes over from a full one. */
export const takeOverMessage = (jobId: string): string => `Read docs/handoff-current.md. Then run "npx ds-factory next ${jobId}" and do what it prints.`;

/** A role waits, and no chat has picked it up: the person has to tell a chat to go on. */
export function waitsForChat(logDir: string, jobId: string): { message: string; goOn: boolean; full?: boolean } | undefined {
  const waiting = openRoles(logDir).some((r) => r.handedOut === 0 && Date.now() - r.startedAt > (r.called ? CALLED_MS : PICKED_UP_MS));
  if (!waiting) return undefined;
  return lastChat(logDir)?.full ? { message: takeOverMessage(jobId), goOn: false, full: true } : { message: leadMessage(jobId), goOn: leadChat(logDir) !== undefined };
}
