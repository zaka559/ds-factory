import fs from 'node:fs';
import path from 'node:path';
import { JOB_TYPES, type IntakeResult, type JobType, type PlanTask } from './types.js';

export function extractJsonBlocks(markdown: string): unknown[] {
  const blocks: unknown[] = [];
  const re = /```json\s*\r?\n([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown))) {
    const raw = m[1].trim();
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      // ignore malformed block; caller reports no valid block
    }
  }
  return blocks;
}

function isString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

export function parseJobType(value: unknown): JobType {
  if (!JOB_TYPES.includes(value as JobType)) throw new Error(`type must be ${JOB_TYPES.join(' or ')}`);
  return value as JobType;
}

export function parseIntake(markdown: string): IntakeResult {
  const blocks = extractJsonBlocks(markdown) as Array<Record<string, unknown>>;
  const block = blocks.find((b) => b && typeof b === 'object' && typeof b.decision === 'string');
  if (!block) throw new Error('intake.md is missing a fenced JSON block with "decision"');
  const decision = block.decision as string;
  if (!['ACCEPT', 'NEEDS-INFO', 'REJECT'].includes(decision)) {
    throw new Error(`invalid intake decision: ${decision}`);
  }
  const risk = (block.risk ?? 'medium') as string;
  if (!['low', 'medium', 'high'].includes(risk)) throw new Error(`invalid intake risk: ${risk}`);
  const surfacesRaw = block.surfaces ?? [];
  if (!Array.isArray(surfacesRaw)) throw new Error('intake surfaces must be an array');
  const surfaces: Array<'ui' | 'security'> = [];
  for (const s of surfacesRaw) {
    if (s !== 'ui' && s !== 'security') throw new Error(`invalid intake surface: ${String(s)}`);
    surfaces.push(s);
  }
  const scope = isString(block.scope) ? block.scope.trim() : '';
  const designKind = (block.design_kind ?? 'extend') as string;
  if (!['new', 'extend', 'redesign'].includes(designKind)) {
    throw new Error(`invalid design_kind: ${designKind}`);
  }
  const result: IntakeResult = {
    decision: decision as IntakeResult['decision'],
    risk: risk as IntakeResult['risk'],
    surfaces,
    scope,
    design_kind: designKind as IntakeResult['design_kind'],
    ...(block.type !== undefined ? { type: parseJobType(block.type) } : {}),
    ...(isString(block.type_reason) ? { type_reason: block.type_reason.replace(/\s+/g, ' ').trim() } : {}),
  };
  if (block.questions !== undefined) {
    if (!Array.isArray(block.questions) || block.questions.some((q) => typeof q !== 'string')) {
      throw new Error('intake questions must be an array of strings');
    }
    result.questions = block.questions as string[];
  }
  if (block.reason !== undefined) {
    if (typeof block.reason !== 'string') throw new Error('intake reason must be a string');
    result.reason = block.reason;
  }
  if (result.decision === 'NEEDS-INFO' && (!result.questions || result.questions.length === 0)) {
    throw new Error('NEEDS-INFO requires non-empty questions');
  }
  if (result.decision === 'REJECT' && !result.reason) {
    throw new Error('REJECT requires a reason');
  }
  return result;
}

export function parsePlan(markdown: string): PlanTask[] {
  const blocks = extractJsonBlocks(markdown) as Array<Record<string, unknown>>;
  const block = blocks.find((b) => b && typeof b === 'object' && Array.isArray(b.tasks));
  if (!block) throw new Error('plan.md is missing a fenced JSON block with "tasks"');
  const tasksRaw = block.tasks as unknown[];
  if (tasksRaw.length === 0) throw new Error('plan must contain at least one task');
  if (tasksRaw.length > 6) throw new Error('plan must contain at most 6 tasks (one shippable slice; split into next jobs)');
  const tasks: PlanTask[] = [];
  const seen = new Set<string>();
  for (const raw of tasksRaw) {
    if (!raw || typeof raw !== 'object') throw new Error('plan task must be an object');
    const t = raw as Record<string, unknown>;
    const id = isString(t.id) ? t.id.trim() : '';
    if (!/^T\d+$/.test(id)) throw new Error(`invalid task id: ${String(t.id)}`);
    if (seen.has(id)) throw new Error(`duplicate task id: ${id}`);
    seen.add(id);
    for (const field of ['title', 'goal', 'deliverable', 'done_when'] as const) {
      if (!isString(t[field])) throw new Error(`task ${id} missing ${field}`);
    }
    const routesRaw = t.app_routes ?? [];
    if (!Array.isArray(routesRaw) || routesRaw.some((r) => typeof r !== 'string')) {
      throw new Error(`task ${id} app_routes must be an array of strings`);
    }
    const app_routes = (routesRaw as string[]).map((r) => r.trim());
    for (const r of app_routes) {
      if (!r.startsWith('/')) throw new Error(`task ${id} app_route must start with "/": ${r}`);
    }
    tasks.push({
      id,
      title: (t.title as string).trim(),
      goal: (t.goal as string).trim(),
      deliverable: (t.deliverable as string).trim(),
      tool: isString(t.tool) ? t.tool.trim() : '',
      done_when: (t.done_when as string).trim(),
      app_routes,
    });
  }
  return tasks;
}

/** A plan says what to do. More code than this means the planner did the work of the builder. */
export const MAX_PLAN_CODE_LINES = 15;
const NOT_CODE = new Set(['json', 'text', 'mermaid']);

/** Lines inside fenced blocks, without the task list, plain text and diagrams. */
export function planCodeLines(markdown: string): number {
  let count = 0;
  let open: { fence: string; code: boolean } | undefined;
  for (const line of markdown.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const m = /^\s*(`{3,}|~{3,})\s*(\S*)(.*)$/.exec(line);
    if (!open) {
      if (m) open = { fence: m[1], code: !NOT_CODE.has(m[2].toLowerCase()) };
    } else if (m && !m[2] && !m[3].trim() && m[1][0] === open.fence[0] && m[1].length >= open.fence.length) {
      open = undefined;
    } else if (open.code) count++;
  }
  return count;
}

