import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { chromium, type Browser, type Page } from 'playwright';
import { startDashboard } from '../src/dashboard/server.js';
import { PAGE } from '../src/dashboard/page.js';
import { createBriefJob } from '../src/commands/brief.js';
import { acquireRunLock, isRunActive } from '../src/core/lock.js';
import { jobDir, loadJob, resolveJob, saveJob } from '../src/core/jobs.js';
import { createFixtureRepo, createTestEnv, type TestEnv, SAMPLE_BRIEF, writeOutsideFile } from './helpers.js';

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
  const surfaces = Object.entries(colors).filter(([name]) => /^(paper|field|line|tint-.+)$/.test(name));
  assert.ok(surfaces.length >= 7);
  for (const [name, hex] of surfaces) {
    assert.ok(luminance(hex) > 0.7, `--${name} ${hex} is not a light color`);
    for (const text of ['ink', 'ink-soft']) assert.ok(contrast(colors[text], hex) >= 4.5, `--${text} on --${name}`);
  }
  assert.ok(contrast(colors.accent, colors.paper) >= 4.5, 'white on the primary button');
  for (const tone of ['blue', 'orange', 'red', 'green']) assert.ok(contrast(colors[`on-${tone}`], colors[`tint-${tone}`]) >= 4.5, `text on the ${tone} tag`);
  const dark = [...PAGE.matchAll(/background(?:-color)?:\s*var\(--([a-z-]+)\)/g)].map((m) => m[1]).filter((n) => n.startsWith('ink'));
  assert.deepEqual(dark, ['ink'], 'only the short messages are dark');
  assert.match(PAGE, /\.toast \{[^}]*background: var\(--ink\); color: var\(--paper\)/);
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

test('dashboard API: one broken job folder does not hide the other jobs', async () => {
  await withDashboard(async ({ repo, ids, url }) => {
    const design = path.join(jobDir(repo, ids[0]), 'design', 'T1');
    fs.mkdirSync(design, { recursive: true });
    fs.writeFileSync(path.join(design, 'previews'), 'not a folder');
    const res = await fetch(new URL('/api/jobs', url));
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { jobs: unknown[] }).jobs.length, 2);
  });
});

async function withDashboard(fn: (d: { repo: string; ids: string[]; url: string }) => Promise<void>, browser?: Browser): Promise<void> {
  const env: TestEnv = createTestEnv('ds-factory-dash-');
  let handle: Awaited<ReturnType<typeof startDashboard>> | undefined;
  try {
    await env.run(async () => {
      const repo = createFixtureRepo(env, { delivery: 'local' });
      const ids = ['a', 'b'].map((name) => createBriefJob(repo, writeOutsideFile(env, `${name}.md`, SAMPLE_BRIEF)).id);
      for (const id of ids) {
        const tasks = [1, 2].map((n) => ({ id: `T${n}`, title: `Screen ${n}`, goal: 'g', deliverable: 'd', tool: 'pencil', done_when: 'w', app_routes: ['/'] }));
        fs.writeFileSync(path.join(jobDir(repo, id), 'plan.md'), `# Plan\n\n\`\`\`json\n${JSON.stringify({ tasks })}\n\`\`\`\n`);
        saveJob(repo, { ...loadJob(repo, id), stage: 'design-review' });
      }
      handle = await startDashboard(repo, 0);
      await fn({ repo, ids, url: handle.url });
    });
  } finally {
    await browser?.close(); // first, or the server waits for the browser's open connections
    await handle?.close();
    env.cleanup();
  }
}

async function openBrowser(): Promise<Browser | undefined> {
  for (const channel of [undefined, 'msedge', 'chrome']) {
    try {
      return await chromium.launch(channel ? { channel } : {});
    } catch {
      /* not installed: try the next one */
    }
  }
  return undefined;
}

