import path from 'node:path';
import { chatSize, currentChat, type CurrentChat } from '../adapters/leadChat.js';
import type { ChatSize } from '../adapters/claudeChat.js';
import { startRun, type StartRun } from '../core/background.js';
import { resolveRole } from '../core/config.js';
import { ensureDir } from '../core/fs.js';
import { isGitRepo, repoRootOf } from '../core/git.js';
import { jobDir, listJobs, loadJob, resolveJob } from '../core/jobs.js';
import { isJobLocked, isRunActive } from '../core/lock.js';
import { changedAt, isSaved, leadMessage, openRoles, writeLeadChat, writeOpenRole, type OpenRole } from '../core/openRoles.js';
import { stageHint } from '../core/stageHint.js';
import { RUNNABLE_STAGES, TERMINAL_STAGES, type Job } from '../core/types.js';
import { writeHandoff } from './handoff.js';

/** Shorter than the time that a harness gives one command. */
const WAIT_MS = 90_000;
/** Both reviewers open their role at almost the same time. */
const SETTLE_MS = 1500;
/** Another job is running when the run does not get to this one. */
const OTHER_JOB_MS = 10_000;
/** Helpers that end without a file or a note, before the person hears about it. */
const MAX_HELPERS = 3;

interface NextDeps {
  startRun?: StartRun;
  chat?: CurrentChat;
  size?: (chat: CurrentChat | undefined, opencode: string, cwd: string) => Promise<ChatSize | undefined>;
  waitMs?: number;
  /** A person decides, so agents that ds-factory started may not run those commands. */
  agent?: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const count = (n: number): string => n.toLocaleString('en-US');
/** The chat has no other way to find the command than npx. */
const hints = (job: Job): string[] => stageHint(job).map((line) => `- ${line.replace(/(?<!npx )\bds-factory (?=[a-z])/g, 'npx ds-factory ')}`);
const again = (job: Job): string => `npx ds-factory next ${job.id}`;

/** A new chat starts with its own instructions and tools, so it only helps when this one has grown well beyond that. */
export const isFull = (size: ChatSize | undefined, limit: number): boolean => size !== undefined && size.now >= limit && size.now - size.start >= limit * 0.3;

function fullLines(repoRoot: string, job: Job, size: ChatSize, limit: number): string[] {
  writeHandoff(repoRoot, job.id, undefined, [`In a new chat: ${leadMessage(job.id)}`]);
  return [
    `This chat is full: ${count(size.now)} tokens, and the limit is ${count(limit)}. Do not start another helper here.`,
    'The job is saved, and docs/handoff-current.md says where it stands. Tell the person to open a new chat in this project and paste this line:',
    '',
    `  ${leadMessage(job.id)}`,
  ];
}

function helperLines(job: Job, roles: OpenRole[]): string[] {
  const one = roles.length === 1;
  return [
    `Job ${job.id}: ${roles.map((r) => r.role).join(' and ')} ${one ? 'is' : 'are'} next.`,
    '',
    `1. Start ${one ? 'one helper' : `${roles.length} helpers at the same time`} with an empty memory (Claude Code: the Agent tool, type general-purpose. OpenCode: a subagent, type general). ${one ? 'Its whole task is this line' : 'Each one gets one of these lines as its whole task'}:`,
    '',
    ...roles.map((r) => `   Read ${r.instruction} and follow it exactly.`),
    '',
    '   Do not choose a model for the helper. It uses the model of this chat.',
    `2. Wait until ${one ? 'it has' : 'all of them have'} ended. Do not do this work here and do not open the files: that only fills this chat.`,
    `3. Then run: ${again(job)}`,
    '',
    `If you cannot start helpers here, tell the person to open a new chat for each line and to paste it there. When the file is saved, go on with step 3.`,
  ];
}

function otherHarnessLines(job: Job, role: OpenRole): string[] {
  return [
    `Job ${job.id}: ${role.role} is next, and the config gives this role to ${role.harness}, which is not this chat.`,
    `Tell the person to open a new chat in ${role.harness} and to paste this line, then stop:`,
    '',
    `  Read ${role.instruction} and follow it exactly.`,
    '',
    `When the person says that it is done, run: ${again(job)}`,
  ];
}

function personLines(job: Job, agent: boolean): string[] {
  if (TERMINAL_STAGES.includes(job.stage)) return [`Job ${job.id} is finished.`, ...hints(job), 'Tell the person in one or two lines, and stop.'];
  return [
    `Job ${job.id} waits for the person (${job.stage}).`,
    ...hints(job),
    ...(job.question && job.stage !== 'needs-human' ? [`- Question: ${job.question}`] : []),
    '',
    'Tell the person in a few lines what to look at and what they can answer. The dashboard shows it best: npx ds-factory dashboard. Then stop and wait.',
    agent
      ? 'You cannot run these commands. The person decides in the dashboard or in a terminal of their own.'
      : 'Never decide for the person. When they decide here, run exactly the command for what they said.',
    `When it is decided, or the person says to go on, run: ${again(job)}`,
    'The next roles use the model of this chat. To give the next role another one, the person changes it here before going on.',
  ];
}

function pickJob(repoRoot: string, query?: string): Job {
  if (query) return resolveJob(repoRoot, query);
  const open = listJobs(repoRoot).filter((j) => !TERMINAL_STAGES.includes(j.stage));
  const job = open.find((j) => isJobLocked(jobDir(repoRoot, j.id))) ?? open.find((j) => RUNNABLE_STAGES.includes(j.stage)) ?? open[0];
  if (!job) throw new Error('No open job. Create one with "ds-factory brief <file>".');
  return job;
}

/**
 * The next step for the chat that leads the job. Starts the run when none is active, waits until a role or the person is
 * next, and says what the chat has to do. The chat itself stays small, because helpers do the work.
 */
export async function nextStep(cwd: string, query?: string, deps: NextDeps = {}): Promise<string[]> {
  if (!isGitRepo(cwd)) throw new Error('Not inside a git repository. Run "ds-factory init" in your project first.');
  const repoRoot = repoRootOf(cwd);
  let job = pickJob(repoRoot, query);
  const dir = jobDir(repoRoot, job.id);
  const logDir = path.join(dir, 'logs');
  ensureDir(logDir);
  const agent = deps.agent ?? Boolean(process.env.DS_FACTORY_AGENT);
  const chat = 'chat' in deps ? deps.chat : currentChat();
  const settings = resolveRole(job.config, 'planner');
  if (settings.mode === 'cli') throw new Error(`ds-factory runs the agents of this job itself (mode: cli). Use "ds-factory run ${job.id}".`);

  const size = await (deps.size ?? chatSize)(chat, Object.values(job.config.harnesses).find((h) => /open/.test(h.command))?.command ?? 'opencode', repoRoot);
  const full = isFull(size, settings.chatLimit);
  writeLeadChat(logDir, { ...(chat ? { id: chat.id } : {}), at: Date.now(), full });

  const began = Date.now();
  let ended: { problem?: string } | undefined;
  let running = false;
  let seen = '';
  let seenAt = 0;
  let notOurs = 0;
  while (Date.now() - began < (deps.waitMs ?? WAIT_MS)) {
    job = loadJob(repoRoot, job.id);
    if (!isRunActive(repoRoot)) {
      if (!RUNNABLE_STAGES.includes(job.stage)) {
        const lines = personLines(job, agent);
        return full && !TERMINAL_STAGES.includes(job.stage) ? [...lines, '', ...fullLines(repoRoot, job, size!, settings.chatLimit)] : lines;
      }
      if (full) return fullLines(repoRoot, job, size!, settings.chatLimit);
      if (ended) return [`The run of job ${job.id} stopped: ${ended.problem ?? 'without a reason'}`, 'Tell the person this, and stop.'];
      if (!running) {
        running = true;
        (deps.startRun ?? startRun)(repoRoot, job.id, path.join(logDir, `run-${Date.now()}.log`), (problem) => {
          ended = { ...(problem ? { problem } : {}) };
        }, { DS_FACTORY_LED: '1' });
      }
    } else if (!isJobLocked(dir)) {
      notOurs ||= Date.now();
      if (Date.now() - notOurs > OTHER_JOB_MS) return ['Another job is running, and only one runs at a time.', `When it is done, run: ${again(job)}`];
    } else {
      notOurs = 0;
      const roles = openRoles(logDir).filter((r) => !isSaved(r));
      const state = roles.map((r) => `${r.role}:${r.startedAt}`).join();
      if (state !== seen) {
        seen = state;
        seenAt = Date.now();
      } else if (roles.length > 0 && Date.now() - seenAt >= SETTLE_MS) {
        return full ? fullLines(repoRoot, job, size!, settings.chatLimit) : handOut(repoRoot, logDir, job, roles, chat);
      }
    }
    await sleep(300);
  }
  return [`Job ${job.id} is still working (${job.stage}). No helper is needed for this part.`, `Run again: ${again(job)}`];
}

function handOut(repoRoot: string, logDir: string, job: Job, roles: OpenRole[], chat: CurrentChat | undefined): string[] {
  const foreign = chat && roles.find((r) => !r.harness.toLowerCase().includes(chat.harness === 'claude' ? 'claude' : 'open'));
  // A note is progress, so only helpers that left nothing count.
  const stuck = roles.find((r) => r.handedOut >= MAX_HELPERS && changedAt(r.progress) <= (r.handedOutAt ?? 0));
  for (const role of roles) {
    const handedOut = stuck ? 0 : changedAt(role.progress) > (role.handedOutAt ?? 0) ? 1 : role.handedOut + 1;
    writeOpenRole(logDir, { ...role, handedOut, handedOutAt: Date.now(), ...(chat ? { chat: chat.id } : {}) });
  }
  if (stuck) {
    return [
      `${MAX_HELPERS} helpers ended without the file of ${stuck.role}: ${path.relative(repoRoot, stuck.output ?? stuck.instruction).replaceAll('\\', '/')}`,
      'Tell the person what the last helper reported, and stop.',
      `To try once more, run: ${again(job)}`,
    ];
  }
  if (foreign) return otherHarnessLines(job, foreign);
  const later = roles.length === 1 && roles[0].handedOut > 0;
  const note = later && changedAt(roles[0].progress) > (roles[0].handedOutAt ?? 0) ? 'The last helper stopped early and left a note. The next one goes on from there.' : 'The last helper ended without saving its file, so it is given to a new one.';
  return [...(later ? [note, ''] : []), ...helperLines(job, roles)];
}
