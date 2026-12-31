// Design tasks that stay affordable: short conversations, saved pictures and progress, and a limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agent, brief, drive, NOTES, PNG, TASK, withRepo, write } from './agent.js';
import { createTestEnv, FIXTURES_DIR } from './helpers.js';
import { AgentLimitError, AgentProcessError } from '../src/adapters/index.js';
import { parseOpencodeOutput, picturesFromChat, runOpencode } from '../src/adapters/opencode.js';
import { spawnCommand } from '../src/adapters/process.js';
import { runSessionAgent } from '../src/adapters/session.js';
import { exportedPictures, readRun } from '../src/adapters/runReport.js';
import { approveJob, requestChanges, retryJob } from '../src/commands/actions.js';
import { loadConfig } from '../src/core/config.js';
import { jobDir, loadJob } from '../src/core/jobs.js';
import { clearProgress, missingPreviews, placePreviews, readProgress, recoverStopped, saveProgress } from '../src/core/progress.js';
import { DESIGN_STEPS } from '../src/core/runRole.js';
import type { AgentRequest, AgentResult, PlanTask, RunReport } from '../src/core/types.js';
import { planForTask } from '../src/prompts.js';
import { defaultAnswers, renderConfig } from '../src/setup/render.js';

const BOARD = '0c1771d8-e65f-8028-8009-2e760fa841cb';
const PHONE = '0c1771d8-e65f-8028-8009-2e760fa84000';
const PNG_URI = `data:image/png;base64,${PNG.toString('base64')}`;
const SUMMARY = `Finished: desktop board ${BOARD} on page "Home". Colors: ink #11120F, lime #C6F432. Type: Host Grotesk 700 and 400. Still to do: the phone board at 390, then export both boards and write notes.md. Spacing 8, 16, 24.`;
const report = (over: Partial<RunReport> = {}): RunReport => ({ steps: DESIGN_STEPS, tokens: 500_000, costUsd: 0, texts: [SUMMARY], pictures: [], ...over });
const listing = (...lines: string[]): string => `${NOTES}\nPreviews:\n${lines.join('\n')}\n`;

/** An OpenCode event for a script that called other tools. */
const toolEvent = (calls: Array<{ tool: string; shapeId?: string; status?: string }>, uris: string[]): object => ({
  type: 'tool_use',
  part: {
    tool: 'execute',
    state: {
      status: 'completed',
      input: { code: 'return await tools.penpot.export_shape(...)' },
      metadata: {
        metadata: { toolCalls: calls.map((c) => ({ tool: c.tool, status: c.status ?? 'completed', input: { shapeId: c.shapeId } })) },
        content: [{ type: 'text', text: 'null' }, ...uris.map((uri) => ({ type: 'file', uri, mime: 'image/png' }))],
      },
    },
  },
});
const step = (input: number, cached: number, cost = 0): object => ({ type: 'step_finish', part: { tokens: { input, output: 10, reasoning: 5, cache: { read: cached, write: 1 } }, cost } });
const lines = (...events: object[]): string => events.map((e) => JSON.stringify(e)).join('\n');

/** Runs the designer with one entry per conversation; every other role works normally. */
function conversations(calls: AgentRequest[], script: Array<(req: AgentRequest) => Partial<AgentResult> | void>): (req: AgentRequest) => Promise<AgentResult> {
  const normal = agent();
  return async (req) => {
    if (req.role !== 'designer') return normal(req);
    calls.push(req);
    const turn = script[calls.length - 1];
    assert.ok(turn, `conversation ${calls.length} was not expected`);
    return { text: 'x', sessionId: `s-${calls.length}`, ...(turn(req) ?? {}) };
  };
}

function setDesign(repo: string, change: (yaml: string) => string): void {
  const file = path.join(repo, '.ds-factory', 'config.yaml');
  fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
}
const usePenpot = (repo: string): void => setDesign(repo, (y) => y.replace('tool: "pen.dev"', 'tool: "Penpot"'));

async function toDesign(repo: string, id: string): Promise<void> {
  await drive(repo, id);
  await approveJob(repo, id);
  assert.equal(loadJob(repo, id).stage, 'design');
}

