import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { initProject } from '../src/commands/init.js';
import { loadConfig, validateConfig } from '../src/core/config.js';
import { defaultAnswers, designFor, renderConfig, renderRules } from '../src/setup/render.js';
import type { SetupAnswers } from '../src/setup/types.js';
import { detectHarness, detectProject, detectSetup, parseClaudeMcp, parseOpencodeMcp, type DetectDeps } from '../src/setup/detect.js';
import { createTestEnv } from './helpers.js';
import { isModelId, joinCatalogue, presetModels, visionCandidates, type Catalogue } from '../src/setup/models.js';

// ---------------------------------------------------------------------------
// Models and presets
// ---------------------------------------------------------------------------

function entry(vision: boolean, output: number | undefined, released: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tool_call: true,
    release_date: released,
    modalities: { input: vision ? ['text', 'image'] : ['text'], output: ['text'] },
    limit: { context: 200_000 },
    ...(output === undefined ? {} : { cost: { input: output / 5, output } }),
    ...extra,
  };
}

const CATALOGUE: Catalogue = {
  p: {
    models: {
      'free-old': entry(true, 0, '2026-01-01'),
      'free-new': entry(false, 0, '2026-06-01'),
      'low-b': entry(true, 5, '2026-05-01'),
      'low-a': entry(true, 5, '2026-05-01'),
      prem: entry(true, 5.01, '2026-05-01'),
      small: entry(true, 0, '2026-12-01', { limit: { context: 127_999 } }),
      notools: entry(true, 0, '2026-12-01', { tool_call: false }),
      gone: entry(true, 0, '2026-12-01', { status: 'deprecated' }),
      'org/nested': entry(true, undefined, '2026-12-01'),
    },
  },
};
const MODELS = joinCatalogue(Object.keys(CATALOGUE.p.models ?? {}).map((id) => `p/${id}`), CATALOGUE);

test('presets: newest eligible model in the price range, ties broken by id', () => {
  assert.deepEqual(presetModels(MODELS, 'p', 'free'), { fast: 'p/free-new', smart: 'p/free-new', vision: 'p/free-old' });
  assert.deepEqual(presetModels(MODELS, 'p', 'low'), { fast: 'p/low-a', smart: 'p/low-a', vision: 'p/low-a' });
  assert.equal(presetModels(MODELS, 'p', 'premium')?.smart, 'p/prem');
  assert.equal(presetModels(MODELS, 'other', 'free'), undefined);
});

test('presets: a price range without a vision model leaves vision out', () => {
  const textOnly = joinCatalogue(['p/free-new'], CATALOGUE);
  assert.deepEqual(presetModels(textOnly, 'p', 'free'), { fast: 'p/free-new', smart: 'p/free-new' });
});

test('catalogue join: nested ids and variants are found, missing ids stay unknown', () => {
  assert.equal(joinCatalogue(['p/org/nested'], CATALOGUE)[0].known, true);
  assert.equal(joinCatalogue(['p/low-a#high'], CATALOGUE)[0].known, true);
  assert.deepEqual(joinCatalogue(['p/missing'], CATALOGUE)[0], { id: 'p/missing', provider: 'p', known: false, eligible: false });
});

test('catalogue join: malformed entries count as not found', () => {
  const broken = { p: { models: { a: null, b: 'text', c: { modalities: 7, cost: 'free', limit: null } } }, q: null } as unknown as Catalogue;
  const [a, b, c, q] = joinCatalogue(['p/a', 'p/b', 'p/c', 'q/x'], broken);
  assert.deepEqual([a.known, b.known, q.known], [false, false, false]);
  assert.equal(c.vision, undefined);
  assert.equal(c.eligible, false);
});

test('vision candidates: known text-only models are left out, unknown ones stay', () => {
  const seen = visionCandidates(joinCatalogue(['p/free-new', 'p/free-old', 'p/missing'], CATALOGUE)).map((m) => m.id);
  assert.deepEqual(seen, ['p/free-old', 'p/missing']);
});

