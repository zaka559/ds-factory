// Chat mode: one chat leads the job with "ds-factory next", and helpers of that chat do the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agent, brief, NOTES, PNG, withRepo, write } from './agent.js';
import { commitAll, createTestEnv } from './helpers.js';
import { claudeChatSize, claudePictures } from '../src/adapters/claudeChat.js';
import { currentChat } from '../src/adapters/leadChat.js';
import { opencodeChatSize, picturesFromChat } from '../src/adapters/opencode.js';
import { runSessionAgent } from '../src/adapters/session.js';
import { approveJob } from '../src/commands/actions.js';
import { isFull, nextStep } from '../src/commands/next.js';
import type { StartRun } from '../src/core/background.js';
import { loadConfig, resolveRole } from '../src/core/config.js';
import { runFactory } from '../src/core/engine.js';
import { jobDir, loadJob } from '../src/core/jobs.js';
import { openRoles, waitsForChat, writeLeadChat, writeOpenRole } from '../src/core/openRoles.js';
import type { AgentRequest, Role } from '../src/core/types.js';

const CHAT = { harness: 'opencode' as const, id: 'chat-1' };
const small = async () => ({ start: 10_000, now: 12_000 });

function chatMode(repo: string, session = '{ open: false }'): void {
  const file = path.join(repo, '.ds-factory', 'config.yaml');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('    mode: cli\n', `    mode: session\n    session: ${session}\n`));
  commitAll(repo, 'chore: chat mode'); // a merge needs a clean project
}

/** The run in this process instead of in one of its own. */
const inProcess: StartRun = (root, id, _log, done) => {
  runFactory(root, { jobQuery: id }).then(() => done(), (err: Error) => done(err.message));
};

const instructionsIn = (lines: string[]): string[] => lines.flatMap((l) => /^ +Read (.+) and follow it exactly\.$/.exec(l)?.[1] ?? []);

/** What a helper does: it knows only the file that it was told to read. */
async function help(instruction: string, work = agent()): Promise<Role> {
  const text = fs.readFileSync(instruction, 'utf8');
  const find = (label: string): string => new RegExp(`${label}: (.+)`).exec(text)![1].trim();
  const role = find('Role') as Role;
  await work({ role, prompt: fs.readFileSync(find('Read the role prompt'), 'utf8'), cwd: find('Working directory of this role'), outputPath: find('Write the required artifact to') } as AgentRequest);
  return role;
}

test('lead chat: one chat brings a job from the brief to the end, and stops only for the person', async (t) => {
  t.mock.method(console, 'log', () => undefined);
  await withRepo(async (repo, env) => {
    chatMode(repo);
    const id = brief(repo, env);
    const did: string[] = [];
    const stops: string[] = [];
    for (let i = 0; i < 40 && loadJob(repo, id).stage !== 'done'; i++) {
      const lines = await nextStep(repo, id, { startRun: inProcess, chat: CHAT, size: small });
      const work = instructionsIn(lines);
      if (work.length > 0) did.push((await Promise.all(work.map((w) => help(w)))).join('+'));
      else if (/waits for the person/.test(lines[0])) {
        stops.push(loadJob(repo, id).stage);
        assert.match(lines.join('\n'), /Never decide for the person/);
        assert.match(lines.join('\n'), /Next: npx ds-factory approve /);
        await approveJob(repo, id);
      }
    }
    const job = loadJob(repo, id);
    assert.equal(job.stage, 'done', job.error);
    assert.deepEqual(stops, ['plan-review', 'design-review']);
    assert.deepEqual(did.slice(0, 3), ['intake', 'planner', 'designer']);
    assert.ok(did.includes('reviewer-code+reviewer-design'), `the reviewers work at the same time, each as its own helper: ${did.join(', ')}`);
    assert.deepEqual(openRoles(path.join(jobDir(repo, id), 'logs')), []);
    assert.match((await nextStep(repo, id, { chat: CHAT, size: small })).join('\n'), /is finished/);
  });
});