test('run report: steps, all tokens, messages and pictures, also from a run that was cut off', () => {
  const out = lines(step(100, 2000, 0.01), { type: 'text', part: { type: 'text', text: ' Hello ' } }, toolEvent([{ tool: 'penpot.export_shape', shapeId: BOARD }], [PNG_URI]), step(50, 3000, 0.02));
  const run = readRun(`${out}\n{"type":"step_fin`);
  assert.deepEqual([run.steps, run.tokens, run.texts, run.limited], [2, 100 + 2000 + 50 + 3000 + 2 * 16, ['Hello'], undefined]);
  assert.equal(run.costUsd.toFixed(2), '0.03');
  assert.deepEqual(run.pictures.map((p) => [p.shape, p.data.equals(PNG)]), [[BOARD, true]]);
  assert.equal(readRun('').steps, 0);
});

test('run report: only exported pictures that belong to one shape are kept', () => {
  const pictures = (calls: Parameters<typeof toolEvent>[0], uris: string[]): string[] => exportedPictures(toolEvent(calls, uris)).map((p) => p.shape);
  const exported = { tool: 'penpot.export_shape', shapeId: BOARD };
  assert.deepEqual(pictures([exported, { tool: 'penpot.export_shape', shapeId: PHONE }], [PNG_URI, PNG_URI]), [BOARD, PHONE]);
  assert.deepEqual(pictures([exported, { tool: 'penpot.export_shape', shapeId: PHONE, status: 'error' }], [PNG_URI]), [BOARD], 'a failed call has no picture');
  assert.deepEqual(pictures([exported, { tool: 'penpot.export_shape', shapeId: PHONE }], [PNG_URI]), [], 'nobody knows which one it is');
  assert.deepEqual(pictures([{ tool: 'penpot.execute_code' }], [PNG_URI]), []);
  // A reference that the agent looked at is not a preview.
  assert.deepEqual(exportedPictures({ state: { input: { path: 'header.jpg' }, metadata: { content: [{ type: 'file', uri: PNG_URI }] } } }), []);
  // The tool called directly, and a chat that was exported.
  assert.deepEqual(exportedPictures({ messages: [{ content: [{ type: 'tool', state: { input: { shapeId: BOARD }, content: [{ type: 'file', uri: PNG_URI }] } }] }] }).map((p) => p.shape), [BOARD]);
});

test('run report: a usage limit is told apart from other errors, with the time to try again', () => {
  const event = (error: object): string => JSON.stringify({ type: 'error', timestamp: Date.now(), error });
  const limit = event({ type: 'provider.free-limit', message: 'Free usage limit reached.', status: 429, retryAfterMs: 60_000 });
  assert.match(readRun(limit).error!, /Free usage limit reached\. You can try again after \d\d:\d\d/);
  assert.throws(() => parseOpencodeOutput(limit), (err: Error) => err instanceof AgentLimitError && /try again after/.test(err.message));
  assert.throws(
    () => parseOpencodeOutput(event({ type: 'provider.auth', message: 'Bad key', status: 401 })),
    (err: Error) => err instanceof AgentProcessError && !(err instanceof AgentLimitError) && /Bad key/.test(err.message),
  );
  assert.equal(readRun(event({ type: 'context-limit', message: 'Too long' })).limited, undefined);
});

test('OpenCode: the log is named after the task, written while the agent works, and has an end', async () => {
  const env = createTestEnv('ds-factory-designer-');
  try {
    const seen: string[] = [];
    await spawnCommand(process.execPath, ['-e', 'console.log("one"); setTimeout(() => console.log("two"), 300)'], { cwd: env.root, onStdout: (chunk) => seen.push(chunk) });
    assert.match(seen[0], /^one\r?\n$/, 'output arrives before the program ends');
    const logDir = path.join(env.root, 'logs');
    const script = path.join(env.root, 'events.mjs');
    write(script, `process.stdout.write(${JSON.stringify(lines(step(10, 20), { type: 'text', part: { text: 'done' } }))});`);
    const res = await runOpencode({ role: 'designer', taskId: 'T1', prompt: 'p', cwd: env.root, harness: 'opencode', command: `node "${script}"`, extraArgs: [], modelId: 'm', timeoutMs: 20_000, logDir });
    assert.deepEqual([res.text, res.report?.steps, res.usage?.tokens], ['done', 1, 46]);
    const log = fs.readdirSync(logDir).find((f) => f.endsWith('.log'))!;
    assert.match(log, /^opencode-designer-T1-\d+\.log$/);
    assert.match(fs.readFileSync(path.join(logDir, log), 'utf8'), /\n--- stderr ---\n/);
  } finally {
    env.cleanup();
  }
});