test('model ids: shell characters and leading dashes are refused', () => {
  for (const ok of ['haiku', 'p/a-1.5:free', 'p/org/m@1#high']) assert.equal(isModelId(ok), true, ok);
  for (const bad of ['', '-x', 'a b', 'a&b', 'a"b', 'a%b', 'a;b', 'a\n']) assert.equal(isModelId(bad), false, bad);
});

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/** Fake machine: `replies` maps "command args" to stdout; anything else fails. */
function fakeDeps(replies: Record<string, string>, opts: Partial<DetectDeps> = {}): { deps: DetectDeps; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      run: async (command, args) => {
        const line = [command, ...args].join(' ');
        calls.push(line);
        return replies[line];
      },
      exists: () => true,
      readText: () => undefined,
      ...opts,
    },
  };
}

const OPENCODE_REPLIES = {
  'opencode --version': 'opencode v2.2.6\n',
  'opencode models': 'p/low-a\np/free-new\n',
  'opencode mcp list': '✓ pencil  connected\r\n',
  'opencode debug paths': 'home       C:\\Users\\A B\ncache      C:\\Users\\A B\\.cache\\opencode\n',
};

test('detect: MCP lists of both harnesses are parsed', () => {
  assert.deepEqual(parseOpencodeMcp('✓ pencil  connected\r\n✗ figma  failed\r\n'), [
    { name: 'pencil', connected: true },
    { name: 'figma', connected: false },
  ]);
  assert.deepEqual(parseOpencodeMcp('\u001b[32m✓\u001b[0m pencil  \u001b[2mconnected\u001b[0m\n○ penpot  disconnected\n'), [
    { name: 'pencil', connected: true },
    { name: 'penpot', connected: false },
  ]);
  assert.deepEqual(parseOpencodeMcp(''), []);
  assert.deepEqual(
    parseClaudeMcp(
      'Checking MCP server health...\n\nplugin:x:figma: https://a.b/mcp (HTTP) - ✔ Connected\npenpot: npx penpot - ✘ Failed to connect\nn: https://n - ! Needs authentication\n',
    ),
    [
      { name: 'plugin:x:figma', connected: true },
      { name: 'penpot', connected: false },
      { name: 'n', connected: false },
    ],
  );
});

test('detect: a missing harness runs nothing', async () => {
  const { deps, calls } = fakeDeps({}, { exists: () => false });
  const found = await detectHarness('opencode', 'opencode', '.', deps);
  assert.equal(found.installed, false);
  assert.deepEqual(calls, []);
});

test('detect: failing commands become unknown', async () => {
  const { deps } = fakeDeps({});
  const found = await detectHarness('opencode', 'opencode', '.', deps);
  assert.deepEqual(found, { name: 'opencode', command: 'opencode', installed: true, models: [] });
});

test('detect: the local catalogue is enough when it has every model', async () => {
  let fetched = 0;
  let file = '';
  const { deps } = fakeDeps(OPENCODE_REPLIES, {
    readText: (f) => {
      file = f;
      return JSON.stringify(CATALOGUE);
    },
    fetchCatalogue: async () => {
      fetched++;
      return CATALOGUE;
    },
  });
  const found = await detectHarness('opencode', 'opencode', '.', deps);
  assert.equal(found.version, '2.2.6');
  assert.deepEqual(found.models.map((m) => [m.id, m.vision]), [['p/low-a', true], ['p/free-new', false]]);
  assert.deepEqual(found.mcp, [{ name: 'pencil', connected: true }]);
  assert.equal(file, path.join('C:\\Users\\A B\\.cache\\opencode', 'models.json'));
  assert.equal(fetched, 0);
});

test('detect: models missing from the local catalogue use the live one', async () => {
  let fetched = 0;
  const live = fakeDeps(OPENCODE_REPLIES, {
    readText: () => '{',
    fetchCatalogue: async () => {
      fetched++;
      return CATALOGUE;
    },
  });
  const found = await detectHarness('opencode', 'opencode', '.', live.deps);
  assert.equal(fetched, 1);
  assert.equal(found.models[0].outputPrice, 5);

  const offline = fakeDeps(OPENCODE_REPLIES, { fetchCatalogue: async () => undefined });
  const unknown = await detectHarness('opencode', 'opencode', '.', offline.deps);
  assert.deepEqual(unknown.models.map((m) => m.known), [false, false]);
});