test('lead chat: a helper that saved nothing is replaced, and after three the person hears about it', async (t) => {
  t.mock.method(console, 'log', () => undefined);
  await withRepo(async (repo, env) => {
    chatMode(repo);
    const id = brief(repo, env);
    const next = () => nextStep(repo, id, { startRun: inProcess, chat: CHAT, size: small });
    const [first] = instructionsIn(await next());
    const second = await next();
    assert.match(second[0], /ended without saving/);
    assert.deepEqual(instructionsIn(second), [first], 'the same work');
    await next();
    const stuck = await next();
    assert.match(stuck[0], /3 helpers ended/);
    assert.deepEqual(instructionsIn(stuck), []);
    await help(instructionsIn(await next())[0]);
    const planner = instructionsIn(await next())[0];
    assert.equal(await help(planner), 'planner');
    assert.match((await next())[0], /waits for the person \(plan-review\)/);
  });
});

test('lead chat: at the limit it gets no more work, but one line for a new chat', async (t) => {
  t.mock.method(console, 'log', () => undefined);
  await withRepo(async (repo, env) => {
    chatMode(repo, '{ open: false, limit: 50000 }');
    const id = brief(repo, env);
    const starts: string[] = [];
    const startRun: StartRun = (...args) => { starts.push(args[1]); inProcess(...args); };
    const full = await nextStep(repo, id, { startRun, chat: CHAT, size: async () => ({ start: 20_000, now: 60_000 }) });
    assert.match(full.join('\n'), /60,000 tokens, and the limit is 50,000/);
    assert.match(full.join('\n'), new RegExp(`Run "npx ds-factory next ${id}" and do what it prints\\.`));
    assert.match(fs.readFileSync(path.join(repo, 'docs', 'handoff-current.md'), 'utf8'), new RegExp(`npx ds-factory next ${id}`));
    assert.deepEqual([starts, instructionsIn(full)], [[], []]);
    // The new chat goes on, and a chat that cannot be measured has no limit.
    await help(instructionsIn(await nextStep(repo, id, { startRun, chat: { ...CHAT, id: 'chat-2' }, size: async () => undefined }))[0]);
    await help(instructionsIn(await nextStep(repo, id, { startRun, chat: CHAT, size: small }))[0]);
    assert.match((await nextStep(repo, id, { startRun, chat: CHAT, size: small }))[0], /plan-review/);
  });
  assert.equal(isFull({ start: 90_000, now: 101_000 }, 100_000), false, 'a new chat would not be smaller');
  assert.equal(isFull({ start: 80_000, now: 111_000 }, 100_000), true);
  assert.equal(isFull(undefined, 100_000), false);
});

test('lead chat: agents that ds-factory started cannot decide, and cli mode has no lead chat', async (t) => {
  t.mock.method(console, 'log', () => undefined);
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await assert.rejects(nextStep(repo, id, { chat: CHAT, size: small }), /mode: cli/);
  });
  await withRepo(async (repo, env) => {
    chatMode(repo);
    const id = brief(repo, env);
    const next = () => nextStep(repo, id, { startRun: inProcess, chat: CHAT, size: small, agent: true });
    await help(instructionsIn(await next())[0]);
    await help(instructionsIn(await next())[0]);
    const lines = (await next()).join('\n');
    assert.match(lines, /You cannot run these commands/);
    assert.doesNotMatch(lines, /run exactly the command/);
  });
});

test('lead chat: a role of another harness is for a chat of that harness', async (t) => {
  t.mock.method(console, 'log', () => undefined);
  await withRepo(async (repo, env) => {
    chatMode(repo);
    const id = brief(repo, env);
    const lines = await nextStep(repo, id, { startRun: inProcess, chat: { harness: 'claude', id: 'c' }, size: small });
    assert.match(lines.join('\n'), /open a new chat in opencode/);
    await help(instructionsIn(lines)[0]);
    await help(instructionsIn(await nextStep(repo, id, { startRun: inProcess, chat: CHAT, size: small }))[0]);
    assert.match((await nextStep(repo, id, { startRun: inProcess, chat: CHAT, size: small }))[0], /plan-review/);
  });
});

