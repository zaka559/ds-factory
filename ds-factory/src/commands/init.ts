import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, writeFileAtomic } from '../core/fs.js';
import { BRIEFS_REL, CONFIG_REL, DESIGNS_REL, REFERENCES_REL, RULES_REL, configPath, loadConfig } from '../core/config.js';
import { branchExists, currentBranch, git, gitIdentity, hasHead, isGitRepo, repoRootOf, setPlaceholderAuthor } from '../core/git.js';
import { ensureLabels, githubProblems, NEEDS_AUTHOR } from '../sources/github.js';
import type { ProjectSection } from '../core/types.js';

interface InitOptions {
  new?: boolean;
  stack?: string;
  delivery?: 'auto' | 'github' | 'local';
  base?: string;
  nonInteractive?: boolean;
}

interface InitResult {
  repoRoot: string;
  configCreated: boolean;
  referencesCreated: boolean;
  briefsCreated: boolean;
  gitignoreUpdated: string[];
  committed: boolean;
  labels: boolean;
  notes: string[];
}

const GITIGNORE_ENTRIES = ['/.ds-factory/jobs/', '/.ds-factory/worktrees/', '/node_modules/', '/docs/handoff-current.md'];

export const REFERENCES_README = `# ds-factory references (mood board)

This folder is user-managed and read-only for agents.

Suggested structure:
- brand/        (logo, brand guide, colors, typography)
- inspiration/  (screenshots, competitor refs, UI examples)
- exports/      (Figma/Pen exports, PDFs)
- notes.md      (links and notes)

Rules:
- Put logo/brand assets and design references here before running jobs.
- The planner/designer read these files as inspiration and record what they used.
- ds-factory hashes this folder before/after every agent run. If it changes during a run, the job stops in \`needs-human\`.
- Do not put secrets or credentials here.
`;

export const BRIEFS_README = `# Briefs

Put human-written job briefs here (Markdown).

Example:
- docs/briefs/landing-page.md

Create a job with:
\`npx ds-factory brief docs/briefs/landing-page.md\`
`;

export const DESIGNS_README = `# Designs

Human-facing design exports/links (optional).

Runtime/approval design artifacts live in:
- .ds-factory/jobs/<job-id>/design/T*/notes.md
- .ds-factory/jobs/<job-id>/design/T*/previews/
- .ds-factory/jobs/<job-id>/design/T*/ (source files such as .pen)

Recommended:
- Figma: keep editable in Figma, put link in notes.md, export previews.
- Pen.dev/.pen: keep editable .pen in the job design task folder; optionally copy exports here.
`;

export const RULES_TEMPLATE = `# Project Rules

## Must follow
- Responses/artifacts short and direct. No filler. Token discipline.
- Work only in requested scope.
- Do not write \`docs/references/**\` or \`.ds-factory/config.yaml\`.

## Coding conventions
- Project type: <fill e.g. website, web app, mobile app, desktop app>
- Platforms: <fill e.g. responsive web, iOS, Android>
- Frontend tech stack: <fill e.g. TypeScript, React, Vite>
- Styling/UI: <fill e.g. Tailwind, shadcn/ui, tokens>
- File/folder naming: <fill>
- Component/module patterns: <fill>
- State/data fetching: <fill>
- Routing: <fill>
- Error/loading/empty handling: <fill>
- Testing required: <fill>
- Lint/format/typecheck commands: <fill>

## May ignore
- <fill>

## Out of scope
- <fill>

## Future rules
- <!-- Add new rules here. Keep each rule short and testable. -->
`;

export const AGENTS_TEMPLATE = `# AGENTS.md

## Communication
- Short, direct answers. No filler, no long recaps.
- State result first, then key evidence/next step.

## Project
- Read \`docs/rules.md\` before design/build work.
- Runtime state: \`.ds-factory/\`. Human docs/refs: \`docs/\`.
- Do not write \`docs/references/**\` or \`.ds-factory/config.yaml\`.

## Coding conventions
- Follow \`docs/rules.md\` (source of truth for project conventions).
- Add project-specific agent/workflow rules here when needed.

## Quality
- Run relevant checks before claiming done.
- Keep diffs small and in scope.
`;

