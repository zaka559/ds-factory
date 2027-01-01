import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { openCommand, spawnCommand, killTree } from '../adapters/process.js';
import { DIRECTION_IDS } from './contracts.js';
import { DIRECTIONS } from './directions.js';
import { ensureDir, writeJsonAtomic } from './fs.js';
import { isKnownSet, type IconSet } from './icons.js';
import { jobType } from './jobs.js';
import type { Job, PageSize, PlanTask } from './types.js';

/**
 * ds-designer is a separate command: the designer writes real HTML pages, and the command takes the pictures and finds
 * mechanical mistakes. ds-factory runs the check itself, so that no agent can skip it.
 */
export const DS_DESIGNER = 'ds-designer';
/** design.notes of a new config. Only what the person writes instead goes to the designer. */
export const DS_DESIGNER_NOTES = 'The design is real HTML pages in the job folder. ds-factory checks them and takes the pictures.';
const MIN_DS_DESIGNER = '0.6.1';
const INSTALL = `Install it with "npm install -g https://github.com/zaka559/ds-designer/raw/main/release/ds-designer-${MIN_DS_DESIGNER}.tgz"`;

const CHECK_TIMEOUT_MS = 10 * 60_000;
const START_TIMEOUT_MS = 20_000;

/** The config decides, and not the plan: an agent writes the plan. A develop job has no design. */
export const usesDsDesigner = (job: Pick<Job, 'config' | 'type'>): boolean => jobType(job) === 'design' && isDsDesigner(job.config.design.tool);
export const isDsDesigner = (tool: string): boolean => /ds-designer/i.test(tool);

/** What the installed command says about itself. */
export interface DsDesignerState {
  /** Left out = the command was not found. */
  version?: string;
  /** What it needs and does not have, such as a browser. */
  missing: string[];
}

