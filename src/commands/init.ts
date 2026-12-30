import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, writeFileAtomic } from '../core/fs.js';
import { CONFIG_REL, REFERENCES_REL, configPath } from '../core/config.js';
import { branchExists, currentBranch, git, gitUserConfigured, hasHead, isGitRepo, repoRootOf } from '../core/git.js';
import { githubReady, ensureLabels } from '../sources/github.js';
import type { ProjectSection } from '../core/types.js';

interface InitOptions {
  new?: boolean;
  stack?: string;
  delivery?: 'auto' | 'github' | 'local';
  base?: string;
}

interface InitResult {
  repoRoot: string;
  configCreated: boolean;
  referencesCreated: boolean;
  gitignoreUpdated: string[];
  committed: boolean;
  labels: boolean;
  notes: string[];
}

const GITIGNORE_ENTRIES = ['/ds-factory/jobs/', '/.worktrees/', '/node_modules/'];

export const REFERENCES_README = `# ds-factory references (mood board)

This folder is the ds-factory mood board. It is **user-managed and read-only for agents**.

- Drop images (png, jpg, jpeg, webp, gif, svg), PDFs, and md/txt notes or link lists here.
- Subfolders are allowed (for example \`brand/\`, \`competitors/\`, \`screens/\`).
- The planner and designer read these files as inspiration. The designer records which ones it used in \`notes.md\`.
- The ds-factory hashes this folder before and after every agent run. If anything here changes during a run, the job stops in \`needs-human\`. Restore the folder and run \`ds-factory retry <job>\`.
- Do not put secrets or credentials here. Files here are copied into the git worktree and read by agents.
`;

function yamlStr(value: string): string {
  return JSON.stringify(value);
}

function yamlList(items: string[]): string {
  return `[${items.map(yamlStr).join(', ')}]`;
}

function detectPackageManager(cwd: string): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(cwd, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(cwd, 'bun.lockb')) || fs.existsSync(path.join(cwd, 'bun.lock'))) return 'bun';
  return 'npm';
}

function detectProject(cwd: string): { project: ProjectSection; notes: string[] } {
  const notes: string[] = [];
  const pkgFile = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgFile)) {
    notes.push('No package.json found at the repo root; edit project.root/setup/checks/dev in ds-factory/config.yaml.');
    return { project: { root: '.', setup: [], checks: [] }, notes };
  }
  let pkg: { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  } catch (err) {
    notes.push(`package.json could not be parsed (${(err as Error).message}); edit project commands manually.`);
    return { project: { root: '.', setup: [], checks: [] }, notes };
  }
  const pm = detectPackageManager(cwd);
  const hasLock = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'].some((f) => fs.existsSync(path.join(cwd, f)));
  const setup = pm === 'npm' && fs.existsSync(path.join(cwd, 'package-lock.json')) ? ['npm ci'] : [`${pm} install`];
  const scripts = pkg.scripts ?? {};
  const runScript = (name: string): string => (pm === 'npm' || pm === 'pnpm' || pm === 'bun' ? `${pm} run ${name}` : `yarn ${name}`);
  const checks: string[] = [];
  for (const name of ['lint', 'typecheck', 'test', 'build']) {
    if (scripts[name]) checks.push(runScript(name));
  }
  const project: ProjectSection = { root: '.', setup, checks };
  if (scripts.dev) {
    const devArgs = pm === 'yarn' ? `yarn dev --port {port}` : `${pm} run dev -- --port {port}`;
    project.dev = { command: devArgs, url: 'http://127.0.0.1:{port}' };
  } else {
    notes.push('No "dev" script found; browser smoke is skipped until project.dev is configured.');
  }
  if (!hasLock && pm === 'npm') notes.push('No lockfile found; setup uses "npm install".');
  notes.push(`Detected package manager: ${pm}.`);
  return { project, notes };
}

function newProjectPreset(): ProjectSection {
  return {
    root: '.',
    setup: ['npm install'],
    checks: ['npm run lint', 'npm run build'],
    dev: { command: 'npm run dev -- --port {port}', url: 'http://127.0.0.1:{port}' },
  };
}

