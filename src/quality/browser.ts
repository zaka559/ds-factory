import path from 'node:path';
import { ensureDir } from '../core/fs.js';

interface Viewport {
  name: string;
  width: number;
  height: number;
}

export const DEFAULT_VIEWPORTS: Viewport[] = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

interface BrowserRunOptions {
  baseUrl: string;
  routes: string[];
  shotsDir: string;
  viewports: Viewport[];
}

interface BrowserRunResult {
  errors: string[];
  shots: string[];
}

export type BrowserRunner = (opts: BrowserRunOptions) => Promise<BrowserRunResult>;

export class BrowserUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserUnavailableError';
  }
}

function routeSlug(route: string): string {
  const cleaned = route.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '_');
  return cleaned || 'root';
}

function joinUrl(baseUrl: string, route: string): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  if (!route.startsWith('/')) return `${normalizedBase}/${route}`;
  return `${normalizedBase}${route}`;
}

export const playwrightBrowserRunner: BrowserRunner = async (opts) => {
  let chromium: typeof import('playwright').chromium;
  try {
    const pw = await import('playwright');
    chromium = pw.chromium;
  } catch (err) {
    throw new BrowserUnavailableError(`Playwright is not available: ${(err as Error).message}`);
  }
  ensureDir(opts.shotsDir);
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    throw new BrowserUnavailableError(
      `Could not launch Playwright Chromium. Run "npx playwright install chromium". ${(err as Error).message}`,
    );
  }
  const errors: string[] = [];
  const shots: string[] = [];
  try {
    for (const route of opts.routes) {
      for (const vp of opts.viewports) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await context.newPage();
        const url = joinUrl(opts.baseUrl, route);
        page.on('pageerror', (err) => {
          errors.push(`${route} [${vp.name}] page error: ${err.message}`);
        });
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors.push(`${route} [${vp.name}] console error: ${msg.text()}`);
        });
        try {
          await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
          await page.waitForTimeout(300);
          if (vp.width <= 500) {
            const overflow = await page.evaluate(() => {
              const doc = document.documentElement;
              const body = document.body;
              const width = Math.max(doc ? doc.scrollWidth : 0, body ? body.scrollWidth : 0);
              return width > window.innerWidth + 1;
            });
            if (overflow) errors.push(`${route} [${vp.name}] horizontal overflow: page is wider than ${vp.width}px`);
          }
          const file = path.join(opts.shotsDir, `${routeSlug(route)}-${vp.name}.png`);
          await page.screenshot({ path: file, fullPage: true });
          shots.push(file);
        } catch (err) {
          errors.push(`${route} [${vp.name}] navigation/screenshot failed: ${(err as Error).message}`);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  return { errors, shots };
};
