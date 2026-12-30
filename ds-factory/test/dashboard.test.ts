import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { startDashboard } from '../src/dashboard/server.js';
import { PAGE } from '../src/dashboard/page.js';
import { createBriefJob } from '../src/commands/brief.js';
import { acquireRunLock, isRunActive } from '../src/core/lock.js';
import { jobDir, loadJob, saveJob } from '../src/core/jobs.js';
import { createFixtureRepo, createTestEnv, SAMPLE_BRIEF, writeOutsideFile } from './helpers.js';

/** Relative luminance of a hex color, 0 (black) to 1 (white). */
function luminance(hex: string): number {
  const full = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1, 7);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const tokens = (): Record<string, string> => Object.fromEntries([...PAGE.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{3,6})\b/gi)].map((m) => [m[1], m[2]]));

test('dashboard page: light surfaces only, and text stays readable on all of them', () => {
  const colors = tokens();
  const surfaces = Object.entries(colors).filter(([name]) => /^(page|paper|field|line|tint-.+)$/.test(name));
  assert.ok(surfaces.length >= 9);
  for (const [name, hex] of surfaces) {
    assert.ok(luminance(hex) > 0.7, `--${name} ${hex} is not a light color`);
    for (const text of ['ink', 'ink-soft']) assert.ok(contrast(colors[text], hex) >= 4.5, `--${text} on --${name}`);
  }
  assert.ok(contrast(colors.accent, colors.paper) >= 4.5, 'white on the blue button, blue on white');
  const dark = [...PAGE.matchAll(/background(?:-color)?:\s*var\(--([a-z-]+)\)/g)].map((m) => m[1]).filter((n) => n.startsWith('ink'));
  assert.deepEqual(dark, [], 'no surface uses a text color');
  assert.match(PAGE, /color-scheme:\s*light/);
  assert.doesNotMatch(PAGE, /prefers-color-scheme/);
  const style = /<style>([\s\S]*?)<\/style>/.exec(PAGE)?.[1] ?? '';
  const outside = [...style.replace(/--[a-z-]+:[^;]+;/g, '').matchAll(/#[0-9a-f]{3,6}\b/gi)].map((m) => m[0]);
  assert.deepEqual(outside, [], 'colors come from the tokens');
});

test('dashboard page: works offline and its script parses', () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE)?.[1] ?? '';
  assert.doesNotThrow(() => new vm.Script(script));
  assert.doesNotMatch(PAGE, /(src|href)="https?:|@import|url\(\s*['"]?https?:/);
  assert.match(PAGE, /prefers-reduced-motion/);
});

test('dashboard API: says whether a run is active and gives each job a cover', async () => {
  const env = createTestEnv('ds-factory-dash-');
  let handle: Awaited<ReturnType<typeof startDashboard>> | undefined;
  try {
    await env.run(async () => {
      const repo = createFixtureRepo(env, { delivery: 'local' });
      const job = createBriefJob(repo, writeOutsideFile(env, 'brief.md', SAMPLE_BRIEF));
      handle = await startDashboard(repo, 0);
      const list = async () => (await (await fetch(`http://127.0.0.1:${handle?.port}/api/jobs`)).json()) as { running: boolean; jobs: Array<{ cover?: string; question?: string }> };

      const idle = await list();
      assert.equal(idle.running, false);
      assert.equal(idle.jobs[0].cover, undefined);

      for (const task of ['T1', 'T2']) {
        const dir = path.join(jobDir(repo, job.id), 'design', task, 'previews');
        fs.mkdirSync(dir, { recursive: true });
        for (const f of ['01-desktop.png', '02-mobile.png']) fs.writeFileSync(path.join(dir, f), 'x');
      }
      saveJob(repo, { ...loadJob(repo, job.id), taskIndex: 1, question: 'Which currency?' });
      const lock = acquireRunLock(repo);
      try {
        const busy = await list();
        assert.equal(busy.running, true);
        assert.match(busy.jobs[0].cover ?? '', /^\/files\/.*\/design\/T2\/previews\/01-desktop\.png$/);
        assert.equal(busy.jobs[0].question, 'Which currency?');
      } finally {
        lock.release();
      }
      assert.equal((await list()).running, false);
    });
  } finally {
    await handle?.close();
    env.cleanup();
  }
});

test('run lock: a lock left by a dead process is not an active run', () => {
  const env = createTestEnv('ds-factory-lock-');
  try {
    assert.equal(isRunActive(env.root), false);
    const lock = acquireRunLock(env.root);
    assert.equal(isRunActive(env.root), true);
    fs.writeFileSync(lock.path, JSON.stringify({ pid: 2 ** 30, token: 'x', startedAt: '' }));
    assert.equal(isRunActive(env.root), false);
    fs.writeFileSync(lock.path, '{');
    assert.equal(isRunActive(env.root), false);
  } finally {
    env.cleanup();
  }
});
