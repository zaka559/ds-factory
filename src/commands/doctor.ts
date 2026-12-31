import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { commandExists } from '../adapters/process.js';
import { CONFIG_REL, REFERENCES_REL, RULES_REL, loadConfig, resolveRole } from '../core/config.js';
import { currentBranch, gitIdentity, hasHead, isGitRepo, repoRootOf, resolveBaseBranch } from '../core/git.js';
import { verifySkillPins } from '../core/skills.js';
import { githubProblems } from '../sources/github.js';
import { HARNESS_LABELS, NOT_CONNECTED, designConnected } from '../setup/answers.js';
import type { HarnessDetection, HarnessName } from '../setup/types.js';
import type { ProjectConfig } from '../core/types.js';

export { commandExists };

// createRequire is needed because this package is ESM.
const require = createRequire(import.meta.url);

type DoctorStatus = 'ok' | 'warn' | 'error';

interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
}

interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

const PLACEHOLDER_RE = /provider\/(fast|smart|vision)-model|your-|replace|placeholder/i;

/** Chat mode needs no ids: the model of each chat does the work. */
export function modelIdsConfigured(config: ProjectConfig): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  for (const [name, harness] of Object.entries(config.harnesses)) {
    if (harness.mode !== 'cli') continue;
    for (const [alias, model] of Object.entries(harness.models)) {
      if (PLACEHOLDER_RE.test(model)) problems.push(`harnesses.${name}.models.${alias} is still the placeholder "${model}"`);
    }
  }
  return { ok: problems.length === 0, problems };
}

function chromiumInstalled(): { ok: boolean; detail: string } {
  try {
    const pw = require('playwright') as typeof import('playwright');
    const exe = pw.chromium.executablePath();
    if (fs.existsSync(exe)) return { ok: true, detail: exe };
    return { ok: false, detail: `Playwright Chromium is not installed (expected ${exe}). Run "npx playwright install chromium".` };
  } catch (err) {
    return { ok: false, detail: `Could not load playwright: ${(err as Error).message}` };
  }
}

const INSTALL_HELP: Record<HarnessName, string> = {
  opencode: 'https://opencode.ai/docs/',
  'claude-code': 'https://code.claude.com/docs/en/setup',
};