export function renderConfig(project: ProjectSection, delivery: 'auto' | 'github' | 'local', baseBranch = 'auto'): string {
  const lines: string[] = [];
  lines.push('# ds-factory configuration. This file is protected: agents may not modify it.');
  lines.push('# Docs: see the package README (config reference).');
  lines.push('project:');
  lines.push(`  root: ${yamlStr(project.root)}`);
  lines.push(`  setup: ${yamlList(project.setup)}`);
  lines.push(`  checks: ${yamlList(project.checks)}`);
  if (project.dev) {
    lines.push('  dev:');
    lines.push(`    command: ${yamlStr(project.dev.command)}   # must contain {port}`);
    lines.push(`    url: ${yamlStr(project.dev.url)}           # must contain {port}; public routes only`);
  } else {
    lines.push('  # dev:');
    lines.push('  #   command: "npm run dev -- --port {port}"');
    lines.push('  #   url: "http://127.0.0.1:{port}"');
  }
  lines.push('');
  lines.push('design:');
  lines.push('  tool: "pen.dev"');
  lines.push('  notes: "Use the design tool MCP configured in your harness. Export raster PNG/JPG/WebP previews and put the editable source link in notes.md."');
  lines.push('');
  lines.push(`base_branch: ${yamlStr(baseBranch)}   # jobs start from and deliver to this branch; "auto" = origin HEAD, else main/master`);
  lines.push('');
  lines.push('# Harnesses: the CLI command is run in headless mode by the adapter.');
  lines.push('# opencode -> `opencode run --format json --auto --model <id> ...`');
  lines.push('# claude-code -> `claude -p --output-format json --model <id>` (session resume uses --resume)');
  lines.push('# mode: cli (default) spawns harness CLI; mode: session waits for you to write the artifact in your active OpenCode session.');
  lines.push('# models map aliases (fast/smart/vision or any name you use in roles) to real model ids.');
  lines.push('default_harness: opencode');
  lines.push('harnesses:');
  lines.push('  opencode:');
  lines.push('    command: opencode');
  lines.push('    models:');
  lines.push('      fast: "provider/fast-model"   # REPLACE with a real OpenCode model id');
  lines.push('      smart: "provider/smart-model" # REPLACE; designer and reviewer-design need vision');
  lines.push('  claude-code:');
  lines.push('    command: claude');
  lines.push('    models:');
  lines.push('      fast: haiku');
  lines.push('      smart: opus');
  lines.push('    # extra_args: []');
  lines.push('');
  lines.push('# Roles may override the harness: `planner: { model: smart, harness: claude-code }`.');
  lines.push('roles:');
  lines.push('  intake: { model: fast }');
  lines.push('  planner: { model: smart }');
  lines.push('  designer: { model: smart }');
  lines.push('  spec-writer: { model: smart }');
  lines.push('  builder: { model: smart }');
  lines.push('  reviewer-code: { model: smart }');
  lines.push('  reviewer-design: { model: smart }');
  lines.push('  approver: { model: smart }');
  lines.push('');
  lines.push('# delivery: auto | github | local. auto = GitHub when origin remote + gh auth work, else local.');
  lines.push(`delivery: ${delivery}`);
  lines.push('merge_method: squash # squash | merge | rebase (GitHub delivery only)');
  lines.push('max_rounds: 3 # shared build+review round budget; gate fail or review CHANGES consumes a round');
  lines.push('');
  return lines.join('\n');
}

function updateGitignore(cwd: string): string[] {
  const file = path.join(cwd, '.gitignore');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = existing.split(/\r?\n/);
  const added: string[] = [];
  for (const entry of GITIGNORE_ENTRIES) {
    const equivalents = entry === '/node_modules/' ? ['/node_modules/', '/node_modules', 'node_modules/', 'node_modules'] : [entry];
    if (!lines.some((l) => equivalents.includes(l.trim()))) added.push(entry);
  }
  if (added.length > 0) {
    const sep = existing && !existing.endsWith('\n') ? '\n' : '';
    const block = `${existing ? existing + sep : ''}${existing ? '' : '# ds-factory runtime state and dependencies\n'}${added.join('\n')}\n`;
    fs.writeFileSync(file, block, 'utf8');
  }
  return added;
}