test('detect: a live catalogue without a model does not erase local details', async () => {
  const { deps } = fakeDeps(OPENCODE_REPLIES, {
    readText: () => JSON.stringify({ p: { models: { 'low-a': CATALOGUE.p.models?.['low-a'] } } }),
    fetchCatalogue: async () => ({ p: { models: { 'free-new': CATALOGUE.p.models?.['free-new'] } } }),
  });
  const found = await detectHarness('opencode', 'opencode', '.', deps);
  assert.deepEqual(found.models.map((m) => m.known), [true, true]);
});

test('detect: Claude Code offers its model aliases without prices', async () => {
  const { deps } = fakeDeps({ 'claude --version': '2.3.0 (Claude Code)\n', 'claude mcp list': 'figma: https://f - ✔ Connected\n' });
  const found = await detectHarness('claude-code', 'claude', '.', deps);
  assert.equal(found.version, '2.3.0');
  assert.deepEqual(found.models.map((m) => m.id), ['haiku', 'opus', 'sonnet']);
  assert.ok(found.models.every((m) => m.vision === true && m.outputPrice === undefined && !m.eligible));
  assert.deepEqual(found.mcp, [{ name: 'figma', connected: true }]);
});

test('detect: project rules are suggested from package.json', () => {
  const env = createTestEnv('ds-factory-detect-');
  try {
    const rulesFor = (deps: Record<string, string>): unknown => {
      fs.writeFileSync(path.join(env.root, 'package.json'), JSON.stringify({ dependencies: deps }));
      return detectProject(env.root).rules;
    };
    assert.deepEqual(detectProject(env.root).rules, {});
    assert.deepEqual(rulesFor({ next: '1', react: '1', tailwindcss: '1' }), {
      type: 'Web app',
      platforms: 'Responsive web',
      stack: 'Next.js',
      styling: 'Tailwind CSS',
    });
    assert.deepEqual(rulesFor({ expo: '1', react: '1' }), { type: 'Mobile app', platforms: 'iOS, Android', stack: 'Expo' });
    assert.equal((rulesFor({ electron: '1', react: '1', vite: '1' }) as { type: string }).type, 'Desktop app');
    assert.equal((rulesFor({ vite: '1', react: '1' }) as { stack: string }).stack, 'Vite, React');
    assert.deepEqual(rulesFor({ lodash: '1' }), {});
  } finally {
    env.cleanup();
  }
});

