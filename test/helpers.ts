import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = path.resolve(fileURLToPath(new URL('./fixtures', import.meta.url)));
const FAKE_HARNESS = path.join(FIXTURES_DIR, 'fake-harness.mjs');
const FAKE_GH = path.join(FIXTURES_DIR, 'fake-gh.mjs');
const FAKE_DS_DESIGNER = path.join(FIXTURES_DIR, 'fake-ds-designer.mjs');

export function run(cmd: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, env: env ?? process.env });
  return { status: res.status ?? 1, stdout: (res.stdout ?? '').toString(), stderr: (res.stderr ?? '').toString() };
}

export function gitRun(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  return run('git', args, cwd);
}

export function gitOk(cwd: string, args: string[]): string {
  const res = gitRun(cwd, args);
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

export function initGit(dir: string, branch = 'main'): void {
  fs.mkdirSync(dir, { recursive: true });
  const res = gitRun(dir, ['init', '-b', branch]);
  if (res.status !== 0) {
    // Older git without -b.
    gitOk(dir, ['init']);
    gitOk(dir, ['checkout', '-b', branch]);
  }
  gitOk(dir, ['config', 'user.name', 'ds-factory Test']);
  gitOk(dir, ['config', 'user.email', 'ds-factory-test@example.com']);
  gitOk(dir, ['config', 'commit.gpgsign', 'false']);
}

export function commitAll(dir: string, message: string): string {
  gitOk(dir, ['add', '-A']);
  const res = gitRun(dir, ['commit', '-m', message]);
  if (res.status !== 0 && !/nothing to commit/i.test(res.stdout + res.stderr)) {
    throw new Error(`git commit failed: ${res.stderr || res.stdout}`);
  }
  return gitOk(dir, ['rev-parse', 'HEAD']);
}

export interface TestEnv {
  root: string;
  repo: string;
  controlDir: string;
  ghDir: string;
  binDir: string;
  run<T>(fn: () => Promise<T> | T): Promise<T>;
  writeControl(control: Record<string, unknown>): void;
  updateControl(patch: Record<string, unknown>): void;
  readControl(): Record<string, unknown>;
  invocations(): Array<Record<string, unknown>>;
  ghState(): Record<string, unknown>;
  writeGhState(state: Record<string, unknown>): void;
  cleanup(): void;
}

export function createTestEnv(prefix = 'ds-factory-test-'): TestEnv {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const controlDir = path.join(root, 'control');
  const ghDir = path.join(root, 'gh');
  const binDir = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(controlDir, { recursive: true });
  fs.mkdirSync(ghDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(controlDir, 'control.json'), '{}\n');
  const gitConfigGlobal = path.join(root, 'gitconfig');
  fs.writeFileSync(
    gitConfigGlobal,
    '[user]\n\tname = ds-factory Test\n\temail = ds-factory-test@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n',
  );

  for (const [name, script] of [['gh', FAKE_GH], ['ds-designer', FAKE_DS_DESIGNER]]) {
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(binDir, `${name}.cmd`), `@echo off\r\nnode "${script}" %*\r\n`);
    } else {
      const shPath = path.join(binDir, name);
      fs.writeFileSync(shPath, `#!/bin/sh\nexec node "${script}" "$@"\n`);
      fs.chmodSync(shPath, 0o755);
    }
  }

  const env: TestEnv = {
    root,
    repo,
    controlDir,
    ghDir,
    binDir,
    async run<T>(fn: () => Promise<T> | T): Promise<T> {
      const prev = {
        ctrl: process.env.FAKE_FACTORY_DIR,
        gh: process.env.FAKE_GH_DIR,
        path: process.env.PATH,
        gitconfig: process.env.GIT_CONFIG_GLOBAL,
      };
      process.env.FAKE_FACTORY_DIR = controlDir;
      process.env.FAKE_GH_DIR = ghDir;
      process.env.GIT_CONFIG_GLOBAL = gitConfigGlobal;
      process.env.PATH = `${binDir}${path.delimiter}${prev.path ?? ''}`;
      try {
        return await fn();
      } finally {
        if (prev.ctrl === undefined) delete process.env.FAKE_FACTORY_DIR;
        else process.env.FAKE_FACTORY_DIR = prev.ctrl;
        if (prev.gh === undefined) delete process.env.FAKE_GH_DIR;
        else process.env.FAKE_GH_DIR = prev.gh;
        if (prev.path === undefined) delete process.env.PATH;
        else process.env.PATH = prev.path;
        if (prev.gitconfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
        else process.env.GIT_CONFIG_GLOBAL = prev.gitconfig;
      }
    },
    writeControl(control: Record<string, unknown>): void {
      fs.writeFileSync(path.join(controlDir, 'control.json'), `${JSON.stringify(control, null, 2)}\n`);
    },
    updateControl(patch: Record<string, unknown>): void {
      let current: Record<string, unknown> = {};
      const file = path.join(controlDir, 'control.json');
      if (fs.existsSync(file)) {
        try {
          current = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        } catch {
          current = {};
        }
      }
      fs.writeFileSync(file, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`);
    },
    readControl(): Record<string, unknown> {
      return JSON.parse(fs.readFileSync(path.join(controlDir, 'control.json'), 'utf8')) as Record<string, unknown>;
    },
    invocations(): Array<Record<string, unknown>> {
      const file = path.join(controlDir, 'invocations.jsonl');
      if (!fs.existsSync(file)) return [];
      return fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    ghState(): Record<string, unknown> {
      const file = path.join(ghDir, 'state.json');
      if (!fs.existsSync(file)) return {};
      return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    },
    writeGhState(state: Record<string, unknown>): void {
      fs.writeFileSync(path.join(ghDir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
    },
    cleanup(): void {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        /* Windows file locks: best effort */
      }
    },
  };
  return env;
}

interface FixtureRepoOptions {
  finalLook?: boolean;
  /** Keep the default number of critic rounds. */
  critic?: boolean;
  /** Three rough directions before the design of a new look. */
  directions?: boolean;
  delivery?: 'auto' | 'github' | 'local';
  maxRounds?: number;
  checks?: string[];
  setup?: string[];
  dev?: boolean;
  withOrigin?: boolean;
  harness?: 'opencode' | 'claude-code';
  baseBranch?: string;
}

export const GATE_CHECK_SCRIPT = `import fs from 'node:fs';
let round = 0;
try { round = JSON.parse(fs.readFileSync('gate-status.json', 'utf8')).round; } catch {}
const dir = process.env.FAKE_FACTORY_DIR;
let ctrl = {};
if (dir) { try { ctrl = JSON.parse(fs.readFileSync(dir + '/control.json', 'utf8')); } catch {} }
if ((ctrl.checkFailRounds || []).includes(round)) {
  console.error('intentional gate check failure on round ' + round);
  process.exit(1);
}
if (ctrl.checkFailAlways) {
  console.error('intentional permanent gate check failure');
  process.exit(1);
}
console.log('gate check ok (round ' + round + ')');
`;

const DEV_SERVER_SCRIPT = `import http from 'node:http';
const port = Number(process.argv[2]);
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><body><h1>ds-factory fixture ' + req.url + '</h1></body></html>');
});
server.listen(port, '127.0.0.1');
`;

function fixtureConfig(opts: FixtureRepoOptions = {}): string {
  const delivery = opts.delivery ?? 'local';
  const maxRounds = opts.maxRounds ?? 3;
  const checks = opts.checks ?? ['node check-gate.mjs'];
  const setup = opts.setup ?? [];
  const harnessCommand = `node "${FAKE_HARNESS}"`;
  const lines: string[] = [];
  lines.push('project:');
  lines.push('  root: "."');
  lines.push(`  setup: ${JSON.stringify(setup)}`);
  lines.push(`  checks: ${JSON.stringify(checks)}`);
  if (opts.dev) {
    lines.push('  dev:');
    lines.push(`    command: ${JSON.stringify('node server.mjs {port}')}`);
    lines.push(`    url: ${JSON.stringify('http://127.0.0.1:{port}')}`);
  }
  lines.push('design:');
  lines.push('  tool: "pen.dev"');
  lines.push('  notes: "Fake design tool for tests"');
  if (!opts.finalLook) lines.push('  final_look: false'); // most tests go on to the end; person.test.ts covers it
  if (opts.directions) lines.push('  directions: true');
  if (!opts.critic) lines.push('  critic_rounds: 0'); // most tests count the agent runs; quality.test.ts covers the critic
  if (opts.baseBranch) lines.push(`base_branch: ${JSON.stringify(opts.baseBranch)}`);
  lines.push(`default_harness: ${opts.harness ?? 'opencode'}`);
  lines.push('harnesses:');
  lines.push('  opencode:');
  lines.push(`    command: ${JSON.stringify(harnessCommand)}`);
  lines.push('    mode: cli');
  lines.push('    models:');
  lines.push('      fast: "fake-fast"');
  lines.push('      smart: "fake-smart"');
  lines.push('  claude-code:');
  lines.push(`    command: ${JSON.stringify(harnessCommand)}`);
  lines.push('    mode: cli');
  lines.push('    models:');
  lines.push('      fast: "haiku"');
  lines.push('      smart: "opus"');
  lines.push('roles:');
  lines.push('  intake: { model: fast }');
  lines.push('  planner: { model: smart }');
  lines.push('  designer: { model: smart }');
  lines.push('  spec-writer: { model: smart }');
  lines.push('  builder: { model: smart }');
  lines.push('  reviewer-code: { model: smart }');
  lines.push('  reviewer-design: { model: smart }');
  lines.push('  approver: { model: smart }');
  lines.push(`delivery: ${delivery}`);
  lines.push('merge_method: squash');
  lines.push(`max_rounds: ${maxRounds}`);
  lines.push('');
  return lines.join('\n');
}

/** Create a committed fixture git repository wired to the fake harness and fake gh. */
export function createFixtureRepo(env: TestEnv, opts: FixtureRepoOptions = {}): string {
  const repo = env.repo;
  initGit(repo);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n/.ds-factory/jobs/\n/.ds-factory/worktrees/\n/docs/handoff-current.md\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# Fixture app\n');
  fs.mkdirSync(path.join(repo, 'docs', 'references'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'references', 'README.md'), '# references\n');
  fs.mkdirSync(path.join(repo, 'docs', 'briefs'), { recursive: true });
  fs.mkdirSync(path.join(repo, '.ds-factory'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.ds-factory', 'config.yaml'), fixtureConfig(opts));
  fs.writeFileSync(path.join(repo, 'check-gate.mjs'), GATE_CHECK_SCRIPT);
  if (opts.dev) fs.writeFileSync(path.join(repo, 'server.mjs'), DEV_SERVER_SCRIPT);
  commitAll(repo, 'chore: fixture baseline');
  if (opts.baseBranch && opts.baseBranch !== 'main') {
    gitOk(repo, ['switch', '-c', opts.baseBranch]);
  }
  if (opts.withOrigin) {
    const origin = path.join(env.root, 'origin.git');
    const init = run('git', ['init', '--bare', origin]);
    if (init.status !== 0) throw new Error(`git init --bare failed: ${init.stderr}`);
    gitOk(repo, ['remote', 'add', 'origin', origin]);
    gitOk(repo, ['push', '-u', 'origin', 'main']);
    if (opts.baseBranch && opts.baseBranch !== 'main') gitOk(repo, ['push', '-u', 'origin', opts.baseBranch]);
  }
  return repo;
}

export function writeOutsideFile(env: TestEnv, name: string, content: string): string {
  const file = path.join(env.root, name);
  fs.writeFileSync(file, content);
  return file;
}

export const SAMPLE_BRIEF = `# Add a pricing page

We need a pricing page with three tiers and a monthly/annual toggle.
It should match our existing brand and work on mobile.
`;
