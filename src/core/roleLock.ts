import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './fs.js';
import type { Role } from './types.js';

/**
 * Rules for one run of a role that is not the builder: edit only your own files, and leave the design tool to the
 * designer. They stop most mistakes early, but shell commands can get around them, so runRole still checks what changed.
 */
export interface RoleLock {
  args: string[];
  release(): void;
}

interface RoleLockInput {
  harness: string;
  mode?: 'cli' | 'session';
  role: Role;
  worktree: string;
  jobId: string;
  logDir: string;
  /** Files the role may write, relative to the job folder. */
  allowed: string[];
  extraArgs: string[];
  /** Design tool from the config: a product name or the name of an MCP server. */
  designTool: string;
  /** Steps in one conversation. At the limit OpenCode blocks all tools and asks the agent for a summary. */
  maxSteps?: number;
}

const AGENTS_REL = path.join('.opencode', 'agents');
const MARKER = 'description: ds-factory role lock (temporary)';

/** Intake runs in the main checkout, where a rule file would be a change to the person's project. */
const WITHOUT_RULES: Role[] = ['builder', 'intake'];

/** Every known design tool, because more than one may be connected. */
function designServers(designTool: string): string[] {
  const known = ['pencil', 'penpot', 'figma'];
  return known.some((name) => designTool.toLowerCase().includes(name)) || /pen\.dev/i.test(designTool) ? known : [...known, designTool];
}

const passes = (args: string[], flag: string): boolean => args.some((a) => a === flag || a.startsWith(`${flag}=`));

export function lockRole(p: RoleLockInput): RoleLock | undefined {
  if (WITHOUT_RULES.includes(p.role)) return undefined;
  // An interactive OpenCode chat has no option to choose an agent.
  if (p.mode === 'session' && !p.harness.toLowerCase().includes('claude')) return undefined;
  // Same choice as runAgent: a config may name its harness "my-claude".
  if (p.harness.toLowerCase().includes('claude')) return passes(p.extraArgs, '--settings') ? undefined : lockClaude(p);
  return passes(p.extraArgs, '--agent') ? undefined : lockOpencode(p);
}

/** The last matching rule wins, and `*` also matches `/`. Rules passed in environment variables are not applied. */
function lockOpencode(p: RoleLockInput): RoleLock | undefined {
  const name = `ds-factory-${p.role}`;
  const file = path.join(p.worktree, AGENTS_REL, `${name}.md`);
  if (fs.existsSync(file) && !isLock(file)) return undefined;
  const rule = (resource: string, effect: string): string => `  - { action: edit, resource: ${JSON.stringify(resource)}, effect: ${effect} }`;
  const allowed = p.allowed.map((rel) => rule(`*jobs/${p.jobId}/${rel.replace(/^!/, '').replace(/\*\*$/, '*')}`, rel.startsWith('!') ? 'deny' : 'allow'));
  // An MCP tool is an action of its own, named <server>_<tool>.
  const noDesign = p.role === 'designer' ? [] : designServers(p.designTool).map((name) => `  - { action: ${JSON.stringify(`${name}_*`)}, resource: "*", effect: deny }`);
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, ['---', MARKER, 'mode: primary', ...(p.maxSteps ? [`steps: ${p.maxSteps}`] : []), 'permissions:', rule('*', 'deny'), ...allowed, ...noDesign, '---', ''].join('\n'), 'utf8');
  return { args: ['--agent', name], release: () => removeLock(p.worktree, file) };
}

/** A refusal cannot have exceptions here. The job folder is outside the worktree, so it is not affected. */
function lockClaude(p: RoleLockInput): RoleLock {
  const file = path.join(p.logDir, `lock-${p.role}.json`);
  // Only the designer needs MCP tools. The other roles read files.
  const deny = ['Edit(./**)', 'NotebookEdit', ...(p.role === 'designer' ? [] : ['mcp__*'])];
  ensureDir(p.logDir);
  fs.writeFileSync(file, `${JSON.stringify({ permissions: { deny } }, null, 2)}\n`, 'utf8');
  return { args: ['--settings', file], release: () => fs.rmSync(file, { force: true }) };
}

function isLock(file: string): boolean {
  return fs.readFileSync(file, 'utf8').includes(MARKER);
}

function removeLock(worktree: string, file: string): void {
  fs.rmSync(file, { force: true });
  for (const dir of [path.join(worktree, AGENTS_REL), path.join(worktree, '.opencode')]) {
    try {
      fs.rmdirSync(dir); // only when empty
    } catch {
      return;
    }
  }
}

/** Rule files of a run that was killed. Without this the builder would commit them. */
export function removeLeftoverLocks(worktree: string): void {
  const dir = path.join(worktree, AGENTS_REL);
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (/^ds-factory-.+\.md$/.test(name) && isLock(file)) removeLock(worktree, file);
  }
}