test('lead chat: a run that the person starts opens one chat, and a known chat only has to go on', async (t) => {
  const env = createTestEnv('ds-factory-lead-');
  const said: string[] = [];
  t.mock.method(console, 'log', (line: string) => said.push(line));
  try {
    const windows: AgentRequest[] = [];
    const run = async (logDir: string, role: Role): Promise<void> => {
      const out = path.join(env.root, `${role}.md`);
      fs.rmSync(out, { force: true });
      setTimeout(() => write(out, '## Summary\n- done\n'), 300);
      const req: AgentRequest = { role, prompt: 'p', cwd: path.join(env.root, 'wt'), harness: 'claude-code', mode: 'session', command: 'claude', extraArgs: ['--settings', 'lock'], modelId: '', timeoutMs: 20_000, logDir, outputPath: out, openChat: true, lead: { jobId: '0001-x', cwd: env.root, extraArgs: [] } };
      await runSessionAgent(req, async (r) => { windows.push(r); return true; });
    };
    const first = path.join(env.root, 'a', 'logs');
    await Promise.all([run(first, 'reviewer-code'), run(first, 'reviewer-design')]);
    assert.equal(windows.length, 1, 'both reviewers share the chat');
    assert.deepEqual([windows[0].cwd, windows[0].extraArgs, windows[0].firstMessage], [env.root, [], 'Run "npx ds-factory next 0001-x" and do what it prints.']);
    const second = path.join(env.root, 'b', 'logs');
    writeLeadChat(second, { id: 'c', at: Date.now(), full: false });
    await run(second, 'planner');
    assert.equal(windows.length, 1);
    assert.match(said.join('\n'), /Write "go on" in the chat/);
  } finally {
    env.cleanup();
  }
});

test('lead chat: the dashboard knows when no chat has picked up the work', () => {
  const env = createTestEnv('ds-factory-lead-');
  try {
    const role = { role: 'planner', harness: 'opencode', instruction: 'i.md', outputBefore: 0, startedAt: Date.now() - 60_000, handedOut: 0 };
    assert.equal(waitsForChat(env.root, '0001-x'), undefined);
    writeOpenRole(env.root, role);
    assert.deepEqual(waitsForChat(env.root, '0001-x'), { message: 'Run "npx ds-factory next 0001-x" and do what it prints.', goOn: false });
    writeLeadChat(env.root, { at: Date.now(), full: false });
    assert.equal(waitsForChat(env.root, '0001-x')?.goOn, true);
    writeLeadChat(env.root, { at: Date.now(), full: true });
    assert.equal(waitsForChat(env.root, '0001-x')?.goOn, false);
    writeOpenRole(env.root, { ...role, handedOut: 1 });
    assert.equal(waitsForChat(env.root, '0001-x'), undefined);
  } finally {
    env.cleanup();
  }
});

/** One line of a Claude Code chat for each step. */
const step = (tokens: number, over: object = {}): object => ({ type: 'assistant', message: { usage: { input_tokens: 2, cache_read_input_tokens: tokens - 2 }, content: [] }, ...over });
const jsonl = (lines: object[]): string => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';

function claudeHome(t: { after: (fn: () => void) => void }, root: string): string {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  t.after(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  });
  return path.join(root, 'projects', 'E--my-project');
}

test('Claude Code: the size of a chat leaves out its helpers', (t) => {
  const env = createTestEnv('ds-factory-lead-');
  try {
    const dir = claudeHome(t, env.root);
    write(path.join(dir, 'c1.jsonl'), jsonl([{ type: 'user' }, step(80_000), step(95_000), step(500_000, { isSidechain: true })]) + '{"broken');
    assert.deepEqual(claudeChatSize('c1'), { start: 80_000, now: 95_000 });
    assert.equal(claudeChatSize('other'), undefined);
    assert.deepEqual(currentChat({ CLAUDE_CODE_SESSION_ID: 'c1' }), { harness: 'claude', id: 'c1' });
    assert.deepEqual(currentChat({ OPENCODE_SESSION_ID: 'o1' }), { harness: 'opencode', id: 'o1' });
    assert.equal(currentChat({}), undefined);
  } finally {
    env.cleanup();
  }
});