test('dashboard page: typed text survives, and a late answer never touches another job', async (t) => {
  const browser = await openBrowser();
  if (!browser) return t.skip('no browser installed');
  try {
    await withDashboard(async ({ repo, ids, url }) => {
      const page: Page = await browser.newPage({ viewport: { width: 1300, height: 1400 } });
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(url);
      const open = async (id: string): Promise<void> => {
        await page.click(`[data-job="${id}"]`);
        await page.waitForSelector('#message');
      };
      const isOpen = (): Promise<boolean> => page.evaluate(() => document.querySelector('dialog')!.open);
      const [a, b] = ids;

      // Clicks inside the panel, and a selection dragged out of it, keep it open.
      await open(a);
      await page.fill('#message', 'Bigger prices');
      await page.mouse.click(900, 1380);
      assert.equal(await isOpen(), true, 'a click on empty space in the panel');
      const box = (await page.locator('#message').boundingBox())!;
      await page.mouse.move(box.x + 60, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(100, box.y + 20);
      await page.mouse.up();
      assert.equal(await isOpen(), true, 'a selection dragged out of the panel');

      // A click beside the panel closes it. The text is still there later.
      await page.mouse.click(100, 700);
      assert.equal(await isOpen(), false);
      await open(a);
      assert.equal(await page.inputValue('#message'), 'Bigger prices');

      // The next task became ready while the text was typed: nothing is sent before the person saw it.
      saveJob(repo, { ...loadJob(repo, a), taskIndex: 1 });
      await page.click('[data-act="request-changes"]');
      await page.waitForFunction(() => document.querySelector('#problem')?.textContent?.includes('moved on'));
      assert.equal(loadJob(repo, a).stage, 'design-review');
      assert.equal(await page.inputValue('#message'), 'Bigger prices');
      assert.match(await page.innerText('#sheet'), /Task 2 of 2: Screen 2/);

      // The answer for job A arrives while job B is open.
      let release = (): void => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(`**/api/jobs/${a}/request-changes`, async (route) => {
        await held;
        await route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":"Job is busy"}' });
      });
      const sent = page.waitForRequest((req) => req.method() === 'POST');
      await page.click('[data-act="request-changes"]');
      await sent;
      await page.click('[data-close]');
      await open(b);
      await page.fill('#message', 'Text for B');
      release();
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent?.includes('Job is busy'));
      assert.equal(await isOpen(), true);
      assert.equal(await page.inputValue('#message'), 'Text for B');
      const toast = (await page.locator('#toast').boundingBox())!;
      assert.ok(toast.y < 60 && Math.abs(toast.x + toast.width / 2 - 650) < 12, 'messages show at the top center');
      assert.equal(await page.locator('#toast.bad').count(), 1, 'a failure has the red dot');
      assert.equal(await page.textContent('#problem'), '');
      assert.deepEqual(errors, []);
    }, browser);
  } finally {
    await browser.close();
  }
});

test('dashboard page: the copy button is an icon with a name, the active view is white, the main button black', async (t) => {
  const browser = await openBrowser();
  if (!browser) return t.skip('no browser installed');
  try {
    await withDashboard(async ({ repo, ids, url }) => {
      saveJob(repo, { ...loadJob(repo, ids[0]), stage: 'needs-info', question: 'Which currency?' });
      const page = await browser.newPage();
      await page.goto(url);
      const color = (selector: string): Promise<string> => page.locator(selector).evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(await color('[data-view="board"]'), 'rgb(255, 255, 255)');
      assert.equal(await color('[data-view="list"]'), 'rgba(0, 0, 0, 0)');

      // Title, search, filter and view share one line above the board.
      const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
      const oneLine = async (...selectors: string[]): Promise<void> => {
        const middles = await Promise.all(selectors.map(async (s) => { const b = await box(s); return b.y + b.height / 2; }));
        assert.ok(Math.max(...middles) - Math.min(...middles) <= 3, `one line: ${selectors.join(', ')} (${middles.join(', ')})`);
      };
      await oneLine('h1', '#search', '#filter', '[data-view="board"]');
      assert.equal(await page.locator('header [data-copy]').count(), 0);
      assert.ok((await box('.board')).x <= 1, 'board starts at the left edge');
      assert.deepEqual(await page.locator('#filter option').allTextContents(), ['All jobs (2)', 'Needs you (2)', 'With agents (0)']);
      const mark = await box('.col:first-child .col-head i');
      assert.equal(mark.width, mark.height, 'the column color is a square');
      await page.selectOption('#filter', 'agents');
      assert.match(await page.innerText('#main'), /The agents have no jobs right now/);
      await page.fill('#search', ids[1]);
      await page.selectOption('#filter', 'you');
      assert.equal(await page.locator('.col').count(), 1);
      await page.fill('#search', '');
      await page.selectOption('#filter', 'all');
      assert.equal(await page.locator('.col').count(), 6);

      await page.click(`[data-job="${ids[1]}"]`);
      await page.waitForSelector('[data-act="approve"]');
      assert.equal(await color('[data-act="approve"]'), 'rgb(24, 24, 27)');
      // The panel touches the top, right and bottom of the window once it has slid in.
      await page.waitForFunction(() => {
        const p = document.getElementById('sheet')!.getBoundingClientRect();
        return p.top === 0 && p.right === window.innerWidth && p.bottom === window.innerHeight;
      }, undefined, { timeout: 5000 });
      await oneLine('#sheet-title', '.sheet-top .tag', '.sheet-top .close');
      // A long title is shortened; the status and job number never are.
      const widths = () => page.locator('.facts > *').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
      const full = await widths();
      await page.locator('#sheet-title').evaluate((el) => { el.textContent = 'A very long title '.repeat(12); });
      await oneLine('#sheet-title', '.sheet-top .tag', '.sheet-top .close');
      assert.deepEqual(await widths(), full);
      await page.keyboard.press('Escape');
      await page.click(`[data-job="${ids[0]}"]`);
      const copy = page.getByRole('button', { name: 'Copy command' });
      assert.equal((await copy.innerText()).trim(), '');
      assert.equal(await copy.locator('svg').count(), 1);
      await copy.click();
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent);
    }, browser);
  } finally {
    await browser.close();
  }
});