export function dsDesignerState(): DsDesignerState {
  const res = spawnSync(`${DS_DESIGNER} info --json`, { shell: true, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  try {
    const { version, missing } = JSON.parse(res.stdout) as Partial<DsDesignerState>;
    return { ...(version ? { version } : {}), missing: missing ?? [] };
  } catch {
    return { missing: [] };
  }
}

/** What keeps design jobs from working, in words for the person. */
export function dsDesignerProblem({ version, missing }: DsDesignerState): string | undefined {
  if (!version) return `ds-designer was not found. ${INSTALL}`;
  const [have, need] = [version, MIN_DS_DESIGNER].map((v) => v.split('.').map(Number));
  const other = need.findIndex((n, i) => n !== have[i]);
  if (other >= 0 && !(have[other] > need[other])) return `ds-designer ${version} is too old: ${MIN_DS_DESIGNER} or newer is needed. ${INSTALL}`;
  return missing.length > 0 ? `ds-designer cannot work yet: ${missing.join(' ')}` : undefined;
}

/** ds-designer could not work. This is nothing that the designer can correct. */
export class DsDesignerError extends Error {}
/** The pages have mistakes that the designer has to correct. */
export class PageProblems extends Error {}

/** The pages of a task, relative to design/. */
export const pagesOf = (task: PlanTask): string[] => (task.pages ?? []).map((p) => `${task.id}/${p.file}`);

/** The three directions show the main size of the first page. */
export const directionSize = (first: PlanTask | undefined): PageSize => first?.pages?.[0]?.sizes[0] ?? 'desktop';

/** Written again before each run, so what an agent or an older plan left there never counts. */
export function writeDesignFile(jobDir: string, tasks: PlanTask[], icons: IconSet | undefined): void {
  const dir = path.join(jobDir, 'design');
  ensureDir(dir);
  writeJsonAtomic(path.join(dir, 'design.json'), {
    version: 1,
    styles: tasks[0].id,
    ...(isKnownSet(icons) ? { icons } : {}),
    pages: tasks.flatMap((t) => (t.pages ?? []).map((p) => ({ file: `${t.id}/${p.file}`, title: p.title, sizes: p.sizes }))),
  });
}

export function writeDirectionsFile(jobDir: string, tasks: PlanTask[]): void {
  const dir = path.join(jobDir, 'design', DIRECTIONS);
  ensureDir(dir);
  writeJsonAtomic(path.join(dir, 'design.json'), {
    version: 1,
    pages: DIRECTION_IDS.map((id) => ({ file: `${id}.html`, title: `Direction ${id}`, sizes: [directionSize(tasks[0])], rough: true })),
  });
}

interface Finding {
  page?: string;
  size?: string;
  state?: string;
  text: string;
}

interface CheckAnswer {
  problems: Finding[];
  hints: Finding[];
  /** Places for photos that are still empty. That is no mistake of the designer. */
  missing: Array<{ name: string; width: number; height: number }>;
  pictures: Array<{ page: string; path: string }>;
}

/** What the check of one task found that is no mistake. */
export interface TaskPages {
  hints: string[];
  missing: string[];
}

const line = (f: Finding): string => `${[f.page, f.size, f.state && `#${f.state}`].filter(Boolean).join(', ')}${f.page || f.size ? ': ' : ''}${f.text}`;

/** What the designer's own checks left. */
function removeOwnChecks(design: string): void {
  const folders = fs.readdirSync(design, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(design, e.name));
  for (const dir of [design, ...folders]) fs.rmSync(path.join(dir, '.check'), { recursive: true, force: true, maxRetries: 3 });
}

async function runCheck(jobDir: string, folder: string, args: string[]): Promise<CheckAnswer> {
  let res;
  try {
    res = await spawnCommand(DS_DESIGNER, ['check', folder, ...args, '--json'], { cwd: jobDir, shell: true, timeoutMs: CHECK_TIMEOUT_MS });
  } catch (err) {
    throw new DsDesignerError(`ds-designer could not be started: ${(err as Error).message}`);
  }
  let answer: Partial<CheckAnswer> & { format?: number; error?: string } = {};
  try {
    answer = JSON.parse(res.stdout) as typeof answer;
  } catch {
    /* said below */
  }
  const { problems, hints, missing, pictures } = answer;
  if ((res.code === 0 || res.code === 1) && answer.format === 1 && Array.isArray(problems) && Array.isArray(hints) && Array.isArray(pictures)) return { problems, hints, missing: missing ?? [], pictures };
  const why = res.timedOut ? 'it took too long' : answer.error ?? (res.stderr.trim() || res.stdout.trim() || `exit code ${res.code}`);
  throw new DsDesignerError(`ds-designer could not check the design: ${why.slice(0, 1500)}`);
}

function refuse(problems: Finding[]): void {
  if (problems.length > 0) throw new PageProblems(`ds-designer found ${problems.length} problem(s) in the pages:\n${problems.map((p) => `- ${line(p)}`).join('\n')}`);
}

/**
 * Checks the pages of a task and puts their pictures into previews/, in parts that a model can read.
 * The hints can be wrong, so they go to the critic and not back to the designer.
 */
export async function checkTaskPages(jobDir: string, task: PlanTask): Promise<TaskPages> {
  const design = path.join(jobDir, 'design');
  const previews = path.join(design, task.id, 'previews');
  removeOwnChecks(design);
  fs.rmSync(previews, { recursive: true, force: true, maxRetries: 3 });
  const { problems, hints, missing, pictures } = await runCheck(jobDir, 'design', [...pagesOf(task), '--parts', `design/${task.id}/previews`]);
  // Without the name of the task, which the folder has already.
  for (const picture of pictures) {
    const name = path.basename(picture.path);
    if (name.startsWith(`${task.id}-`)) fs.renameSync(path.join(previews, name), path.join(previews, name.slice(task.id.length + 1)));
  }
  refuse(problems);
  return { hints: hints.map(line), missing: [...new Set(missing.map((m) => `${m.name} (${Math.round(m.width)} x ${Math.round(m.height)})`))] };
}

/** Checks the three rough pages and names their pictures A.png, B.png and C.png. */
export async function checkDirectionPages(jobDir: string, tasks: PlanTask[]): Promise<void> {
  writeDirectionsFile(jobDir, tasks); // it is in the folder of the designer
  const design = path.join(jobDir, 'design');
  const folder = path.join(design, DIRECTIONS);
  const previews = path.join(folder, 'previews');
  removeOwnChecks(design);
  fs.rmSync(previews, { recursive: true, force: true, maxRetries: 3 });
  const pages = DIRECTION_IDS.map((id) => `${id}.html`);
  const { problems, pictures } = await runCheck(jobDir, `design/${DIRECTIONS}`, [...pages, '--pictures', `design/${DIRECTIONS}/previews`]);
  for (const page of pages) {
    const picture = pictures.find((p) => p.page === page);
    if (picture) fs.renameSync(path.join(previews, path.basename(picture.path)), path.join(previews, `${path.parse(page).name}.png`));
  }
  refuse(problems);
}

export interface LiveDesign {
  address: string;
  /** Resolves when the server has ended for any reason. */
  ended: Promise<void>;
  close(): Promise<void>;
}

/** Serves a design folder until close() is called or this process ends. */
export async function serveDesign(jobDir: string, folder: string): Promise<LiveDesign> {
  const child = openCommand(DS_DESIGNER, ['serve', folder, '--json', '--until-stdin-closes'], jobDir);
  let out = '';
  let err = '';
  const ended = new Promise<void>((resolve) => {
    child.on('close', () => resolve());
    child.on('error', (e) => {
      err += e.message;
      resolve();
    });
  });
  const address = await new Promise<string | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(undefined), START_TIMEOUT_MS);
    const done = (value: string | undefined): void => {
      clearTimeout(timer);
      resolve(value);
    };
    child.stdout?.on('data', (d) => {
      out += String(d);
      try {
        done((JSON.parse(out) as { address?: string }).address);
      } catch {
        /* the line is not complete yet */
      }
    });
    child.stderr?.on('data', (d) => (err += String(d)));
    void ended.then(() => done(undefined));
  });
  const close = async (): Promise<void> => {
    child.stdin?.end();
    const timer = setTimeout(() => killTree(child), 2000);
    await ended;
    clearTimeout(timer);
  };
  if (address && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(address)) return { address, ended, close };
  await close();
  let why = err.trim() || out.trim();
  try {
    why = (JSON.parse(out) as { error?: string }).error ?? why;
  } catch {
    /* plain text */
  }
  throw new DsDesignerError(`The live view could not be opened: ${why.slice(0, 600) || 'ds-designer did not answer'}`);
}