test('chat window: pictures come from the chat that worked in this folder', async (t) => {
  t.mock.method(console, 'log', () => undefined);
  const env = createTestEnv('ds-factory-designer-');
  try {
    const now = Date.now();
    const chat = { info: {}, messages: [{ content: [{ type: 'tool', state: { input: { shapeId: BOARD }, content: [{ type: 'file', uri: PNG_URI }] } }] }] };
    const list = [{ id: 'other', directory: FIXTURES_DIR, updated: now + 9 }, { id: 'old', directory: env.root, updated: now - 9 }, { id: 'mine', directory: env.root, updated: now + 1 }];
    const script = path.join(env.root, 'opencode.mjs');
    write(script, `const [, sub, id] = process.argv.slice(2);\nconsole.log(sub === 'list' ? ${JSON.stringify(JSON.stringify(list))} : id === 'mine' ? ${JSON.stringify(JSON.stringify(chat))} : 'wrong chat ' + id);\n`);
    const req: AgentRequest = { role: 'designer', prompt: 'p', cwd: env.root, harness: 'opencode', command: `node "${script}"`, extraArgs: [], modelId: 'm', timeoutMs: 20_000, logDir: env.root };
    assert.deepEqual((await picturesFromChat(req, now))?.pictures.map((p) => p.shape), [BOARD]);
    assert.equal(await picturesFromChat(req, now + 60_000), undefined);
    assert.equal(await picturesFromChat({ ...req, command: `node "${path.join(env.root, 'none.mjs')}"` }, now), undefined);

    // A revision: the previews of the last round are there, and the new pictures are still collected.
    write(script, fs.readFileSync(script, 'utf8').replaceAll(String(now + 1), String(now + 3_600_000)));
    const out = path.join(env.root, 'design', 'T1', 'notes.md');
    write(path.join(path.dirname(out), 'previews', '01.png'), PNG);
    setTimeout(() => write(out, NOTES), 200);
    const res = await runSessionAgent({ ...req, mode: 'session', outputPath: out, logDir: path.join(env.root, 'logs') });
    assert.deepEqual(res.report?.pictures.map((p) => p.shape), [BOARD]);
  } finally {
    env.cleanup();
  }
});

test('previews: named in notes.md, in their real format, and a missing one is reported', async () => {
  const env = createTestEnv('ds-factory-designer-');
  try {
    const dir = env.root;
    const previews = path.join(dir, 'design', 'T1', 'previews');
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
    saveProgress(dir, 'T1', report({ pictures: [{ shape: BOARD, data: PNG }, { shape: BOARD, data: jpg }, { shape: '../evil', data: PNG }, { shape: PHONE, data: Buffer.from('no picture') }] }), 'x');
    assert.deepEqual(fs.readdirSync(path.join(dir, 'logs', 'exports-T1')), [`${BOARD}.jpg`], 'the last picture of a board counts');
    write(path.join(dir, 'design', 'T1', 'notes.md'), listing(`- 01-desktop.png = ${BOARD}`, `- \`02-mobile.png\` = \`${PHONE}\``));
    placePreviews(dir, 'T1');
    assert.deepEqual(fs.readdirSync(previews), ['01-desktop.jpg']);
    const missing = missingPreviews(dir, 'T1');
    assert.equal(missing.length, 1);
    assert.match(missing[0], /02-mobile\.png.*export_shape/);

    fs.rmSync(previews, { recursive: true });
    write(path.join(dir, 'design', 'T1', 'notes.md'), NOTES);
    placePreviews(dir, 'T1');
    assert.deepEqual(fs.readdirSync(previews), [`board-${BOARD.slice(-12)}.jpg`], 'without names, every exported board is shown');
    clearProgress(dir, 'T2');
    assert.match(readProgress(dir, 'T1'), /lime #C6F432/);
    clearProgress(dir);
    assert.equal(readProgress(dir, 'T1'), '');
    assert.equal(fs.existsSync(path.join(dir, 'logs', 'exports-T1')), false);
  } finally {
    env.cleanup();
  }
});

test('design: a long task goes on in a fresh conversation, with a note and without the old session', async () => {
  await withRepo(async (repo, env) => {
    usePenpot(repo);
    const id = brief(repo, env);
    await toDesign(repo, id);
    const calls: AgentRequest[] = [];
    const job = await drive(repo, id, conversations(calls, [
      () => ({ report: report({ pictures: [{ shape: BOARD, data: PNG }] }), usage: { tokens: 500_000 } }),
      (req) => {
        write(req.outputPath!, listing(`- 01-desktop.png = ${BOARD}`, `- 02-mobile.png = ${PHONE}`));
        return { report: report({ steps: 8, pictures: [{ shape: PHONE, data: PNG }] }), usage: { tokens: 200_000 } };
      },
    ]));
    assert.equal(job.stage, 'design-review', job.error);
    assert.deepEqual(calls.map((c) => [c.taskId, c.sessionId]), [['T1', undefined], ['T1', undefined]]);
    assert.doesNotMatch(calls[0].prompt, /## Where this task stands/);
    assert.match(calls[1].prompt, /## Where this task stands[\s\S]*Still to do: the phone board at 390/);
    assert.doesNotMatch(calls[1].prompt, /previous attempt was refused/, 'reaching the step limit is no failure');
    const dir = jobDir(repo, id);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'design', 'T1', 'previews')).sort(), ['01-desktop.png', '02-mobile.png']);
    assert.equal(readProgress(dir, 'T1'), '');
    assert.deepEqual(job.metrics.filter((m) => m.role === 'designer').map((m) => m.tokens), [500_000, 200_000]);
  });
});