/** Find the value of a standalone `LABEL: VALUE` line. Contradictory lines are an error, never "first one wins". */
function singleOutcome(markdown: string, label: string, values: string): string | undefined {
  const found = new Set([...markdown.matchAll(new RegExp(`^\\s*${label}:\\s*(${values})\\s*$`, 'gm'))].map((m) => m[1]));
  if (found.size > 1) throw new Error(`conflicting ${label} lines: ${[...found].join(', ')}`);
  return [...found][0];
}

export function parseVerdict(markdown: string): 'PASS' | 'CHANGES' {
  const verdict = singleOutcome(markdown, 'VERDICT', 'PASS|CHANGES');
  if (!verdict) throw new Error('review is missing a VERDICT: PASS|CHANGES line');
  return verdict as 'PASS' | 'CHANGES';
}

export function parseDecision(markdown: string): { decision: 'APPROVE' | 'ESCALATE'; question?: string } {
  const decision = singleOutcome(markdown, 'DECISION', 'APPROVE|ESCALATE') as 'APPROVE' | 'ESCALATE' | undefined;
  if (!decision) throw new Error('decision.md is missing a DECISION: APPROVE|ESCALATE line');
  if (decision === 'ESCALATE') {
    const q = markdown.match(/^\s*QUESTION:\s*(.+)$/m);
    return { decision, question: q ? q[1].trim() : markdown.trim() };
  }
  return { decision };
}

function hasImageMagic(file: string, ext: string): boolean {
  const buf = fs.readFileSync(file);
  if (ext === '.png') {
    return buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function validateTaskOutput(taskDir: string): { ok: boolean; previews: string[]; errors: string[] } {
  const errors: string[] = [];
  const notes = path.join(taskDir, 'notes.md');
  if (!fs.existsSync(notes) || fs.readFileSync(notes, 'utf8').trim().length === 0) {
    errors.push('notes.md is missing or empty');
  }
  const previewsDir = path.join(taskDir, 'previews');
  const previews: string[] = [];
  if (!fs.existsSync(previewsDir)) {
    errors.push('previews/ directory is missing');
    return { ok: false, previews, errors };
  }
  const rasterExt = new Set(['.png', '.jpg', '.jpeg', '.webp']);
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        errors.push(`symlink not allowed: ${rel}`);
      } else if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!rasterExt.has(ext)) {
          errors.push(`preview must be a raster image (png/jpg/webp): ${rel}`);
        } else if (!hasImageMagic(abs, ext)) {
          errors.push(`preview is not a valid image file: ${rel}`);
        } else {
          previews.push(rel);
        }
      }
    }
  };
  walk(previewsDir, '');
  if (previews.length === 0) errors.push('at least one raster preview is required');
  return { ok: errors.length === 0, previews, errors };
}

/** Quote untrusted text in a fence longer than any backtick run inside it, so the text cannot close the fence. */
export function fenceUntrusted(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

export function hasSummary(markdown: string): boolean {
  return /^\s*##\s+Summary\b/im.test(markdown);
}

/** Designer notes must name the editable design source and the references used. */
export function validateDesignNotes(markdown: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!markdown.trim()) return { ok: false, errors: ['notes.md is missing or empty'] };
  if (!hasSummary(markdown)) errors.push('notes.md must start with "## Summary"');
  if (!/(source\s*(link|path)?\s*:|https?:\/\/|pen\.dev|figma\.com)/i.test(markdown)) {
    errors.push('notes.md must include the design source link or local source path');
  }
  if (!/references?\s+used\s*:/i.test(markdown)) {
    errors.push('notes.md must include a "References used:" section (or "References used: none")');
  }
  return { ok: errors.length === 0, errors };
}
