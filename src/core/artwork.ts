import fs from 'node:fs';
import path from 'node:path';
import { REFERENCES_REL } from './config.js';
import { imageExt, imageProblem, parseArtwork, parseEffect, parseIcons, type Artwork, type Effect } from './contracts.js';
import { ensureDir } from './fs.js';
import type { IconSet } from './icons.js';

/**
 * Pictures that a design needs and that a design tool cannot draw. The person adds them, or the designer generates them.
 * They are in the job folder and not in design/, so that they are still there after a redesign.
 */
export const ARTWORK_DIR = 'artwork';

export interface ArtworkState extends Artwork {
  /** The picture, when there is one. */
  path?: string;
}

const MAX_BYTES = 8 * 1024 * 1024;

/** The picture for this name in the job folder, else the file from docs/references that the plan names. */
export function artworkFile(repoRoot: string, jobDir: string, item: Pick<Artwork, 'name' | 'file'>): string | undefined {
  const dir = path.join(jobDir, ARTWORK_DIR);
  const own = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => path.parse(f).name === item.name && imageExt(path.join(dir, f))) : undefined;
  if (own) return path.join(dir, own);
  const reference = item.file ? path.join(repoRoot, REFERENCES_REL, item.file) : undefined;
  return reference && fs.existsSync(reference) && imageExt(reference) ? reference : undefined;
}

/** What the plan asks for. A plan that is not there yet or not valid asks for nothing. */
export function artworkOf(repoRoot: string, jobDir: string): ArtworkState[] {
  const plan = path.join(jobDir, 'plan.md');
  if (!fs.existsSync(plan)) return [];
  let items: Artwork[];
  try {
    items = parseArtwork(fs.readFileSync(plan, 'utf8'));
  } catch {
    return [];
  }
  return items.map((item) => {
    const file = artworkFile(repoRoot, jobDir, item);
    return { ...item, ...(file ? { path: file } : {}) };
  });
}

/** The icon set and the moving effect that the plan names. Like above, a plan that is not valid names nothing. */
export function lookOf(jobDir: string): { icons?: IconSet; effect?: Effect } {
  try {
    const plan = fs.readFileSync(path.join(jobDir, 'plan.md'), 'utf8');
    const icons = parseIcons(plan), effect = parseEffect(plan);
    return { ...(icons ? { icons } : {}), ...(effect ? { effect } : {}) };
  } catch {
    return {};
  }
}

/** Saves a picture under the name from the plan and removes the one it replaces. */
export function saveArtwork(jobDir: string, name: string, data: Buffer): string {
  if (data.length > MAX_BYTES) throw new Error(`The picture has ${(data.length / 1024 / 1024).toFixed(1)} MB. At most 8 MB are possible, and under 2 MB is best, because Penpot takes in about 70 KB per second.`);
  const ext = imageExt(data);
  if (!ext) throw new Error(imageProblem);
  const dir = path.join(jobDir, ARTWORK_DIR);
  ensureDir(dir);
  for (const old of fs.readdirSync(dir)) if (path.parse(old).name === name) fs.rmSync(path.join(dir, old), { force: true });
  const file = path.join(dir, `${name}${ext}`);
  fs.writeFileSync(file, data);
  return file;
}