test('design: the old notes of a revision do not count as finished', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toDesign(repo, id);
    assert.equal((await drive(repo, id)).stage, 'design-review');
    await requestChanges(repo, id, 'bigger title');
    const calls: AgentRequest[] = [];
    const job = await drive(repo, id, conversations(calls, [
      () => ({ report: report() }),
      (req) => write(req.outputPath!, `${NOTES}\nBigger title.\n`),
    ]));
    assert.deepEqual([job.stage, calls.length], ['design-review', 2]);
  });
});

test('design: at the token limit the person decides, and a retry goes on from the note', async () => {
  await withRepo(async (repo, env) => {
    setDesign(repo, (y) => y.replace('  tool: "pen.dev"', '  max_tokens: 800000\n  tool: "pen.dev"'));
    assert.equal(loadConfig(repo).design.max_tokens, 800_000);
    const id = brief(repo, env);
    await toDesign(repo, id);
    const calls: AgentRequest[] = [];
    const more = () => ({ report: report(), usage: { tokens: 500_000 } });
    let job = await drive(repo, id, conversations(calls, [more, more]));
    assert.deepEqual([job.stage, job.reason, job.resumeStage, calls.length], ['needs-human', 'token-limit', 'design', 2]);
    assert.match(job.question!, /T1 used 1\.0 million tokens.*Do you want to go on\?/);
    await retryJob(repo, id);
    const after: AgentRequest[] = [];
    job = await drive(repo, id, conversations(after, [
      (req) => {
        write(path.join(path.dirname(req.outputPath!), 'previews', '01.png'), PNG);
        write(req.outputPath!, NOTES);
        return { report: report({ steps: 3 }), usage: { tokens: 900_000 } };
      },
    ]));
    assert.equal(job.stage, 'design-review', 'a finished design is not stopped by the limit');
    assert.match(after[0].prompt, /Still to do: the phone board/);
  });
});

test('design: a finished design whose file is wrong is corrected even above the limit', async () => {
  await withRepo(async (repo, env) => {
    usePenpot(repo);
    setDesign(repo, (y) => y.replace('  tool:', '  max_tokens: 1000\n  tool:'));
    const id = brief(repo, env);
    await toDesign(repo, id);
    const calls: AgentRequest[] = [];
    const job = await drive(repo, id, conversations(calls, [
      (req) => {
        write(req.outputPath!, listing(`- 01-desktop.png = ${BOARD}`, `- 02-mobile.png = ${PHONE}`));
        return { report: report({ steps: 9, pictures: [{ shape: BOARD, data: PNG }] }), usage: { tokens: 5000 } };
      },
      () => ({ report: report({ steps: 2, pictures: [{ shape: PHONE, data: PNG }] }) }),
    ]));
    assert.equal(job.stage, 'design-review', job.error);
    assert.equal(calls[1].sessionId, 's-1');
    assert.match(calls[1].prompt, /02-mobile\.png[\s\S]*export_shape/);
    assert.ok(calls[1].prompt.length < 1500);
  });
});

test('design: a usage limit stops at once, says why, and nothing starts over', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toDesign(repo, id);
    const calls: AgentRequest[] = [];
    const stop = (steps: number) => () => {
      const err = new AgentLimitError('OpenCode stopped: Free usage limit reached. You can try again after 22:13.');
      err.report = report({ steps, texts: ['Working on the nav.'], tokens: 70, pictures: [{ shape: BOARD, data: PNG }] });
      throw err;
    };
    let job = await drive(repo, id, conversations(calls, [stop(12)]));
    assert.deepEqual([job.stage, job.reason, job.resumeStage, calls.length], ['needs-human', 'usage-limit', 'design', 1]);
    assert.match(job.error!, /try again after 22:13/);
    assert.equal(job.metrics.at(-1)!.tokens, 70, 'what it used is counted');
    await retryJob(repo, id);
    // Stopped again before it did anything: the earlier note stays.
    job = await drive(repo, id, conversations([], [stop(0)]));
    await retryJob(repo, id);
    const after: AgentRequest[] = [];
    await drive(repo, id, conversations(after, [(req) => write(req.outputPath!, NOTES)]));
    assert.match(after[0].prompt, new RegExp(`12 steps ended: [\\s\\S]*Working on the nav[\\s\\S]*${BOARD}`));
  });
});