/** Without `harnesses` (what detection found), the vision and design tool checks are left out. */
export function runDoctor(cwd: string, harnesses: HarnessDetection[] = []): DoctorReport {
  const checks: DoctorCheck[] = [];
  const add = (name: string, status: DoctorStatus, detail: string): void => {
    checks.push({ name, status, detail });
  };

  const major = Number(process.versions.node.split('.')[0]);
  add('node', major >= 24 ? 'ok' : 'error', `Node ${process.versions.node} (requires >= 24)`);

  if (!isGitRepo(cwd)) {
    add('git-repo', 'error', 'Not inside a git repository. Run "ds-factory init".');
    add('config', 'error', 'Skipped: no git repository.');
    return { ok: false, checks: [...checks, ...staticChecks()] };
  }
  const repoRoot = repoRootOf(cwd);
  add('git-repo', 'ok', `Repository root: ${repoRoot}`);
  const identity = gitIdentity(repoRoot);
  add(
    'git-identity',
    identity === 'missing' ? 'error' : 'ok',
    identity === 'set'
      ? 'user.name and user.email are set'
      : identity === 'placeholder'
        ? 'Commits use the placeholder author "ds-factory" (local delivery only)'
        : 'No commit author. Run "ds-factory init" to add a placeholder for local delivery, or set git user.name and user.email',
  );
  add('git-head', hasHead(repoRoot) ? 'ok' : 'error', hasHead(repoRoot) ? 'Repository has at least one commit' : 'Repository has no commits yet');

  let config: ProjectConfig | undefined;
  const configFile = path.join(repoRoot, CONFIG_REL);
  if (!fs.existsSync(configFile)) {
    add('config', 'error', `${CONFIG_REL} is missing. Run "ds-factory init".`);
  } else {
    try {
      config = loadConfig(repoRoot);
      add('config', 'ok', `${CONFIG_REL} is valid`);
    } catch (err) {
      add('config', 'error', (err as Error).message);
    }
  }

  if (config) {
    try {
      const base = resolveBaseBranch(repoRoot, config);
      const current = currentBranch(repoRoot);
      const source = config.base_branch === 'auto' ? 'auto' : 'configured';
      const checkout = current === base ? '' : `; currently checked out: "${current}" (local delivery needs "${base}" checked out)`;
      add('base-branch', 'ok', `"${base}" (${source})${checkout}`);
    } catch (err) {
      add('base-branch', 'error', (err as Error).message);
    }

    const seen = new Set<string>();
    for (const [name, harness] of Object.entries(config.harnesses)) {
      if (seen.has(harness.command)) continue;
      seen.add(harness.command);
      const exists = commandExists(harness.command);
      const link = Object.hasOwn(INSTALL_HELP, name) ? INSTALL_HELP[name as HarnessName] : undefined;
      const help = link ? `. Install it: ${link}` : '';
      add(`harness:${name}`, exists ? 'ok' : 'error', `command "${harness.command}" ${exists ? 'found' : `not found in PATH${help}`}`);
    }
    const modelCheck = modelIdsConfigured(config);
    add('models', modelCheck.ok ? 'ok' : 'error', modelCheck.ok ? (Object.values(config.harnesses).some((h) => h.mode === 'cli') ? 'All harness model ids are set' : 'Chat mode: the model that you select in each chat does the work') : `${modelCheck.problems.join('; ')}. Run "npx ds-factory init --reconfigure"`);
    for (const check of designChecks(config, harnesses)) add(check.name, check.status, check.detail);

    add('references', fs.existsSync(path.join(repoRoot, REFERENCES_REL)) ? 'ok' : 'error', fs.existsSync(path.join(repoRoot, REFERENCES_REL)) ? 'docs/references exists' : 'docs/references is missing (run "ds-factory init")');
    add('rules', fs.existsSync(path.join(repoRoot, RULES_REL)) ? 'ok' : 'warn', fs.existsSync(path.join(repoRoot, RULES_REL)) ? 'docs/rules.md exists' : 'docs/rules.md is missing (run "ds-factory init" or create it)');
    add('agents-md', fs.existsSync(path.join(repoRoot, 'AGENTS.md')) ? 'ok' : 'warn', fs.existsSync(path.join(repoRoot, 'AGENTS.md')) ? 'AGENTS.md exists' : 'AGENTS.md is missing (recommended for agent sessions)');
    const oldPaths = ['ds-factory/config.yaml', 'ds-factory/jobs', 'ds-factory/references', '.worktrees'].filter((p) => fs.existsSync(path.join(repoRoot, p)));
    add('layout', oldPaths.length === 0 ? 'ok' : 'warn', oldPaths.length === 0 ? 'New layout (.ds-factory/ + docs/)' : `Old layout paths found: ${oldPaths.join(', ')}. Run "ds-factory migrate-layout".`);

    const commandCount = config.project.setup.length + config.project.checks.length;
    add('project-commands', 'ok', `setup: ${config.project.setup.length}, checks: ${config.project.checks.length}${config.project.dev ? ', dev configured' : ', dev not configured (browser smoke skipped)'}`);
    if (commandCount === 0) add('project-commands-info', 'warn', 'No setup or check commands configured');

    if (config.delivery === 'local') {
      add('github', 'ok', 'delivery: local (GitHub not required)');
    } else {
      const problems = githubProblems(repoRoot);
      const ready = problems.length === 0;
      const detail = ready ? 'commit author, origin remote and gh auth are ready' : `GitHub delivery needs ${problems.join('; ')}`;
      add('github', config.delivery === 'github' ? (ready ? 'ok' : 'error') : ready ? 'ok' : 'warn', config.delivery === 'auto' && !ready ? `${detail}; auto delivery will use local` : detail);
    }
  }

  const chromium = chromiumInstalled();
  add('playwright-chromium', chromium.ok ? 'ok' : 'error', chromium.detail);

  const pins = verifySkillPins();
  add('skills', pins.ok ? 'ok' : 'error', pins.ok ? 'All pinned skills match skills.lock.json' : pins.errors.join('; '));

  return { ok: checks.every((c) => c.status !== 'error'), checks };
}

/** In chat mode the person's own chat decides the model, so only the design tool is checked. Missing data is not a problem. */
function designChecks(config: ProjectConfig, harnesses: HarnessDetection[]): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const blind: string[] = [];
  for (const role of ['designer', 'reviewer-design'] as const) {
    const { harnessName, mode, modelId } = resolveRole(config, role);
    const model = harnesses.find((h) => h.name === harnessName)?.models.find((m) => m.id === modelId);
    if (mode === 'cli' && model?.vision === false) blind.push(`${role} uses ${modelId}`);
  }
  if (blind.length > 0) {
    const detail = `These roles look at images, but their model accepts text only: ${blind.join('; ')}. Run "npx ds-factory init --reconfigure"`;
    checks.push({ name: 'vision-models', status: 'warn', detail });
  }
  const designer = resolveRole(config, 'designer');
  const harness = harnesses.find((h) => h.name === designer.harnessName);
  const connected = harness && !designer.sessionCommand ? designConnected(config.design.tool, harness.mcp) : undefined;
  if (harness && connected !== undefined) {
    const where = `in ${HARNESS_LABELS[harness.name]}`;
    checks.push(
      connected
        ? { name: 'design-tool', status: 'ok', detail: `${config.design.tool} is connected ${where}` }
        : { name: 'design-tool', status: 'warn', detail: `${config.design.tool} is not connected ${where}. Add its MCP server there. ${NOT_CONNECTED}` },
    );
  }
  return checks;
}

function staticChecks(): DoctorCheck[] {
  const pins = verifySkillPins();
  const chromium = chromiumInstalled();
  return [
    { name: 'playwright-chromium', status: chromium.ok ? 'ok' : 'error', detail: chromium.detail },
    { name: 'skills', status: pins.ok ? 'ok' : 'error', detail: pins.ok ? 'All pinned skills match skills.lock.json' : pins.errors.join('; ') },
  ];
}