export function initProject(cwd: string, opts: InitOptions = {}): InitResult {
  if (opts.new && opts.stack && opts.stack !== 'vite-react-ts') {
    throw new Error(`Unsupported --stack "${opts.stack}". Supported preset: vite-react-ts.`);
  }
  const delivery = opts.delivery ?? 'auto';
  if (!['auto', 'github', 'local'].includes(delivery)) throw new Error('delivery must be auto, github or local');
  const requestedBase = opts.base === undefined ? undefined : opts.base.trim();
  if (opts.base !== undefined && (!requestedBase || /\s/.test(requestedBase))) {
    throw new Error('--base must be a branch name without whitespace');
  }
  const explicitBase = requestedBase && requestedBase !== 'auto' ? requestedBase : undefined;

  const abs = path.resolve(cwd);
  ensureDir(abs);
  const notes: string[] = [];

  // Git repo.
  let createdRepo = false;
  if (!isGitRepo(abs)) {
    git(abs, ['init', '-b', 'main']);
    createdRepo = true;
    notes.push('Initialized git repository on "main".');
  }
  const repoRoot = createdRepo ? abs : repoRootOf(abs);
  const hadHead = hasHead(repoRoot);
  const canCreateBase = createdRepo || !hadHead;

  // Existing repo with an explicit base: validate and switch before writing anything.
  if (explicitBase && !canCreateBase) {
    if (!branchExists(repoRoot, explicitBase)) {
      throw new Error(
        `Base branch "${explicitBase}" does not exist in this repository. Create it first (for example "git switch -c ${explicitBase}") or choose an existing branch.`,
      );
    }
    if (currentBranch(repoRoot) !== explicitBase) {
      git(repoRoot, ['switch', explicitBase]);
      notes.push(`Switched to base branch "${explicitBase}".`);
    }
  }

  // Project detection / preset.
  let project: ProjectSection;
  if (opts.new) {
    project = newProjectPreset();
    notes.push('Using the vite-react-ts preset. The builder scaffolds the Vite + React + TypeScript app after design approvals.');
  } else {
    const detected = detectProject(repoRoot);
    project = detected.project;
    notes.push(...detected.notes);
  }

  // Write files only when missing; never overwrite.
  const configFile = configPath(repoRoot);
  let configCreated = false;
  if (fs.existsSync(configFile)) {
    notes.push(`${CONFIG_REL} already exists; left untouched.`);
    if (explicitBase) {
      notes.push(`If ds-factory/config.yaml still has base_branch: "auto", set it to "${explicitBase}" so jobs use that branch.`);
    }
  } else {
    ensureDir(path.dirname(configFile));
    writeFileAtomic(configFile, renderConfig(project, delivery, explicitBase ?? 'auto'));
    configCreated = true;
  }

  const refsDir = path.join(repoRoot, REFERENCES_REL);
  ensureDir(refsDir);
  let referencesCreated = false;
  const refsReadme = path.join(refsDir, 'README.md');
  if (!fs.existsSync(refsReadme)) {
    writeFileAtomic(refsReadme, REFERENCES_README);
    referencesCreated = true;
  }

  const gitignoreUpdated = updateGitignore(repoRoot);

  // Initial commit when needed (new projects, or an existing repo with no commits yet).
  let committed = false;
  if (opts.new || !hadHead) {
    if (!gitUserConfigured(repoRoot)) {
      throw new Error(
        'Git user.name and user.email are not configured. Set them with "git config user.name ..." and "git config user.email ...", then rerun "ds-factory init".',
      );
    }
    git(repoRoot, ['add', '-A']);
    const staged = git(repoRoot, ['diff', '--cached', '--quiet'], { allowFail: true }).status;
    if (staged !== 0) {
      git(repoRoot, ['commit', '-m', 'chore: initialize ds-factory']);
      committed = true;
      notes.push('Created initial commit.');
    } else {
      notes.push('Nothing new to commit.');
    }
  } else {
    notes.push('Left changes uncommitted. Review and commit ds-factory/config.yaml, ds-factory/references/README.md and .gitignore yourself.');
  }

  // New repo (or one without commits yet) with an explicit base: branch off the initial commit.
  if (explicitBase && canCreateBase) {
    const from = currentBranch(repoRoot);
    if (from !== explicitBase) {
      git(repoRoot, ['switch', '-c', explicitBase]);
      notes.push(`Created and checked out base branch "${explicitBase}" from "${from}".`);
    }
  }

  let labels = false;
  if (delivery !== 'local' && githubReady(repoRoot)) {
    ensureLabels(repoRoot);
    labels = true;
    notes.push('Ensured GitHub labels: ds-factory, ds-factory:needs-info, ds-factory:needs-design, ds-factory:needs-human.');
  }

  return { repoRoot, configCreated, referencesCreated, gitignoreUpdated, committed, labels, notes };
}
