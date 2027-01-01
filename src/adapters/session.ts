import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from '../core/fs.js';
import { validateTaskOutput } from '../core/contracts.js';
import { openChatWindow } from './chatWindow.js';
import { messageOpencodeChat, opencodeChatUsage, picturesFromChat } from './opencode.js';
import { claudeChatTokens, claudePictures } from './claudeChat.js';
import { changedAt, closeOpenRole, leadChat, leadMessage, readOpenRole, writeOpenRole } from '../core/openRoles.js';
import { AgentTimeoutError } from './types.js';
import type { AgentRequest, AgentResult, AgentUsage, LeadRequest, RunReport } from '../core/types.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How long to wait for previews once notes.md is there; after that validation reports what is missing. */
const PREVIEW_GRACE_MS = 120_000;

/** How often to look in the chat for exported pictures. */
const CHAT_POLL_MS = 10_000;

/** How long a role waits for a chat to pick it up. The person may be away. */
const PICK_UP_MS = 2 * 3_600_000;

/** After this many steps a new helper is cheaper, because every step sends the whole memory again. */
const HELPER_STEPS = 30;

function readText(file: string): string {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function renderSessionCommand(req: AgentRequest, promptFile: string, out?: string): string | undefined {
  if (!req.sessionCommand) return undefined;
  return req.sessionCommand
    .replaceAll('{prompt}', promptFile)
    .replaceAll('{output}', out ?? '')
    .replaceAll('{role}', req.role)
    .replaceAll('{model}', req.modelId)
    .replaceAll('{cwd}', req.cwd);
}

/**
 * The role prompt is part of the first file. As a file of its own it cost every role one more step, and each step sends
 * the whole conversation again. A shell command that printed it also cut out its middle.
 */
const PROMPT_FOLLOWS = '1. Your role prompt is the rest of this file. Follow it exactly.';
const withPrompt = (req: AgentRequest, lines: string[]): string => [...lines, '', '# Role prompt', '', req.prompt].join('\n');

/** What a helper reads first. */
function helperInstruction(req: AgentRequest, lead: LeadRequest, out?: string): string {
  return withPrompt(req, [
    '# ds-factory: work for one helper',
    '',
    `Role: ${req.role}`,
    'You work only as this role. The chat that started you leads the job.',
    `Working directory of this role: ${req.cwd}`,
    '',
    '## What to do',
    PROMPT_FOLLOWS,
    out ? `2. Write the required artifact to: ${out}` : '2. Produce the artifact described in the prompt.',
    '3. Then stop. Do not start the next role and do not run ds-factory, except for a command that the role prompt names: it notices the saved file.',
    '4. Answer with at most five short lines: what you made, and what the person has to know.',
    ...(lead.progress
      ? [
          '',
          '## When the task is long',
          `- Notes of earlier helpers on this task: ${lead.progress}. If the file exists, read it first and go on from there.`,
          `- After about ${HELPER_STEPS} steps, finish the section you are in. If the task is not complete then, write into that file what is finished, the file, page and board ids, your colors, type and spacing, and what is still to do. Do not write the artifact yet. Answer "Not finished", and a new helper goes on.`,
        ]
      : []),
    '',
  ]);
}

/** Jobs of this process whose chat was opened, or whose line was shown. The reviewers start together and need only one. */
const told = new Set<string>();

/** `run` was started by the person or the dashboard, so somebody has to tell a chat that there is work. */
async function callChat(req: AgentRequest, lead: LeadRequest, instructionFile: string, openWindow: typeof openChatWindow): Promise<void> {
  if (process.env.DS_FACTORY_LED || told.has(req.logDir)) return;
  told.add(req.logDir);
  const line = leadMessage(lead.jobId);
  const chat = leadChat(req.logDir);
  const known = chat !== undefined;
  if (chat?.opencode && chat.id && (await messageOpencodeChat(chat.opencode, chat.id, `Job ${lead.jobId} goes on. ${line}`, lead.cwd))) {
    const role = readOpenRole(req.logDir, req.role);
    if (role?.handedOut === 0) writeOpenRole(req.logDir, { ...role, called: true });
    console.log('[ds-factory] The chat that leads this job got a message and goes on. Leave this running.');
    return;
  }
  const opened = !known && req.openChat === true && (await openWindow({ ...req, cwd: lead.cwd, extraArgs: lead.extraArgs, firstMessage: line }, instructionFile));
  console.log([
    '',
    opened
      ? '[ds-factory] Opened a chat window that leads this job.'
      : known
        ? `[ds-factory] The chat that leads this job goes on when it is waiting. If it does not, write "go on" there. If it is closed, open a new one and paste: ${line}`
        : `[ds-factory] Open a new chat in this project and paste: ${line}`,
    '[ds-factory] Each role works as a helper of that chat, with its model. Leave this running.',
  ].join('\n'));
}

/** The person's chat does the work. Each role gets a helper or a chat of its own, so none fills up or reviews its own work. */
export async function runSessionAgent(req: AgentRequest, openWindow = openChatWindow): Promise<AgentResult> {
  ensureDir(req.logDir);
  const promptFile = path.join(req.logDir, `prompt-${req.role}-${Date.now()}.md`);
  fs.writeFileSync(promptFile, req.prompt, 'utf8');
  const out = req.outputPath ? path.resolve(req.outputPath) : undefined;
  const beforeMtime = changedAt(out);
  const beforeText = out ? readText(out) : '';
  const sessionCommand = renderSessionCommand(req, promptFile, out);
  const { lead } = req;
  const handoffFile = req.handoff?.(lead ? `In the chat that leads this job write "go on", or in a new chat: ${leadMessage(lead.jobId)}` : `${req.role}: in a new chat, read ${promptFile} and follow it.${out ? ` It writes ${out}` : ''}`);
  const instruction = lead ? helperInstruction(req, lead, out) : withPrompt(req, [
    `# ds-factory session handoff`,
    ``,
    `Role: ${req.role}`,
    `This chat is only for this role.`,
    ...(handoffFile ? [`Where the job stands: ${handoffFile}`] : []),
    ``,
    `## What to do`,
    PROMPT_FOLLOWS,
    out ? `2. Write the required artifact to: ${out}` : `2. Produce the artifact described in the prompt.`,
    `3. Then stop. Do not start the next role and do not run ds-factory, except for a command that the role prompt names: it notices the saved file and continues in a new chat.`,
  ]);
  const instructionFile = path.join(req.logDir, `session-${req.role}-${Date.now()}.md`);
  fs.writeFileSync(instructionFile, instruction, 'utf8');
  const started = Date.now();
  try {
    if (lead) {
      writeOpenRole(req.logDir, { role: req.role, harness: req.harness, instruction: instructionFile, ...(out ? { output: out } : {}), outputBefore: beforeMtime, ...(lead.progress ? { progress: lead.progress } : {}), ...(lead.again ? { again: lead.again } : {}), startedAt: started, handedOut: 0 });
      await callChat(req, lead, instructionFile, openWindow);
      console.log(`[ds-factory] ${req.role}: waiting for ${out ?? 'its file'}`);
    } else {
      await openRoleChat(req, instructionFile, promptFile, openWindow, out, sessionCommand);
    }
    return await waitForFile(req, instructionFile, promptFile, started, beforeMtime, beforeText, out);
  } finally {
    if (lead) closeOpenRole(req.logDir, req.role);
  }
}

async function openRoleChat(req: AgentRequest, instructionFile: string, promptFile: string, openWindow: typeof openChatWindow, out?: string, sessionCommand?: string): Promise<void> {
  const opened = req.openChat === true && (await openWindow(req, instructionFile, sessionCommand));
  console.log([
    '',
    `[ds-factory] SESSION MODE (${req.role})`,
    opened
      ? `[ds-factory] Opened a new chat window for this role. Do not do its work in this chat.`
      : `[ds-factory] Open a new chat for this role and paste: Read ${instructionFile} and follow it exactly.`,
    `[ds-factory] Model: the one that is selected in that chat. You can change it there at any time.`,
    `[ds-factory] Prompt: ${promptFile}`,
    ...(out ? [`[ds-factory] Output: ${out}`] : []),
    ...(sessionCommand && !opened ? [`[ds-factory] Command: ${sessionCommand}`] : []),
    `[ds-factory] Waiting for artifact...`,
  ].join('\n'));
}

/** Pictures that the design tool showed to the agent. The harness keeps them in the chat. */
async function exportedInChat(req: AgentRequest, instructionFile: string, since: number, leadId?: string): Promise<RunReport | undefined> {
  if (!req.harness.toLowerCase().includes('claude')) return picturesFromChat(req, since, leadId);
  try {
    return { steps: 0, tokens: 0, costUsd: 0, texts: [], pictures: claudePictures(instructionFile, since) };
  } catch {
    return undefined; // validation says what is missing
  }
}

/** What the role used. Its last answer comes after the file is saved, so that one is missing. */
async function usedInChat(req: AgentRequest, instructionFile: string, since: number, leadId?: string): Promise<AgentUsage | undefined> {
  try {
    if (req.harness.toLowerCase().includes('claude')) {
      const tokens = claudeChatTokens(instructionFile, since, req.lead !== undefined);
      return tokens === undefined ? undefined : { tokens };
    }
    return req.lead && !leadId ? undefined : await opencodeChatUsage(req, instructionFile, since, leadId);
  } catch {
    return undefined; // only a number for the person, so the work goes on without it
  }
}

async function waitForFile(req: AgentRequest, instructionFile: string, promptFile: string, started: number, beforeMtime: number, beforeText: string, out?: string): Promise<AgentResult> {
  const { lead } = req;
  const openRole = () => (lead ? readOpenRole(req.logDir, req.role) : undefined);
  /** A helper has its full time from the moment it starts. */
  const deadline = (): number => {
    if (!lead) return started + req.timeoutMs;
    const at = openRole()?.handedOutAt;
    return at ? at + req.timeoutMs : started + PICK_UP_MS;
  };
  let seen = '';
  let settledAt = 0;
  let report: RunReport | undefined;
  let askedAt = 0;
  while (Date.now() < deadline()) {
    if (out) {
      const mtime = changedAt(out);
      const text = readText(out);
      const changed = mtime > beforeMtime || (text.length > 0 && text !== beforeText);
      // Accept only a file that stopped changing, so a half-written artifact is not picked up.
      const state = `${mtime}:${text.length}`;
      if (state !== seen) {
        seen = state;
        settledAt = 0;
      } else if (settledAt === 0) {
        settledAt = Date.now();
      }
      const noPreviews = req.role === 'designer' && !req.picturesLater && !validateTaskOutput(path.dirname(out)).ok;
      // Once in any case: after a revision the previews of the last round are still there.
      const ask = askedAt === 0 || (noPreviews && Date.now() - askedAt > CHAT_POLL_MS);
      if (changed && settledAt > 0 && ask && req.role === 'designer' && !req.picturesLater) {
        askedAt = Date.now();
        report = await exportedInChat(req, instructionFile, started, openRole()?.chat);
      }
      const waitForPreviews = noPreviews && !report?.pictures.length && Date.now() - settledAt < PREVIEW_GRACE_MS;
      if (changed && text.trim().length > 0 && settledAt > 0 && !waitForPreviews) {
        fs.writeFileSync(path.join(req.logDir, `session-${req.role}-${Date.now()}.log`), `completed\nprompt=${promptFile}\noutput=${out}\n`, 'utf8');
        const usage = await usedInChat(req, instructionFile, started, openRole()?.chat);
        return { text, sessionId: req.sessionId, ...(usage ? { usage } : {}), ...(report ? { report } : {}) };
      }
    }
    await sleep(1000);
  }
  const minutes = Math.round((Date.now() - started) / 60_000);
  throw new AgentTimeoutError(lead && !openRole()?.handedOutAt ? `No chat picked up the ${req.role} within ${minutes} minutes` : `Session mode timed out after ${minutes} minutes waiting for ${out ?? 'output'}`);
}
