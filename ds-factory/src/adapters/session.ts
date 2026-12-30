import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from '../core/fs.js';
import { AgentTimeoutError } from './types.js';
import type { AgentRequest, AgentResult } from '../core/types.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function statMtime(file: string): number {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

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

export async function runSessionAgent(req: AgentRequest): Promise<AgentResult> {
  ensureDir(req.logDir);
  const promptFile = path.join(req.logDir, `prompt-${req.role}-${Date.now()}.md`);
  fs.writeFileSync(promptFile, req.prompt, 'utf8');
  const out = req.outputPath ? path.resolve(req.outputPath) : undefined;
  const beforeMtime = out ? statMtime(out) : 0;
  const beforeText = out ? readText(out) : '';
  const sessionCommand = renderSessionCommand(req, promptFile, out);
  const instruction = [
    `# ds-factory session handoff`,
    ``,
    `Role: ${req.role}`,
    `Harness mode: session (in-session). No external CLI agent was spawned.`,
    ``,
    `## What to do`,
    `1. Read the role prompt: ${promptFile}`,
    `2. Follow it exactly.`,
    out ? `3. Write the required artifact to: ${out}` : `3. Produce the artifact described in the prompt.`,
    `4. When the artifact is saved, ds-factory will continue automatically.`,
    ...(sessionCommand ? ['', '## Suggested command', '```sh', sessionCommand, '```'] : []),
    ``,
    `Prompt file: ${promptFile}`,
    ...(out ? [`Expected output: ${out}`] : []),
  ].join('\n');
  const instructionFile = path.join(req.logDir, `session-${req.role}-${Date.now()}.md`);
  fs.writeFileSync(instructionFile, instruction, 'utf8');
  console.log([
    '',
    `[ds-factory] SESSION MODE (${req.role})`,
    `[ds-factory] Prompt: ${promptFile}`,
    ...(out ? [`[ds-factory] Output: ${out}`] : []),
    ...(sessionCommand ? [`[ds-factory] Command: ${sessionCommand}`] : []),
    `[ds-factory] Waiting for artifact...`,
  ].join('\n'));

  const started = Date.now();
  while (Date.now() - started < req.timeoutMs) {
    if (out) {
      const mtime = statMtime(out);
      const text = readText(out);
      const changed = mtime > beforeMtime || (text.length > 0 && text !== beforeText);
      if (changed && text.trim().length > 0) {
        fs.writeFileSync(path.join(req.logDir, `session-${req.role}-${Date.now()}.log`), `completed\nprompt=${promptFile}\noutput=${out}\n`, 'utf8');
        return { text, sessionId: req.sessionId };
      }
    }
    await sleep(2000);
  }
  throw new AgentTimeoutError(`Session mode timed out after ${req.timeoutMs}ms waiting for ${out ?? 'output'}`);
}
