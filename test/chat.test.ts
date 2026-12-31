// Chat mode: chat windows, and a handoff that says where the job stands. The chat that leads a job is in lead.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agent, brief, drive, roles, withRepo, write } from './agent.js';
import { createTestEnv } from './helpers.js';
import { AgentTimeoutError } from '../src/adapters/index.js';
import { chatScript, firstMessage } from '../src/adapters/chatWindow.js';
import { runSessionAgent } from '../src/adapters/session.js';
import { approveJob } from '../src/commands/actions.js';
import { modelIdsConfigured } from '../src/commands/doctor.js';
import { loadConfig, resolveRole, validateConfig } from '../src/core/config.js';
import type { AgentRequest } from '../src/core/types.js';

const request = (over: Partial<AgentRequest> = {}): AgentRequest => ({
  role: 'planner', prompt: 'p', cwd: path.join('/repo', 'wt'), harness: 'opencode', mode: 'session', command: 'opencode', extraArgs: [],
  modelId: 'm', timeoutMs: 10_000, logDir: path.join('/repo', 'jobs', 'logs'), ...over,
});
const INSTRUCTION = path.join('/repo', 'jobs', 'logs', 'session-planner-1.md');

/** Switches the fixture project to chat mode without opening real windows. */
function chatMode(repo: string, session = '{ open: false }'): void {
  const file = path.join(repo, '.ds-factory', 'config.yaml');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('    mode: cli\n', `    mode: session\n    session: ${session}\n`));
}

test('chat window: the script starts one chat with a short first message', () => {
  assert.equal(firstMessage(path.join('/repo', 'wt'), INSTRUCTION), 'Read ../jobs/logs/session-planner-1.md and follow it exactly.');
  const win = chatScript(request(), INSTRUCTION, undefined, 'win32');
  assert.match(win, /^call opencode --prompt "Read \.\.\/jobs\/logs\/session-planner-1\.md and follow it exactly\."\r$/m);
  const claude = chatScript(request({ harness: 'claude-code', command: 'claude', extraArgs: ['--settings', '/a b/lock.json'] }), INSTRUCTION, undefined, 'darwin');
  assert.match(claude, /^claude '--settings' '\/a b\/lock\.json' 'Read .* exactly\.'$/m);
  assert.match(claude, /^export DS_FACTORY_AGENT=1$/m);
  assert.match(chatScript(request(), INSTRUCTION, 'my-tool --go', 'win32'), /^call my-tool --go\r$/m);
  assert.match(chatScript(request({ extraArgs: ['50%'] }), INSTRUCTION, undefined, 'win32'), /"50%%%%"/);
});

test('chat window with a command of your own: opened once per role, and the chat that waits is told not to do the work', async (t) => {
  const env = createTestEnv('ds-factory-chat-');
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  try {
    const out = path.join(env.root, 'plan.md');
    const opened: string[] = [];
    const run = (openChat: boolean): Promise<unknown> => {
      fs.rmSync(out, { force: true });
      setTimeout(() => write(out, '## Summary\n- plan\n'), 200);
      return runSessionAgent(request({ cwd: env.root, logDir: path.join(env.root, 'logs'), outputPath: out, openChat, handoff: () => '/repo/docs/handoff-current.md' }), async (_req, file) => {
        opened.push(fs.readFileSync(file, 'utf8'));
        return true;
      });
    };
    await run(true);
    assert.equal(opened.length, 1);
    assert.match(opened[0], /only for this role/);
    assert.match(opened[0], /do not run ds-factory/i);
    assert.match(opened[0], /handoff-current\.md/);
    assert.match(lines.join('\n'), /Do not do its work in this chat/);
    await run(false);
    assert.equal(opened.length, 1);
    assert.match(lines.at(-1) ?? '', /Open a new chat for this role and paste: Read /);
  } finally {
    env.cleanup();
  }
});

test('chat mode: the handoff names the role that starts, then the approval that waits', async () => {
  await withRepo(async (repo, env) => {
    chatMode(repo);
    const id = brief(repo, env);
    const handoff = (): string => fs.readFileSync(path.join(repo, 'docs', 'handoff-current.md'), 'utf8');
    let during = '';
    const job = await drive(repo, id, agent({
      planner: (req, normal) => {
        assert.equal(req.openChat, false);
        req.handoff!('planner: in a new chat, read X');
        during = handoff();
        normal();
      },
    }));
    assert.equal(job.stage, 'plan-review', job.error);
    assert.match(during, /planner: in a new chat, read X/);
    assert.match(during, /intake\.md/);
    assert.match(handoff(), /ds-factory approve/);
    assert.match(handoff(), /plan\.md/);
  });
});

test('chat mode: a role that takes too long is not started a second time', async () => {
  await withRepo(async (repo, env) => {
    chatMode(repo);
    const id = brief(repo, env);
    await drive(repo, id);
    await approveJob(repo, id);
    const calls: AgentRequest[] = [];
    const job = await drive(repo, id, agent({ designer: () => { throw new AgentTimeoutError('too long'); } }, calls));
    assert.deepEqual([job.stage, job.reason, job.resumeStage], ['needs-human', 'agent-error', 'design']);
    assert.deepEqual(roles(calls), ['designer']);
  });
});

test('chat mode: the model of the chat counts, for OpenCode and Claude Code, and the config needs no models', () => {
  for (const [name, command] of [['opencode', 'opencode'], ['claude-code', 'claude']]) {
    const config = (harness: object, roles: object = {}) =>
      validateConfig({ project: { root: '.', setup: [], checks: [] }, design: { tool: 'Penpot', notes: 'n' }, default_harness: name, harnesses: { [name]: { command, ...harness } }, roles });
    const chat = config({}, { designer: {}, planner: { model: 'gone' } });
    assert.equal(resolveRole(chat, 'designer').mode, 'session');
    assert.equal(resolveRole(chat, 'planner').modelId, '');
    assert.deepEqual(modelIdsConfigured(config({ models: { smart: 'provider/smart-model' } })), { ok: true, problems: [] });
    assert.throws(() => config({ mode: 'cli' }), /models/);
    assert.throws(() => resolveRole(config({ session: { command: 'my-tool {model}' } }), 'planner'), /not found/);
    for (const platform of ['win32', 'darwin'] as const) {
      const script = chatScript(request({ harness: name, command, modelId: 'config/model' }), INSTRUCTION, undefined, platform);
      assert.doesNotMatch(script, /--model|config\/model/);
    }
  }
});

test('config: chat windows open unless they are turned off', async () => {
  await withRepo(async (repo) => {
    chatMode(repo, '{}');
    assert.equal(resolveRole(loadConfig(repo), 'planner').openChat, true);
  });
  await withRepo(async (repo) => {
    chatMode(repo);
    assert.equal(resolveRole(loadConfig(repo), 'planner').openChat, false);
  });
  await withRepo(async (repo) => {
    chatMode(repo, '{ open: 3 }');
    assert.throws(() => loadConfig(repo), /session\.open must be true or false/);
  });
});