test('design: when ds-factory itself was stopped, the designer goes on from the log', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toDesign(repo, id);
    const logs = path.join(jobDir(repo, id), 'logs');
    const events = lines(step(1, 1), toolEvent([{ tool: 'penpot.export_shape', shapeId: BOARD }], [PNG_URI]), step(1, 1), step(1, 1));
    write(path.join(logs, 'opencode-designer-T1-1.log'), `${events}\n{"type":"to`);
    write(path.join(logs, 'opencode-designer-T1-2.log'), `${events}\n--- stderr ---\n\n`);
    const calls: AgentRequest[] = [];
    await drive(repo, id, conversations(calls, [(req) => write(req.outputPath!, listing(`- 01-desktop.png = ${BOARD}`))]));
    assert.match(calls[0].prompt, /3 steps ended: ds-factory was stopped/);
    assert.equal(loadJob(repo, id).stage, 'design-review');
    assert.equal(recoverStopped(jobDir(repo, id), 'T1'), false, 'a log is read once');
  });
});

test('designer prompt: only its own task, the Penpot guide only for Penpot, and no drawn illustrations', async () => {
  const tasks: PlanTask[] = [TASK, { ...TASK, id: 'T2', title: 'Pricing' }];
  const plan = [
    '## Summary', '- SHARED', '', '## Where things are', '- src/theme.css', '', '## Tasks', 'FOR-ALL', '',
    '### T1 - Home', 'HOME-DETAIL', '```text', '## T2 inside a fence', '```', '### T2 - Pricing', 'PRICING-DETAIL', '#### States', 'PRICING-STATES', '## Risks', 'RISK',
    '```json', JSON.stringify({ tasks }), '```',
  ].join('\n');
  const first = planForTask(plan, 'T1', tasks);
  for (const part of ['SHARED', 'src/theme.css', 'FOR-ALL', 'HOME-DETAIL', 'inside a fence', 'RISK', '- T2 Pricing']) assert.ok(first.includes(part), part);
  assert.doesNotMatch(first, /PRICING-|"tasks"/);
  assert.match(planForTask(plan, 'T2', tasks), /PRICING-STATES/);
  assert.doesNotMatch(planForTask(plan, 'T2', tasks), /HOME-DETAIL|inside a fence/);

  const prompts = async (penpot: boolean): Promise<{ planner: string; designer: string }> => {
    const calls: AgentRequest[] = [];
    await withRepo(async (repo, env) => {
      if (penpot) usePenpot(repo);
      const id = brief(repo, env);
      const run = agent({}, calls);
      await drive(repo, id, run);
      await approveJob(repo, id);
      await drive(repo, id, run);
    });
    const of = (role: string): string => calls.find((c) => c.role === role)!.prompt;
    return { planner: of('planner'), designer: of('designer') };
  };
  const pencil = await prompts(false);
  const penpot = await prompts(true);
  for (const p of [pencil, penpot]) {
    assert.match(p.designer, /Do not draw an illustration/);
    assert.match(p.planner, /cannot draw illustrations/);
  }
  assert.match(penpot.designer, /do not call it[\s\S]*01-desktop\.png = <id of the board>/);
  assert.doesNotMatch(pencil.designer, /Penpot in short|<id of the board>/);
  assert.match(pencil.designer, /Export at least one real raster preview/);
});

test('config: the limit for a design task is checked and survives a new setup', async () => {
  await withRepo(async (repo) => {
    setDesign(repo, (y) => y.replace('  tool: "pen.dev"', '  max_tokens: lots\n  tool: "pen.dev"'));
    assert.throws(() => loadConfig(repo), /design\.max_tokens/);
  });
  const answers = defaultAnswers({ root: '.', setup: [], checks: [] });
  assert.match(renderConfig(answers), /^ {2}# max_tokens: 3000000 /m);
  assert.match(renderConfig({ ...answers, design: { ...answers.design, max_tokens: 5 } }), /^ {2}max_tokens: 5 /m);
});