test('detect: the whole setup lists OpenCode, then Claude Code, and the project', async () => {
  const env = createTestEnv('ds-factory-detect-');
  try {
    const { deps } = fakeDeps(OPENCODE_REPLIES, { exists: (c) => c === 'opencode' });
    const found = await detectSetup(env.root, deps);
    assert.deepEqual(found.harnesses.map((h) => [h.name, h.installed]), [['opencode', true], ['claude-code', false]]);
    assert.deepEqual(found.project, { root: '.', setup: [], checks: [] });
    assert.ok(found.notes.some((n) => /No package\.json/.test(n)));
  } finally {
    env.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const PROJECT = { root: '.', setup: ['npm ci'], checks: ['npm run lint', 'npm test'] };

function answersWith(patch: Partial<SetupAnswers> = {}): SetupAnswers {
  return {
    ...defaultAnswers(PROJECT),
    harnesses: [{ name: 'opencode', models: { fast: 'p/f', smart: 'p/s', vision: 'p/v' } }],
    ...patch,
  };
}
const parseConfig = (answers: SetupAnswers) => validateConfig(YAML.parse(renderConfig(answers)));
const CLAUDE_ANSWERS = { harnesses: [{ name: 'claude-code' as const, models: { fast: 'haiku', smart: 'opus', vision: 'opus' } }], defaultHarness: 'claude-code' as const };

test('render config: only selected harnesses, explicit mode and model aliases', () => {
  const config = parseConfig(answersWith());
  assert.deepEqual(Object.keys(config.harnesses), ['opencode']);
  assert.equal(config.harnesses.opencode.mode, 'cli');
  assert.deepEqual(config.harnesses.opencode.models, { fast: 'p/f', smart: 'p/s', vision: 'p/v' });
  assert.match(renderConfig(answersWith({ mode: 'session' })), /mode: session/);
});

test('render config: designer roles use the vision model', () => {
  const roles = Object.fromEntries(Object.entries(parseConfig(answersWith()).roles).map(([role, r]) => [role, r?.model]));
  assert.deepEqual(roles, {
    intake: 'fast',
    planner: 'smart',
    designer: 'vision',
    'spec-writer': 'smart',
    builder: 'smart',
    'reviewer-code': 'smart',
    'reviewer-design': 'vision',
    approver: 'smart',
  });
});

test('render config: Claude Code gets a permission mode only when it runs unattended', () => {
  assert.deepEqual(parseConfig(answersWith(CLAUDE_ANSWERS)).harnesses['claude-code'].extra_args, ['--permission-mode', 'auto']);
  assert.equal(parseConfig(answersWith({ ...CLAUDE_ANSWERS, mode: 'session' })).harnesses['claude-code'].extra_args, undefined);
});

test('render config: typed text survives YAML', () => {
  assert.equal(parseConfig(answersWith({ design: designFor('My "tool": #1') })).design.tool, 'My "tool": #1');
});

test('design tools: known names get their own notes', () => {
  assert.equal(designFor('plugin:x:figma').tool, 'Figma');
  assert.equal(designFor('penpot').tool, 'Penpot');
  assert.equal(designFor('pencil').tool, 'Pencil (pen.dev)');
  assert.equal(designFor('pen.dev').tool, 'Pencil (pen.dev)');
  assert.equal(designFor('Sketch').tool, 'Sketch');
  assert.match(designFor('pencil').notes, /\.pen file/);
  assert.match(designFor('figma').notes, /file link/);
  for (const name of ['pencil', 'figma', 'penpot', 'Sketch']) assert.match(designFor(name).notes, /raster PNG\/JPG\/WebP previews/);
});

test('render rules: no blanks reach the agents', () => {
  const empty = renderRules({}, { root: '.', setup: [], checks: [] });
  assert.doesNotMatch(empty, /<fill/);
  assert.doesNotMatch(empty, /^- [^:\n]+:\s*$/m);
  assert.doesNotMatch(empty, /^## .*\n+(?=#|$(?![\s\S]))/m, 'no empty sections');
  const full = renderRules({ type: 'Web app', platforms: 'Responsive web', stack: 'Next.js', styling: 'Tailwind CSS' }, PROJECT);
  assert.match(full, /^- Project type: Web app$/m);
  assert.match(full, /^- Platforms: Responsive web$/m);
  assert.match(full, /^- Frontend tech stack: Next\.js$/m);
  assert.match(full, /^- Styling\/UI: Tailwind CSS$/m);
  assert.match(full, /^- Lint\/format\/typecheck commands: `npm run lint`, `npm test`$/m);
});

test('initProject: writes the given answers and keeps existing rules', async () => {
  const env = createTestEnv('ds-factory-answers-');
  try {
    await env.run(() => {
      const dir = path.join(env.root, 'app');
      fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'docs', 'rules.md'), 'mine\n');
      const answers = answersWith({ baseBranch: 'dev', delivery: 'auto', rules: { type: 'Web app' } });
      initProject(dir, { answers });
      const config = loadConfig(dir);
      assert.equal(config.base_branch, 'dev');
      assert.equal(config.delivery, 'auto');
      assert.deepEqual(config.project, PROJECT);
      assert.equal(config.harnesses.opencode.models.smart, 'p/s');
      assert.equal(fs.readFileSync(path.join(dir, 'docs', 'rules.md'), 'utf8'), 'mine\n');

      const other = path.join(env.root, 'other');
      initProject(other, { answers });
      assert.match(fs.readFileSync(path.join(other, 'docs', 'rules.md'), 'utf8'), /Project type: Web app/);
    });
  } finally {
    env.cleanup();
  }
});