test('dashboard page: cards show design progress, and why a job needs you', async (t) => {
  const browser = await openBrowser();
  if (!browser) return t.skip('no browser installed');
  try {
    await withDashboard(async ({ repo, ids, url }) => {
      const [a, b] = ids;
      const page = await browser.newPage();
      const card = async (id: string): Promise<string> => {
        await page.goto(url);
        return page.locator(`[data-job="${id}"]`).innerText();
      };
      saveJob(repo, { ...loadJob(repo, a), taskIndex: 1, taskApprovals: { T1: 'x' }, stage: 'needs-info', question: 'Which <b>currency</b>?' });
      saveJob(repo, { ...loadJob(repo, b), stage: 'needs-human', reason: 'max-rounds' });
      assert.match(await card(a), /Which <b>currency<\/b>\?/);
      assert.match(await card(a), /1 of 2 designs approved/);
      assert.match(await card(b), /did not pass its checks/);
      assert.match(await card(b), /0 of 2 designs approved/);

      // An old question is not shown once the agents have the job again.
      saveJob(repo, { ...loadJob(repo, a), stage: 'design' });
      assert.doesNotMatch(await card(a), /currency/);
    }, browser);
  } finally {
    await browser.close();
  }
});

test('dashboard page: the panel shows the short job number, and the copied command works with it', async (t) => {
  const browser = await openBrowser();
  if (!browser) return t.skip('no browser installed');
  try {
    await withDashboard(async ({ repo, ids, url }) => {
      const [a, b] = ids;
      saveJob(repo, { ...loadJob(repo, a), stage: 'needs-human', reason: 'max-rounds' });
      const page = await browser.newPage();
      const open = async (): Promise<{ header: string; commands: string[] }> => {
        await page.goto(url);
        await page.click(`[data-job="${a}"]`);
        await page.waitForSelector('.sheet-top');
        const commands = await page.locator('#sheet [data-copy]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.copy ?? ''));
        return { header: await page.innerText('.sheet-top'), commands };
      };
      const number = a.split('-')[0];
      const short = await open();
      assert.match(short.header, new RegExp(`Job ${number}(\\s|$)`));
      assert.ok(short.commands.some((c) => c.startsWith(`npx ds-factory reject ${number} -m `)), short.commands.join('\n'));
      assert.equal(resolveJob(repo, number).id, a);

      // Two jobs with the same number: only the full id is safe.
      fs.renameSync(jobDir(repo, b), jobDir(repo, `${number}-other`));
      saveJob(repo, { ...loadJob(repo, `${number}-other`), id: `${number}-other` });
      assert.ok((await open()).commands.some((c) => c.startsWith(`npx ds-factory reject ${a} -m `)));
    }, browser);
  } finally {
    await browser.close();
  }
});