export const CLAUDE_TEMPLATE = `Read AGENTS.md and docs/rules.md before working.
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
    notes.push(`No package.json found at the repo root; edit project.root/setup/checks/dev in ${CONFIG_REL}.`);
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
  lines.push('# mode: session (default) waits for you to produce the artifact in your active OpenCode session; mode: cli spawns the harness CLI.');
  lines.push('# models map aliases (fast/smart/vision or any name you use in roles) to real model ids.');
  lines.push('default_harness: opencode');
  lines.push('harnesses:');
  lines.push('  opencode:');
  lines.push('    command: opencode');
  lines.push('    mode: session');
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
  lines.push('# delivery: auto | github | local. local needs no GitHub account or git identity.');
  lines.push('# github needs your git user.name/user.email, an origin remote and gh auth. auto = github when those are ready, else local.');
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

function askYesNo(question: string): boolean {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  // Simple synchronous prompt via readline is awkward here; keep non-blocking default.
  // Non-interactive environments get printed guidance instead.
  fs.writeFileSync(process.stdout.fd, `${question} [y/N] `);
  try {
    const buf = Buffer.alloc(16);
    const bytes = fs.readSync(0, buf, 0, 16, null);
    const ans = buf.toString('utf8', 0, bytes).trim().toLowerCase();
    return ans === 'y' || ans === 'yes';
  } catch {
    return false;
  }
}

/** An existing config is never overwritten, so its delivery setting wins over the option. */
function configuredDelivery(repoRoot: string): 'auto' | 'github' | 'local' | undefined {
  try {
    return loadConfig(repoRoot).delivery;
  } catch {
    return undefined;
  }
}

export function initProject(cwd: string, opts: InitOptions = {}): InitResult {
  if (opts.new && opts.stack && opts.stack !== 'vite-react-ts') {
    throw new Error(`Unsupported --stack "${opts.stack}". Supported preset: vite-react-ts.`);
  }
  if (opts.delivery !== undefined && !['auto', 'github', 'local'].includes(opts.delivery)) throw new Error('delivery must be auto, github or local');
  const requestedBase = opts.base === undefined ? undefined : opts.base.trim();
  if (opts.base !== undefined && (!requestedBase || /\s/.test(requestedBase))) {
    throw new Error('--base must be a branch name without whitespace');
  }
  const explicitBase = requestedBase && requestedBase !== 'auto' ? requestedBase : undefined;

  const abs = path.resolve(cwd);
  ensureDir(abs);
  const notes: string[] = [];

  // GitHub commits must carry the user's own name. Checked before anything is written.
  const existingRoot = isGitRepo(abs) ? repoRootOf(abs) : abs;
  const delivery = configuredDelivery(existingRoot) ?? opts.delivery ?? 'local';
  if (delivery === 'github' && gitIdentity(existingRoot) !== 'set') {
    const gitInit = isGitRepo(abs) ? '' : ' In a new folder, run "git init -b main" first.';
    throw new Error(`GitHub delivery needs ${NEEDS_AUTHOR}.${gitInit} Then rerun "ds-factory init", or use "--delivery local".`);
  }
  if (opts.delivery && opts.delivery !== delivery) {
    notes.push(`${CONFIG_REL} says "delivery: ${delivery}"; edit it there to use "${opts.delivery}".`);
  }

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

  if (gitIdentity(repoRoot) === 'missing') {
    setPlaceholderAuthor(repoRoot);
    notes.push(
      'No git identity found, so commits in this project use the placeholder author "ds-factory". To use your own, run git config user.name and git config user.email in this folder.',
    );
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
      notes.push(`If ${CONFIG_REL} still has base_branch: "auto", set it to "${explicitBase}" so jobs use that branch.`);
    }
  } else {
    ensureDir(path.dirname(configFile));
    writeFileAtomic(configFile, renderConfig(project, delivery, explicitBase ?? 'auto'));
    configCreated = true;
  }

  const refsDir = path.join(repoRoot, REFERENCES_REL);
  ensureDir(refsDir);
  for (const sub of ['brand', 'inspiration', 'exports']) ensureDir(path.join(refsDir, sub));
  let referencesCreated = false;
  const refsReadme = path.join(refsDir, 'README.md');
  if (!fs.existsSync(refsReadme)) {
    writeFileAtomic(refsReadme, REFERENCES_README);
    referencesCreated = true;
  }
  const refsNotes = path.join(refsDir, 'notes.md');
  if (!fs.existsSync(refsNotes)) {
    writeFileAtomic(refsNotes, '# Reference notes\n\n- Add links to Figma/Pen files, brand guidelines, or inspiration here.\n');
  }

  const briefsDir = path.join(repoRoot, BRIEFS_REL);
  ensureDir(briefsDir);
  let briefsCreated = false;
  const briefsReadme = path.join(briefsDir, 'README.md');
  if (!fs.existsSync(briefsReadme)) {
    writeFileAtomic(briefsReadme, BRIEFS_README);
    briefsCreated = true;
  }

  const designsDir = path.join(repoRoot, DESIGNS_REL);
  ensureDir(designsDir);
  const designsReadme = path.join(designsDir, 'README.md');
  if (!fs.existsSync(designsReadme)) writeFileAtomic(designsReadme, DESIGNS_README);

  const rulesFile = path.join(repoRoot, RULES_REL);
  if (!fs.existsSync(rulesFile)) {
    ensureDir(path.dirname(rulesFile));
    writeFileAtomic(rulesFile, RULES_TEMPLATE);
  }
  const agentsFile = path.join(repoRoot, 'AGENTS.md');
  if (!fs.existsSync(agentsFile)) writeFileAtomic(agentsFile, AGENTS_TEMPLATE);
  const claudeFile = path.join(repoRoot, 'CLAUDE.md');
  if (!fs.existsSync(claudeFile)) writeFileAtomic(claudeFile, CLAUDE_TEMPLATE);

  const interactive = !opts.nonInteractive && Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (interactive) {
    const hasLogo = askYesNo('Do you already have a logo/brand assets to add now?');
    const hasRefs = askYesNo('Do you have design references (screenshots/Figma/Pen exports/links)?');
    if (hasLogo || hasRefs) {
      notes.push(`Add assets to ${REFERENCES_REL}/brand and references to ${REFERENCES_REL}/inspiration or ${REFERENCES_REL}/exports.`);
    } else {
      notes.push(`No references yet — add them later to ${REFERENCES_REL}/ (brand/, inspiration/, exports/).`);
    }
  } else {
    notes.push(`References: put logo/brand assets in ${REFERENCES_REL}/brand/ and design references in ${REFERENCES_REL}/inspiration/ or ${REFERENCES_REL}/exports/.`);
  }

  const gitignoreUpdated = updateGitignore(repoRoot);

  // Initial commit when needed (new projects, or an existing repo with no commits yet).
  let committed = false;
  if (opts.new || !hadHead) {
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
    notes.push(`Left changes uncommitted. Review and commit ${CONFIG_REL}, ${REFERENCES_REL}/README.md, docs/ and .gitignore yourself.`);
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
  if (delivery !== 'local') {
    const problems = githubProblems(repoRoot);
    if (problems.length === 0) {
      ensureLabels(repoRoot);
      labels = true;
      notes.push('Ensured GitHub labels: ds-factory, ds-factory:needs-info, ds-factory:needs-design, ds-factory:needs-human.');
    } else {
      notes.push(`GitHub delivery still needs ${problems.join('; ')}.`);
    }
  }

  return { repoRoot, configCreated, referencesCreated, briefsCreated, gitignoreUpdated, committed, labels, notes };
}
