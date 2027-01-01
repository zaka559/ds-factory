import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOpencodeOutput, runOpencode } from '../src/adapters/opencode.js';
import { parseClaudeOutput, runClaude } from '../src/adapters/claude.js';
import { runAgent, AgentProcessError, AgentTimeoutError } from '../src/adapters/index.js';
import { runShellLine, spawnCommand } from '../src/adapters/process.js';
import { createTestEnv, FIXTURES_DIR } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('adapter parsers: OpenCode JSON events and Claude JSON result', () => {
  const oc = parseOpencodeOutput(
    [
      '{"type":"step_start","sessionID":"ses_abc"}',
      '{"type":"text","part":{"type":"text","text":"working"}}',
      '{"type":"text","text":"final answer","sessionID":"ses_abc","total_tokens":42,"cost":0.015}',
    ].join('\n'),
  );
  assert.equal(oc.text, 'final answer');
  assert.equal(oc.sessionId, 'ses_abc');
  assert.equal(oc.usage?.tokens, 42);
  assert.equal(oc.usage?.costUsd, 0.015);

  const single = parseOpencodeOutput('{"content":"content text","sessionId":"s2"}');
  assert.equal(single.text, 'content text');
  assert.equal(single.sessionId, 's2');
  assert.throws(() => parseOpencodeOutput('{"type":"error","error":"boom"}'), AgentProcessError);

  const cl = parseClaudeOutput('{"type":"result","result":"done","session_id":"claude-1","total_cost_usd":0.02,"usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":900,"cache_creation_input_tokens":70}}');
  assert.equal(cl.text, 'done');
  assert.equal(cl.sessionId, 'claude-1');
  assert.equal(cl.usage?.tokens, 1000, 'with the part from the cache, as for OpenCode');
  assert.equal(cl.usage?.costUsd, 0.02);
  assert.throws(() => parseClaudeOutput('{"is_error":true,"result":"bad"}'), AgentProcessError);
  assert.equal(parseClaudeOutput('plain text').text, 'plain text');
});

test('programs: PWD names the folder they run in, not the folder of the calling shell', async () => {
  const before = process.env.PWD;
  process.env.PWD = path.dirname(here);
  try {
    const print = 'process.stdout.write(process.env.PWD)';
    assert.equal((await spawnCommand(process.execPath, ['-e', print], { cwd: here })).stdout, here);
    // POSIX shells set PWD themselves, Windows does not.
    assert.equal((await spawnCommand('node', ['-e', print], { cwd: here, shell: true })).stdout, here);
    assert.equal((await runShellLine(`node -e "${print}"`, here)).stdout, here);
  } finally {
    if (before === undefined) delete process.env.PWD;
    else process.env.PWD = before;
  }
});

function promptFor(role: string, jobDir: string, output: string): string {
  return [`DS_FACTORY_ROLE=${role}`, `DS_FACTORY_JOB_DIR=${jobDir}`, `DS_FACTORY_OUTPUT=${output}`, 'DS_FACTORY_ROUND=1', '', '# prompt'].join('\n');
}

test('OpenCode adapter: argv, prompt file, session resume, JSON output and logs', async () => {
  const env = createTestEnv('ds-factory-adapter-');
  try {
    const cwd = path.join(env.root, 'cwd with space');
    const jobDir = path.join(env.root, 'job dir');
    const logDir = path.join(env.root, 'log dir with spaces');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(jobDir, { recursive: true });
    const outFile = path.join(jobDir, 'decision.md');

    const result = await env.run(() =>
      runAgent({
        role: 'approver',
        prompt: promptFor('approver', jobDir, outFile),
        cwd,
        harness: 'opencode',
        command: `node "${path.join(FIXTURES_DIR, 'fake-harness.mjs')}"`,
        extraArgs: [],
        modelId: 'fake-smart',
        timeoutMs: 20_000,
        logDir,
      }),
    );
    assert.equal(result.sessionId, 'fake-session-approver-opencode');
    assert.equal(result.usage?.tokens, 123);
    assert.equal(result.text.includes('fake approver done'), true);
    assert.ok(fs.existsSync(outFile));
    assert.ok(fs.readdirSync(logDir).some((f) => /^prompt-approver-.*\.md$/.test(f)));
    assert.ok(fs.readdirSync(logDir).some((f) => /^opencode-approver-.*\.log$/.test(f)));

    const inv = env.invocations();
    assert.equal(inv.length, 1);
    assert.equal(inv[0].kind, 'opencode');
    assert.equal(inv[0].cwd, cwd);
    const argv = inv[0].argv as string[];
    assert.equal(argv[0], 'run');
    assert.ok(argv.includes('--format') && argv.includes('json'));
    assert.ok(argv.includes('--auto'));
    assert.equal(argv[argv.indexOf('--model') + 1], 'fake-smart');
    assert.equal(argv[argv.indexOf('--file') + 1].startsWith(path.join(logDir, 'prompt-approver-')), true);
    assert.equal(argv.includes('--session'), false);

    // Session resume.
    await env.run(() =>
      runOpencode({
        role: 'approver',
        prompt: promptFor('approver', jobDir, outFile),
        cwd,
        harness: 'opencode',
        command: `node "${path.join(FIXTURES_DIR, 'fake-harness.mjs')}"`,
        extraArgs: ['--extra', 'x'],
        modelId: 'fake-fast',
        sessionId: 'ses-resume-me',
        timeoutMs: 20_000,
        logDir,
      }),
    );
    const inv2 = env.invocations();
    const argv2 = inv2[1].argv as string[];
    assert.equal(inv2[1].session, 'ses-resume-me');
    assert.equal(argv2[argv2.indexOf('--session') + 1], 'ses-resume-me');
    assert.ok(argv2.includes('--extra'));
    assert.equal(argv2[argv2.indexOf('--model') + 1], 'fake-fast');
  } finally {
    env.cleanup();
  }
});