test('Claude Code: a design gets the pictures that its helper exported', async (t) => {
  t.mock.method(console, 'log', () => undefined);
  const env = createTestEnv('ds-factory-lead-');
  try {
    const dir = claudeHome(t, env.root);
    const exported = (shapeId: string, id: string, at: number): object[] => [
      { timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_use', id, name: 'mcp__penpot__export_shape', input: { shapeId } }] } },
      { timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'image', source: { type: 'base64', data: PNG.toString('base64') } }] }] } },
    ];
    const now = Date.now();
    const told = { type: 'user', message: { content: 'Read E:\\x\\logs\\session-designer-1.md and follow it exactly.' } };
    write(path.join(dir, 'c1', 'subagents', 'agent-1.jsonl'), jsonl([told, ...exported('old-board', 'a', now - 60_000), ...exported('board-2', 'b', now + 20), ...exported('board-1', 'c', now + 10)]));
    write(path.join(dir, 'c2.jsonl'), jsonl(exported('from-another-chat', 'd', now + 5)));
    const pictures = claudePictures(path.join('/any', 'session-designer-1.md'), now - 1000);
    assert.deepEqual(pictures.map((p) => p.shape), ['board-1', 'board-2']);
    assert.deepEqual(pictures[0].data, PNG);

    // The same through a whole role.
    const out = path.join(env.root, 'design', 'T1', 'notes.md');
    setTimeout(() => {
      const instruction = fs.readdirSync(env.root).find((f) => f.startsWith('session-designer-'))!;
      write(path.join(dir, 'c3', 'subagents', 'agent-2.jsonl'), jsonl([{ message: { content: instruction } }, ...exported('board-3', 'e', Date.now())]));
      write(out, NOTES);
    }, 500);
    const res = await runSessionAgent({ role: 'designer', prompt: 'p', cwd: env.root, harness: 'claude-code', mode: 'session', command: 'claude', extraArgs: [], modelId: '', timeoutMs: 20_000, logDir: env.root, outputPath: out, lead: { jobId: '0001-x', cwd: env.root, extraArgs: [], progress: path.join(env.root, 'progress-T1.md') } });
    assert.deepEqual(res.report?.pictures.map((p) => p.shape), ['board-3']);
    const instruction = fs.readFileSync(path.join(env.root, fs.readdirSync(env.root).find((f) => f.startsWith('session-designer-'))!), 'utf8');
    assert.match(instruction, /progress-T1\.md/);
    assert.match(instruction, /Not finished/);
  } finally {
    env.cleanup();
  }
});

test('OpenCode: size of the chat, and pictures from its helpers', async () => {
  const env = createTestEnv('ds-factory-lead-');
  try {
    const now = Date.now();
    const message = (input: number, read: number) => ({ type: 'assistant', tokens: { input, cache: { read, write: 0 } } });
    const chat = { messages: [{ content: [{ type: 'tool', state: { input: { shapeId: 'board-1' }, content: [{ type: 'file', uri: `data:image/png;base64,${PNG.toString('base64')}` }] } }] }] };
    const script = path.join(env.root, 'opencode.mjs');
    write(script, `const args = process.argv.slice(2).join(' ');
const say = (x) => console.log(JSON.stringify(x));
if (args.includes('session.message.list')) say({ data: args.includes('order=asc') ? [${JSON.stringify(message(9000, 1000))}] : [{ type: 'assistant' }, ${JSON.stringify(message(500, 84500))}] });
else if (args.includes('parentID=lead')) say({ data: [{ id: 'old', time: { updated: ${now - 60_000} } }, { id: 'helper', time: { updated: ${now + 5} } }] });
else if (args === 'session export helper') say(${JSON.stringify(chat)});
else process.exit(1);
`);
    const command = `node "${script}"`;
    assert.deepEqual(await opencodeChatSize(command, 'lead', env.root), { start: 10_000, now: 85_000 });
    const req: AgentRequest = { role: 'designer', prompt: 'p', cwd: env.root, harness: 'opencode', command, extraArgs: [], modelId: 'm', timeoutMs: 20_000, logDir: env.root };
    assert.deepEqual((await picturesFromChat(req, now, 'lead'))?.pictures.map((p) => p.shape), ['board-1']);
    assert.equal(await picturesFromChat(req, now, 'nobody'), undefined);
  } finally {
    env.cleanup();
  }
});

test('config: the limit of a chat', async () => {
  await withRepo(async (repo) => {
    chatMode(repo);
    assert.equal(resolveRole(loadConfig(repo), 'planner').chatLimit, 100_000);
  });
  await withRepo(async (repo) => {
    chatMode(repo, '{ limit: 150000 }');
    assert.equal(resolveRole(loadConfig(repo), 'planner').chatLimit, 150_000);
  });
  await withRepo(async (repo) => {
    chatMode(repo, '{ limit: 5 }');
    assert.throws(() => loadConfig(repo), /session\.limit/);
  });
});
