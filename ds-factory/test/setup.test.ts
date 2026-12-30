import test from 'node:test';
import assert from 'node:assert/strict';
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
