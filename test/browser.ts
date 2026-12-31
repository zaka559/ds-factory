import { chromium, type Browser } from 'playwright';

/** Any installed browser, or undefined so that a test can skip itself. */
export async function openBrowser(): Promise<Browser | undefined> {
  for (const channel of [undefined, 'msedge', 'chrome']) {
    try {
      return await chromium.launch(channel ? { channel } : {});
    } catch {
      /* not installed: try the next one */
    }
  }
  return undefined;
}