test('Claude adapter: stdin prompt, print-mode flags, resume, JSON output', async () => {
  const env = createTestEnv('ds-factory-adapter-');
  try {
    const cwd = path.join(env.root, 'repo');
    const jobDir = path.join(env.root, 'job');
    const logDir = path.join(env.root, 'logs');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(jobDir, { recursive: true });
    const outFile = path.join(jobDir, 'decision.md');

    const result = await env.run(() =>
      runAgent({
        role: 'approver',
        prompt: promptFor('approver', jobDir, outFile),
        cwd,
        harness: 'claude-code',
        command: `node "${path.join(FIXTURES_DIR, 'fake-harness.mjs')}"`,
        extraArgs: [],
        modelId: 'opus',
        sessionId: 'claude-session-1',
        timeoutMs: 20_000,
        logDir,
      }),
    );
    assert.equal(result.sessionId, 'fake-session-approver-claude');
    assert.equal(result.usage?.tokens, 30);
    assert.equal(result.usage?.costUsd, 0.02);
    assert.ok(fs.existsSync(outFile));
    assert.ok(fs.readdirSync(logDir).some((f) => /^claude-approver-.*\.log$/.test(f)));

    const inv = env.invocations();
    assert.equal(inv[0].kind, 'claude');
    assert.equal(inv[0].session, 'claude-session-1');
    const argv = inv[0].argv as string[];
    assert.equal(argv[0], '-p');
    assert.equal(argv[argv.indexOf('--output-format') + 1], 'json');
    assert.equal(argv[argv.indexOf('--model') + 1], 'opus');
    assert.equal(argv[argv.indexOf('--resume') + 1], 'claude-session-1');
    assert.equal(argv.includes('--file'), false);

    // Without session: no --resume.
    await env.run(() =>
      runClaude({
        role: 'approver',
        prompt: promptFor('approver', jobDir, outFile),
        cwd,
        harness: 'claude-code',
        command: `node "${path.join(FIXTURES_DIR, 'fake-harness.mjs')}"`,
        extraArgs: [],
        modelId: 'haiku',
        timeoutMs: 20_000,
        logDir,
      }),
    );
    assert.equal((env.invocations()[1].argv as string[]).includes('--resume'), false);

    await assert.rejects(
      () =>
        env.run(() =>
          runAgent({
            role: 'approver',
            prompt: 'x',
            cwd,
            harness: 'weird-harness',
            command: 'x',
            extraArgs: [],
            modelId: 'm',
            timeoutMs: 1000,
            logDir,
          }),
        ),
      /Unsupported harness/,
    );
  } finally {
    env.cleanup();
  }
});

test('adapters: nonzero exit becomes AgentProcessError', async () => {
  const env = createTestEnv('ds-factory-adapter-');
  try {
    const cwd = path.join(env.root, 'repo');
    const jobDir = path.join(env.root, 'job');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(jobDir, { recursive: true });
    env.writeControl({ fail: { approver: 'always' } });
    await assert.rejects(
      () =>
        env.run(() =>
          runOpencode({
            role: 'approver',
            prompt: promptFor('approver', jobDir, path.join(jobDir, 'decision.md')),
            cwd,
            harness: 'opencode',
            command: `node "${path.join(FIXTURES_DIR, 'fake-harness.mjs')}"`,
            extraArgs: [],
            modelId: 'fake-smart',
            timeoutMs: 20_000,
            logDir: path.join(env.root, 'logs'),
          }),
        ),
      (err: unknown) => {
        assert.ok(err instanceof AgentProcessError);
        assert.equal(err.exitCode, 1);
        assert.match(err.stderr, /fake harness failure for approver/);
        return true;
      },
    );
  } finally {
    env.cleanup();
  }
});

test('adapters: timeout kills the process tree and throws AgentTimeoutError', async () => {
  const env = createTestEnv('ds-factory-adapter-');
  try {
    const cwd = path.join(env.root, 'repo');
    fs.mkdirSync(cwd, { recursive: true });
    const sleepScript = path.join(here, 'fixtures', 'sleep-agent.mjs');
    assert.ok(fs.existsSync(sleepScript));
    const started = Date.now();
    await assert.rejects(
      () =>
        env.run(() =>
          runOpencode({
            role: 'approver',
            prompt: 'DS_FACTORY_ROLE=approver\n',
            cwd,
            harness: 'opencode',
            command: `node "${sleepScript}"`,
            extraArgs: [],
            modelId: 'fake-smart',
            timeoutMs: 600,
            logDir: path.join(env.root, 'logs'),
          }),
        ),
      (err: unknown) => {
        assert.ok(err instanceof AgentTimeoutError);
        return true;
      },
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 15_000, `timeout took too long: ${elapsed}ms`);
  } finally {
    env.cleanup();
  }
});
