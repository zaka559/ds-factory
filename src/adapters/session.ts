import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from '../core/fs.js';
import { validateTaskOutput } from '../core/contracts.js';
import { openChatWindow } from './chatWindow.js';
import { picturesFromChat } from './opencode.js';
import { AgentTimeoutError } from './types.js';
import type { AgentRequest, AgentResult, RunReport } from '../core/types.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function statMtime(file: string): number {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

/** How long to wait for previews once notes.md is there; after that validation reports what is missing. */
const PREVIEW_GRACE_MS = 120_000;

/** How often to look in the chat for exported pictures. */
const CHAT_POLL_MS = 10_000;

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

/** The person's chat does the work. Each role gets a chat of its own, so none fills up or reviews its own work. */
export async function runSessionAgent(req: AgentRequest, openWindow = openChatWindow): Promise<AgentResult> {
  ensureDir(req.logDir);
  const promptFile = path.join(req.logDir, `prompt-${req.role}-${Date.now()}.md`);
  fs.writeFileSync(promptFile, req.prompt, 'utf8');
  const out = req.outputPath ? path.resolve(req.outputPath) : undefined;
  const beforeMtime = out ? statMtime(out) : 0;
  const beforeText = out ? readText(out) : '';
  const sessionCommand = renderSessionCommand(req, promptFile, out);
  const handoffFile = req.handoff?.(`${req.role}: in a new chat, read ${promptFile} and follow it.${out ? ` It writes ${out}` : ''}`);
  const instruction = [
    `# ds-factory session handoff`,
    ``,
    `Role: ${req.role}`,
    `This chat is only for this role.`,
    ...(handoffFile ? [`Where the job stands: ${handoffFile}`] : []),
    ``,
    `## What to do`,
    `1. Read the role prompt: ${promptFile}`,
    `2. Follow it exactly.`,
    out ? `3. Write the required artifact to: ${out}` : `3. Produce the artifact described in the prompt.`,
    `4. Then stop. Do not start the next role and do not run ds-factory: it notices the saved file and continues in a new chat.`,
    ``,
    `Prompt file: ${promptFile}`,
    ...(out ? [`Expected output: ${out}`] : []),
  ].join('\n');
  const instructionFile = path.join(req.logDir, `session-${req.role}-${Date.now()}.md`);
  fs.writeFileSync(instructionFile, instruction, 'utf8');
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

  const started = Date.now();
  let seen = '';
  let settledAt = 0;
  let report: RunReport | undefined;
  let askedAt = 0;
  while (Date.now() - started < req.timeoutMs) {
    if (out) {
      const mtime = statMtime(out);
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
      const noPreviews = req.role === 'designer' && !validateTaskOutput(path.dirname(out)).ok;
      // Once in any case: after a revision the previews of the last round are still there.
      const ask = askedAt === 0 || (noPreviews && Date.now() - askedAt > CHAT_POLL_MS);
      if (changed && settledAt > 0 && ask && req.role === 'designer' && req.harness.toLowerCase().includes('open')) {
        askedAt = Date.now();
        report = await picturesFromChat(req, started);
      }
      const waitForPreviews = noPreviews && !report?.pictures.length && Date.now() - settledAt < PREVIEW_GRACE_MS;
      if (changed && text.trim().length > 0 && settledAt > 0 && !waitForPreviews) {
        fs.writeFileSync(path.join(req.logDir, `session-${req.role}-${Date.now()}.log`), `completed\nprompt=${promptFile}\noutput=${out}\n`, 'utf8');
        return { text, sessionId: req.sessionId, ...(report ? { report } : {}) };
      }
    }
    await sleep(1000);
  }
  throw new AgentTimeoutError(`Session mode timed out after ${req.timeoutMs}ms waiting for ${out ?? 'output'}`);
}
