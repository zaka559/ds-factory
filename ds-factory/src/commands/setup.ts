import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_REL, RULES_REL, configPath } from '../core/config.js';
import { gitIdentity, isGitRepo, repoRootOf } from '../core/git.js';
import { githubProblems } from '../sources/github.js';
import { describeDetection, recommendedAnswers, summarizeAnswers } from '../setup/answers.js';
import { detectSetup } from '../setup/detect.js';
import { isModelId } from '../setup/models.js';
import type { Detection, SetupAnswers, SetupFlags } from '../setup/types.js';
import { clackPrompter, runWizard, type Prompter } from '../setup/wizard.js';
import { runDoctor } from './doctor.js';
import { baseProblem, checkInitOptions, initProject, newProjectPreset, type InitOptions } from './init.js';

export const INIT_USAGE = `Usage: ds-factory init [--new] [--yes] [--stack vite-react-ts] [--delivery local|github|auto] [--base <branch>]
       [--harness opencode|claude-code] [--mode cli|session] [--design-tool <name>]
       [--model-fast <id>] [--model-smart <id>] [--model-vision <id>]`;

export const INIT_VALUE_FLAGS = new Set([
  '--stack',
  '--delivery',
  '--base',
  '--harness',
  '--mode',
  '--design-tool',
  '--model-fast',
  '--model-smart',
  '--model-vision',
]);
const INIT_SWITCHES = new Set(['--new', '--yes']);

export interface SetupDeps {
  detect?: (cwd: string) => Promise<Detection>;
  /** When set, counts as an interactive terminal. */
  prompter?: Prompter;
}

type Flags = Record<string, string | true>;
type Out = (line: string) => void;

function readSetupFlags(flags: Flags): SetupFlags {
  const unknown = Object.keys(flags).find((name) => !INIT_VALUE_FLAGS.has(name) && !INIT_SWITCHES.has(name));
  if (unknown) throw new Error(`Unknown flag ${unknown}. Run "ds-factory init --help".`);
  const text = (name: string): string | undefined => {
    const value = flags[name];
    return typeof value === 'string' ? value.trim() : undefined;
  };
  const oneOf = <T extends string>(name: string, allowed: T[]): T | undefined => {
    const value = text(name);
    if (value === undefined) return undefined;
    if (allowed.includes(value as T)) return value as T;
    const listed = `${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1)}`;
    throw new Error(`${name} must be ${listed}`);
  };
  const modelId = (name: string): string | undefined => {
    const value = text(name);
    if (value !== undefined && !isModelId(value)) throw new Error(`${name} must be a model id: letters, digits and . _ : / @ # - only`);
    return value;
  };
  const designTool = text('--design-tool');
  if (designTool === '') throw new Error('--design-tool needs a name');
  const parsed: SetupFlags = {
    harness: oneOf('--harness', ['opencode', 'claude-code']),
    mode: oneOf('--mode', ['cli', 'session']),
    modelFast: modelId('--model-fast'),
    modelSmart: modelId('--model-smart'),
    modelVision: modelId('--model-vision'),
    designTool,
    delivery: oneOf('--delivery', ['auto', 'github', 'local']),
    base: text('--base'),
  };
  return Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined));
}

function interactivePrompter(flags: Flags, deps: SetupDeps): Prompter | undefined {
  if (flags['--yes']) return undefined;
  if (deps.prompter) return deps.prompter;
  return process.stdin.isTTY && process.stdout.isTTY ? clackPrompter() : undefined;
}

function sayWhoRuns(answers: SetupAnswers, out: Out): void {
  if (answers.mode !== 'cli') return;
  const models = [...new Set(answers.harnesses.flatMap((h) => Object.values(h.models)))];
  out(`Agents will run unattended, as your user account, with: ${models.join(', ')}`);
  out('To run them in your own chat instead, use --mode session.');
}

export async function runInit(cwd: string, flags: Flags, out: Out, deps: SetupDeps = {}): Promise<number> {
  const setupFlags = readSetupFlags(flags);
  const root = isGitRepo(cwd) ? repoRootOf(cwd) : cwd;
  const options: InitOptions = {
    new: flags['--new'] === true,
    ...(typeof flags['--stack'] === 'string' ? { stack: flags['--stack'] } : {}),
    ...(setupFlags.delivery ? { delivery: setupFlags.delivery } : {}),
    ...(setupFlags.base !== undefined ? { base: setupFlags.base } : {}),
  };
  checkInitOptions(root, options);

  if (fs.existsSync(configPath(root))) {
    writeProject(cwd, options, out);
    out(`To change the settings in ${CONFIG_REL}, run: npx ds-factory init --reconfigure`);
    return 0;
  }

  const detection = await (deps.detect ?? detectSetup)(root);
  if (options.new) {
    detection.project = newProjectPreset();
    detection.rules = { type: 'Web app', platforms: 'Responsive web', stack: 'TypeScript, React, Vite' };
    detection.notes = [];
  }
  out('Found:');
  for (const line of [...describeDetection(detection), ...detection.notes]) out(`  - ${line}`);

  const recommended = recommendedAnswers(detection, setupFlags);
  let answers = recommended.answers;
  const prompter = interactivePrompter(flags, deps);
  if (prompter) {
    const chosen = await runWizard(
      {
        detection,
        flags: setupFlags,
        initial: answers,
        askRules: !fs.existsSync(path.join(root, RULES_REL)),
        gitAuthorSet: gitIdentity(root) === 'set',
        githubProblems: () => githubProblems(root),
        validateBase: (name) => baseProblem(root, name),
        reviewText: summarizeAnswers,
      },
      prompter,
    );
    if (!chosen) {
      out('Nothing was written.');
      return 1;
    }
    answers = chosen;
  } else {
    for (const warning of recommended.warnings) out(`  ! ${warning}`);
    sayWhoRuns(answers, out);
  }

  writeProject(cwd, { ...options, delivery: answers.delivery, base: answers.baseBranch, answers }, out);
  reportDoctor(cwd, out);
  out('Next: npx ds-factory brief <file>');
  return 0;
}

function writeProject(cwd: string, options: InitOptions, out: Out): void {
  const result = initProject(cwd, options);
  out(`ds-factory initialized in ${result.repoRoot}`);
  out(`  config: ${result.configCreated ? 'created .ds-factory/config.yaml' : '.ds-factory/config.yaml kept'}`);
  out(`  references: ${result.referencesCreated ? 'created docs/references/README.md' : 'docs/references/README.md kept'}`);
  out(`  briefs: ${result.briefsCreated ? 'created docs/briefs/' : 'docs/briefs/ kept'}`);
  out(`  .gitignore: ${result.gitignoreUpdated.length ? `added ${result.gitignoreUpdated.join(', ')}` : 'already up to date'}`);
  out(`  git: ${result.committed ? 'initial commit created' : 'no commit created'}`);
  if (result.labels) out('  GitHub labels: ready');
  for (const note of result.notes) out(`  - ${note}`);
}

/** The files are written either way, so problems are listed but do not fail init. */
function reportDoctor(cwd: string, out: Out): void {
  const problems = runDoctor(cwd).checks.filter((c) => c.status !== 'ok');
  if (problems.length === 0) out('Doctor: OK');
  else out('Fix these before the first run ("npx ds-factory doctor" checks again):');
  for (const c of problems) out(`[${c.status.toUpperCase().padEnd(5)}] ${c.name}: ${c.detail}`);
}
