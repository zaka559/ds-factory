import fs from 'node:fs';
import path from 'node:path';
import { readRun } from '../adapters/runReport.js';
import { imageExt } from './contracts.js';
import { ensureDir } from './fs.js';
import type { RunReport } from './types.js';

/**
 * What a design task keeps between conversations: a note on where it stands, and the last picture of every exported
 * shape. ds-factory writes both in logs/. In chat mode a helper writes the note itself when it stops early.
 */
export const noteFile = (jobDir: string, taskId: string): string => path.join(jobDir, 'logs', `progress-${taskId}.md`);
const picturesDir = (jobDir: string, taskId: string): string => path.join(jobDir, 'logs', `exports-${taskId}`);

/** Last line of the log of a run that ds-factory saw ending. */
export const LOG_END = '--- stderr ---';
const MAX_NOTE = 8000;
/** A shorter last message is no summary. */
const MIN_SUMMARY = 200;

export function readProgress(jobDir: string, taskId: string): string {
  const file = noteFile(jobDir, taskId);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
}

export function clearProgress(jobDir: string, taskId?: string): void {
  const logs = path.join(jobDir, 'logs');
  if (!fs.existsSync(logs)) return;
  for (const name of fs.readdirSync(logs)) {
    const [, id] = /^(?:progress|exports)-(T\d+|directions)(?:\.md)?$/.exec(name) ?? [];
    if (id && (!taskId || id === taskId)) fs.rmSync(path.join(logs, name), { recursive: true, force: true });
  }
}

const EXTENSIONS = ['.png', '.jpg', '.webp'];

/** Writes the file and removes the same picture in another format. */
function putPicture(dir: string, stem: string, ext: string, data: Buffer): void {
  ensureDir(dir);
  for (const other of [...EXTENSIONS, '.jpeg']) if (other !== ext) fs.rmSync(path.join(dir, `${stem}${other}`), { force: true });
  fs.writeFileSync(path.join(dir, `${stem}${ext}`), data);
}

function savePictures(jobDir: string, taskId: string, report: RunReport): void {
  for (const { shape, data } of report.pictures) {
    const ext = imageExt(data);
    if (ext && /^[\w-]+$/.test(shape)) putPicture(picturesDir(jobDir, taskId), shape, ext, data);
  }
}

/** Exported shapes, the last exported one at the end. */
function savedPictures(jobDir: string, taskId: string): Array<{ shape: string; file: string }> {
  const dir = picturesDir(jobDir, taskId);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((name) => ({ shape: path.parse(name).name, file: path.join(dir, name) }))
    .sort((a, b) => fs.statSync(a.file).mtimeMs - fs.statSync(b.file).mtimeMs);
}

/** Keeps the pictures of a run and what the next conversation has to know, if there is one. */
export function saveProgress(jobDir: string, taskId: string, report: RunReport, why: string): void {
  savePictures(jobDir, taskId, report);
  // One step or none: it stopped before it did anything, so an earlier note is still right.
  if (report.steps < 2) return;
  const summary = report.texts.at(-1) ?? '';
  const complete = summary.length >= MIN_SUMMARY;
  const shapes = savedPictures(jobDir, taskId).map((p) => p.shape);
  const before = complete ? '' : readProgress(jobDir, taskId);
  const note = [
    ...(before ? [before, ''] : []),
    `A conversation of ${report.steps} steps ended: ${why}`,
    complete ? `Its summary:\n${summary}` : 'It left no summary. The design tool has what it made: look at the names of the pages and top boards first, then go on with what is missing.',
    ...(!complete && summary ? [`Its last message: ${summary}`] : []),
    ...(shapes.length ? [`Boards exported so far, the newest last: ${shapes.join(', ')}`] : []),
  ].join('\n');
  ensureDir(path.join(jobDir, 'logs'));
  fs.writeFileSync(noteFile(jobDir, taskId), `${note.slice(-MAX_NOTE)}\n`, 'utf8');
}

/** The design is there, but its files break a rule. */
export function noteProblem(jobDir: string, taskId: string, problem: string): void {
  const note = readProgress(jobDir, taskId);
  if (note) fs.writeFileSync(noteFile(jobDir, taskId), `${note}\nds-factory refused the files of this task: ${problem}\n`, 'utf8');
}

/** ds-factory itself was stopped during a run: its log has no end, and nobody has read it yet. */
export function recoverStopped(jobDir: string, taskId: string): boolean {
  const logs = path.join(jobDir, 'logs');
  if (!fs.existsSync(logs)) return false;
  let found = false;
  for (const name of fs.readdirSync(logs).sort()) {
    if (!name.startsWith(`opencode-designer-${taskId}-`)) continue;
    const file = path.join(logs, name);
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(`\n${LOG_END}\n`)) continue;
    saveProgress(jobDir, taskId, readRun(text), 'ds-factory was stopped.');
    fs.appendFileSync(file, `\n${LOG_END}\nds-factory was stopped during this run\n`, 'utf8');
    found = true;
  }
  return found;
}

/** Lines of notes.md such as "- 01-desktop.png = 0c1771d8-e65f-8028". */
function listedPreviews(notes: string): Array<{ name: string; shape: string }> {
  return [...notes.matchAll(/^[\s*-]*`?([\w][\w .-]*\.(?:png|jpe?g|webp))`?\s*[=:]\s*`?([\w-]{8,})`?\s*$/gim)].map((m) => ({ name: m[1], shape: m[2] }));
}

const readNotes = (taskDir: string): string => {
  const file = path.join(taskDir, 'notes.md');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
};

/**
 * Copies the exported pictures that notes.md names into previews/. Without names, every exported shape is a preview,
 * under a name that stays the same when the design is revised.
 */
export function placePreviews(jobDir: string, taskId: string): void {
  const taskDir = path.join(jobDir, 'design', taskId);
  const dir = path.join(taskDir, 'previews');
  const saved = savedPictures(jobDir, taskId);
  if (saved.length === 0) return;
  const listed = listedPreviews(readNotes(taskDir));
  const previews = listed.length
    ? listed.map((l) => ({ stem: path.parse(l.name).name, file: saved.find((s) => s.shape === l.shape)?.file }))
    : saved.map((s) => ({ stem: `board-${s.shape.slice(-12)}`, file: s.file }));
  for (const { stem, file } of previews) if (file) putPicture(dir, stem, path.extname(file), fs.readFileSync(file));
}

/** Previews that notes.md names but that nobody exported. */
export function missingPreviews(jobDir: string, taskId: string): string[] {
  const taskDir = path.join(jobDir, 'design', taskId);
  const dir = path.join(taskDir, 'previews');
  const stems = new Set(fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => path.parse(f).name) : []);
  return listedPreviews(readNotes(taskDir))
    .filter((l) => !stems.has(path.parse(l.name).name))
    .map((l) => `${l.name}: board ${l.shape} was not exported. Call export_shape for it`);
}
