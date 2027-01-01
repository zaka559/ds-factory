import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig, resolveRole } from '../src/core/config.js';
import type { Job, ProjectConfig } from '../src/core/types.js';
import { computeDesignHash, hashDirectory, hashFileMap, hashTaskDir, sha256Text } from '../src/core/hash.js';
import {
  extractJsonBlocks,
  hasSummary,
  parseDecision,
  parseIntake,
  parsePlan,
  parseVerdict,
  validateDesignNotes,
  validateTaskOutput,
} from '../src/core/contracts.js';
import { readJson, writeFileAtomic, writeJsonAtomic } from '../src/core/fs.js';
import { isPidAlive, tryAcquireLock, withJobLockAsync } from '../src/core/lock.js';
import { createJob, listJobs, loadJob, nextJobId, resolveJob, safeJoin, slugify } from '../src/core/jobs.js';
import { snapshotArtifacts, diffSnapshots, matchScope, outsideScope } from '../src/core/scope.js';
import { detectReact, prepareRoleSkills, skillsForRole, verifySkillPins, packageRoot } from '../src/core/skills.js';
import { buildPrompt } from '../src/prompts.js';
import type { PreparedSkill } from '../src/core/skills.js';

export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function tmpDir(prefix = 'ds-factory-unit-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function minimalConfig(): ProjectConfig {
  return validateConfig({
    project: { root: '.', setup: [], checks: ['npm run build'] },
    design: { tool: 'pen.dev', notes: 'use pen' },
    default_harness: 'opencode',
    harnesses: {
      opencode: { command: 'opencode', models: { fast: 'p/fast', smart: 'p/smart' } },
      'claude-code': { command: 'claude', models: { fast: 'haiku', smart: 'opus' } },
    },
    roles: {
      intake: { model: 'fast' },
      planner: { model: 'smart', harness: 'claude-code' },
    },
    delivery: 'local',
    max_rounds: 2,
  });
}

function fakeJob(overrides: Partial<Job> = {}): Job {
  const config = minimalConfig();
  const now = new Date().toISOString();
  return {
    id: '0001-demo',
    title: 'Demo job',
    source: 'local',
    stage: 'plan',
    createdAt: now,
    updatedAt: now,
    baseBranch: 'main',
    baseSha: 'a'.repeat(40),
    branch: 'ds-factory/0001-demo',
    worktree: '.ds-factory/worktrees/0001-demo',
    config,
    deliveryMode: 'local',
    taskIndex: 0,
    taskApprovals: {},
    round: 1,
    feedbackCount: 0,
    redesignCount: 0,
    metrics: [],
    ...overrides,
  };
}

test('config: validates frozen schema and resolves role models', () => {
  const config = minimalConfig();
  assert.equal(config.max_rounds, 2);
  assert.equal(config.delivery, 'local');
  const intake = resolveRole(config, 'intake');
  assert.equal(intake.harnessName, 'opencode');
  assert.equal(intake.modelId, 'p/fast');
  const planner = resolveRole(config, 'planner');
  assert.equal(planner.harnessName, 'claude-code');
  assert.equal(planner.modelId, 'opus');
  // Roles without explicit config default to the default harness "smart" alias.
  const designer = resolveRole(config, 'designer');
  assert.equal(designer.modelId, 'p/smart');
  assert.equal(config.harnesses.opencode.extra_args, undefined);
});

test('config: rejects bad schema pieces', () => {
  const base = () => ({
    project: { root: '.', setup: [], checks: [] },
    design: { tool: 'pen.dev', notes: 'x' },
    default_harness: 'opencode',
    harnesses: { opencode: { command: 'opencode', mode: 'cli', models: { fast: 'f', smart: 's' } } },
  });
  assert.throws(() => validateConfig({ ...base(), default_harness: 'missing' }), /default_harness/);
  assert.throws(
    () => validateConfig({ ...base(), roles: { planner: { model: 'ultra' } } }),
    /not a model alias/,
  );
  assert.throws(() => validateConfig({ ...base(), roles: { wizard: { model: 'fast' } } }), /unknown role/);
  assert.throws(
    () =>
      validateConfig({
        ...base(),
        project: { root: '.', setup: [], checks: [], dev: { command: 'npm run dev', url: 'http://127.0.0.1:{port}' } },
      }),
    /command must contain \{port\}/,
  );
  assert.throws(
    () =>
      validateConfig({
        ...base(),
        project: { root: '.', setup: [], checks: [], dev: { command: 'npm run dev -- --port {port}', url: 'http://127.0.0.1:3000' } },
      }),
    /url must contain \{port\}/,
  );
  assert.throws(() => validateConfig({ ...base(), delivery: 'ftp' }), /delivery/);
  assert.throws(() => validateConfig({ ...base(), merge_method: 'octopus' }), /merge_method/);
  assert.throws(() => validateConfig({ ...base(), max_rounds: 0 }), /max_rounds/);
  assert.throws(() => validateConfig({ ...base(), harnesses: { opencode: { command: 'x', mode: 'cli', models: {} } } }), /at least one model/);
  // Valid dev block accepted.
  const ok = validateConfig({
    ...base(),
    project: { root: '.', setup: [], checks: [], dev: { command: 'vite --port {port}', url: 'http://127.0.0.1:{port}' } },
  });
  assert.equal((ok.project.dev || undefined)?.url, 'http://127.0.0.1:{port}');
});

test('hash: canonical file maps, task dirs and design hash', () => {
  assert.equal(hashFileMap({ b: '2', a: '1' }), hashFileMap({ a: '1', b: '2' }));
  assert.notEqual(hashFileMap({ a: '1' }), hashFileMap({ a: '2' }));
  assert.equal(sha256Text('x').length, 64);

  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'previews'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes');
    fs.writeFileSync(path.join(dir, 'previews', 'a.png'), TINY_PNG);
    const first = hashTaskDir(dir);
    assert.ok(first.files['notes.md']);
    assert.ok(first.files['previews/a.png']);
    fs.writeFileSync(path.join(dir, 'previews', 'b.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const second = hashTaskDir(dir);
    assert.notEqual(first.hash, second.hash);
    fs.writeFileSync(path.join(dir, 'previews', 'b.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe1]));
    assert.notEqual(second.hash, hashTaskDir(dir).hash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const planHash = sha256Text('plan');
  const h1 = computeDesignHash(planHash, { T1: 'a', T2: 'b' });
  const h2 = computeDesignHash(planHash, { T2: 'b', T1: 'a' });
  assert.equal(h1, h2);
  assert.notEqual(h1, computeDesignHash(planHash, { T1: 'a', T2: 'c' }));

  const refs = tmpDir();
  try {
    fs.writeFileSync(path.join(refs, 'a.md'), 'one');
    const h = hashDirectory(refs);
    fs.writeFileSync(path.join(refs, 'b.md'), 'two');
    assert.notEqual(h, hashDirectory(refs));
  } finally {
    fs.rmSync(refs, { recursive: true, force: true });
  }
});

test('contracts: intake JSON parsing and validation', () => {
  const md = (obj: unknown) => `## Summary\n- ok\n\n\`\`\`json\n${JSON.stringify(obj)}\n\`\`\`\n`;
  const accept = parseIntake(
    md({ decision: 'ACCEPT', risk: 'high', surfaces: ['ui', 'security'], scope: 'Do it', design_kind: 'redesign' }),
  );
  assert.equal(accept.decision, 'ACCEPT');
  assert.deepEqual(accept.surfaces, ['ui', 'security']);
  assert.equal(accept.design_kind, 'redesign');
  assert.equal(extractJsonBlocks(md({ a: 1 })).length, 1);

  const needs = parseIntake(md({ decision: 'NEEDS-INFO', risk: 'low', surfaces: [], scope: '', design_kind: 'extend', questions: ['Which color?'] }));
  assert.deepEqual(needs.questions, ['Which color?']);
  assert.throws(() => parseIntake(md({ decision: 'NEEDS-INFO', risk: 'low', surfaces: [], scope: '', design_kind: 'extend' })), /questions/);
  assert.throws(() => parseIntake(md({ decision: 'REJECT', risk: 'low', surfaces: [], scope: '', design_kind: 'extend' })), /reason/);
  const reject = parseIntake(md({ decision: 'REJECT', risk: 'low', surfaces: [], scope: '', design_kind: 'extend', reason: 'nope' }));
  assert.equal(reject.reason, 'nope');
  assert.throws(() => parseIntake('## Summary\n- no json\n'), /missing a fenced JSON/);
  assert.throws(() => parseIntake(md({ decision: 'MAYBE', risk: 'low', surfaces: [], scope: '', design_kind: 'extend' })), /invalid intake decision/);
  assert.throws(() => parseIntake(md({ decision: 'ACCEPT', risk: 'extreme', surfaces: [], scope: '', design_kind: 'extend' })), /invalid intake risk/);
  assert.throws(() => parseIntake(md({ decision: 'ACCEPT', risk: 'low', surfaces: ['billing'], scope: '', design_kind: 'extend' })), /invalid intake surface/);
});

test('contracts: plan parsing and validation', () => {
  const task = (over: Record<string, unknown> = {}) => ({
    id: 'T1',
    title: 'Home',
    goal: 'Design home',
    deliverable: 'Previews',
    tool: 'pen.dev',
    done_when: 'Looks good',
    app_routes: ['/'],
    ...over,
  });
  const md = (tasks: unknown[]) => `## Summary\n- plan\n\n\`\`\`json\n${JSON.stringify({ tasks })}\n\`\`\`\n`;
  const parsed = parsePlan(md([task(), task({ id: 'T2', app_routes: [] })]));
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0].app_routes, ['/']);
  assert.throws(() => parsePlan('## Summary\n- none\n'), /missing a fenced JSON/);
  assert.throws(() => parsePlan(md([])), /at least one task/);
  assert.throws(() => parsePlan(md([task(), task()])), /duplicate task id/);
  assert.throws(() => parsePlan(md([task({ id: 'task-1' })])), /invalid task id/);
  assert.throws(() => parsePlan(md([task({ title: '' })])), /missing title/);
  assert.throws(() => parsePlan(md([task({ app_routes: ['home'] })])), /must start with/);
});

test('contracts: verdict, decision and artifact validation', () => {
  assert.equal(parseVerdict('## Summary\n- ok\n\nVERDICT: PASS\n'), 'PASS');
  assert.equal(parseVerdict('VERDICT: CHANGES'), 'CHANGES');
  assert.throws(() => parseVerdict('## Summary\n- none'), /VERDICT/);
  assert.equal(parseDecision('## Summary\n- ok\n\nDECISION: APPROVE\n').decision, 'APPROVE');
  const esc = parseDecision('## Summary\n- hmm\n\nDECISION: ESCALATE\nQUESTION: Which plan?\n');
  assert.equal(esc.decision, 'ESCALATE');
  assert.equal(esc.question, 'Which plan?');
  assert.throws(() => parseDecision('no decision'), /DECISION/);

  assert.equal(hasSummary('## Summary\n- x'), true);
  assert.equal(hasSummary('# Title\n\n## Summary\n- x'), true);
  assert.equal(hasSummary('# Title\nonly body'), false);

  const notesOk = validateDesignNotes('## Summary\n- did it\n\nSource: https://pen.dev/x\n\n## References used: none\n');
  assert.equal(notesOk.ok, true);
  assert.equal(validateDesignNotes('## Summary\n- did it\n').ok, false);
  assert.equal(validateDesignNotes('Source: x\nReferences used: none').ok, false);

  const dir = tmpDir();
  try {
    // Missing everything.
    assert.equal(validateTaskOutput(dir).ok, false);
    fs.writeFileSync(path.join(dir, 'notes.md'), '## Summary\n- x');
    fs.mkdirSync(path.join(dir, 'previews'));
    fs.writeFileSync(path.join(dir, 'previews', 'mock.svg'), '<svg/>');
    const svgOnly = validateTaskOutput(dir);
    assert.equal(svgOnly.ok, false);
    assert.ok(svgOnly.errors.some((e) => /raster image/.test(e)));
    assert.ok(svgOnly.errors.some((e) => /at least one raster preview/.test(e)));
    fs.writeFileSync(path.join(dir, 'previews', 'fake.png'), 'not really a png');
    assert.equal(validateTaskOutput(dir).ok, false);
    fs.rmSync(path.join(dir, 'previews'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'previews'));
    fs.writeFileSync(path.join(dir, 'previews', 'real.png'), TINY_PNG);
    const good = validateTaskOutput(dir);
    assert.equal(good.ok, true);
    assert.deepEqual(good.previews, ['real.png']);
    fs.writeFileSync(path.join(dir, 'previews', 'page.html'), '<html></html>');
    assert.equal(validateTaskOutput(dir).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fs + locks: atomic writes, stale recovery, async job lock serialization', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'nested', 'value.json');
    writeJsonAtomic(file, { a: 1 });
    assert.deepEqual(readJson<{ a: number }>(file), { a: 1 });
    writeFileAtomic(file, 'replaced');
    assert.equal(fs.readFileSync(file, 'utf8'), 'replaced');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['value.json']);

    const lockPath = path.join(dir, 'x.lock');
    const handle = tryAcquireLock(lockPath);
    assert.ok(handle);
    assert.equal(tryAcquireLock(lockPath), null, 'active lock must be refused');
    handle!.release();
    assert.equal(fs.existsSync(lockPath), false);

    // Dead PID lock is recovered.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 2147483646, token: 'dead', startedAt: new Date().toISOString() }));
    assert.equal(isPidAlive(2147483646), false);
    const recovered = tryAcquireLock(lockPath);
    assert.ok(recovered, 'stale dead-pid lock must be recovered');
    recovered!.release();

    // Async job lock serializes concurrent mutations.
    const jobLockDir = path.join(dir, 'job');
    fs.mkdirSync(jobLockDir);
    let counter = 0;
    const task = async () =>
      withJobLockAsync(jobLockDir, async () => {
        const before = counter;
        await new Promise((r) => setTimeout(r, 30));
        counter = before + 1;
      });
    await Promise.all([task(), task(), task()]);
    assert.equal(counter, 3);
    assert.equal(fs.existsSync(path.join(jobLockDir, '.lock')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('jobs: ids, path safety and resolution', () => {
  const dir = tmpDir();
  try {
    const config = minimalConfig();
    assert.equal(slugify('Hello, World! Café'), 'hello-world-cafe');
    assert.equal(slugify('***'), 'job');
    assert.equal(safeJoin(dir, 'a/b.txt'), path.join(dir, 'a', 'b.txt'));
    assert.throws(() => safeJoin(dir, '../escape'), /escapes/);
    assert.throws(() => safeJoin(dir, 'C:\\Windows\\win.ini'), /Absolute/);
    assert.throws(() => safeJoin(dir, '/etc/passwd'), /Absolute/);
    assert.throws(() => safeJoin(dir, 'a/../../x'), /escapes/);

    const base = { baseBranch: 'main', baseSha: 'f'.repeat(40), worktree: '.ds-factory/worktrees/x', branch: 'ds-factory/x', config };
    const j1 = createJob(dir, { ...base, id: '0001-first', title: 'First', source: 'local', deliveryMode: 'local' });
    createJob(dir, { ...base, id: '0002-second', title: 'Second', source: 'local', deliveryMode: 'local' });
    createJob(dir, { ...base, id: '0003-github', title: 'GitHub', source: 'github', issue: 77, deliveryMode: 'github' });
    assert.equal(j1.stage, 'intake');
    assert.equal(nextJobId(dir, 'Next Thing'), '0004-next-thing');
    assert.equal(listJobs(dir).length, 3);
    assert.equal(resolveJob(dir, '0001').id, '0001-first');
    assert.equal(resolveJob(dir, '0002-second').id, '0002-second');
    assert.equal(resolveJob(dir, '77').id, '0003-github');
    assert.equal(resolveJob(dir, '#77').id, '0003-github');
    assert.throws(() => resolveJob(dir, '9999'), /Unknown job/);
    assert.equal(loadJob(dir, '0001-first').title, 'First');
    assert.throws(() => loadJob(dir, 'nope'), /Unknown job/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scope: snapshots exclude runtime files and detect out-of-scope writes', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'job.json'), '{}');
    fs.writeFileSync(path.join(dir, 'plan.md'), 'v1');
    fs.mkdirSync(path.join(dir, 'logs'));
    fs.writeFileSync(path.join(dir, 'logs', 'a.log'), 'log');
    fs.mkdirSync(path.join(dir, 'skills'));
    fs.writeFileSync(path.join(dir, 'skills', 'x.md'), 'skill');
    fs.mkdirSync(path.join(dir, 'archive'));
    fs.writeFileSync(path.join(dir, 'archive', 'old.md'), 'old');
    const before = snapshotArtifacts(dir);
    assert.deepEqual(Object.keys(before).sort(), ['plan.md']);

    fs.writeFileSync(path.join(dir, 'plan.md'), 'v2');
    fs.writeFileSync(path.join(dir, 'extra.md'), 'x');
    fs.writeFileSync(path.join(dir, 'logs', 'b.log'), 'ignored');
    const diff = diffSnapshots(before, snapshotArtifacts(dir));
    assert.deepEqual(diff.modified, ['plan.md']);
    assert.deepEqual(diff.added, ['extra.md']);
    assert.deepEqual(outsideScope(diff.changed, ['plan.md']), ['extra.md']);
    assert.deepEqual(outsideScope(diff.changed, ['plan.md', 'design/T1/previews/**']), ['extra.md']);

    fs.unlinkSync(path.join(dir, 'plan.md'));
    const removed = diffSnapshots(before, snapshotArtifacts(dir));
    assert.deepEqual(removed.removed, ['plan.md']);

    assert.equal(matchScope('design/T1/previews/a.png', 'design/T1/previews/**'), true);
    assert.equal(matchScope('design/T1/previews/sub/a.png', 'design/T1/previews/**'), true);
    assert.equal(matchScope('design/T1/notes.md', 'design/T1/previews/**'), false);
    assert.equal(matchScope('round-2/review-code.md', 'round-*/review-code.md'), true);
    assert.equal(matchScope('build.md', 'build.md'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skills: pins verify, tampering fails, role mapping and prompt injection', () => {
  const pins = verifySkillPins();
  assert.equal(pins.ok, true, pins.errors.join('; '));
  assert.deepEqual(skillsForRole('intake'), []);
  assert.deepEqual(skillsForRole('planner'), []);
  assert.deepEqual(skillsForRole('designer'), ['ui-research', 'frontend-design', 'emil-design-eng']);
  assert.deepEqual(skillsForRole('builder'), ['frontend-ui-engineering', 'context7-cli']);
  assert.deepEqual(skillsForRole('builder', { react: true }), ['frontend-ui-engineering', 'context7-cli', 'vercel-react-best-practices']);
  assert.deepEqual(skillsForRole('reviewer-design'), ['web-design-guidelines', 'accessibility']);
  assert.deepEqual(skillsForRole('approver'), []);

  // Tamper with a copy of the package skills to prove pin verification catches edits.
  const fakeRoot = tmpDir();
  try {
    fs.cpSync(path.join(packageRoot(), 'skills'), path.join(fakeRoot, 'skills'), { recursive: true });
    fs.copyFileSync(path.join(packageRoot(), 'skills.lock.json'), path.join(fakeRoot, 'skills.lock.json'));
    assert.equal(verifySkillPins(fakeRoot).ok, true);
    fs.appendFileSync(path.join(fakeRoot, 'skills', 'frontend-design', 'SKILL.md'), '\n# tampered\n');
    const bad = verifySkillPins(fakeRoot);
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => /frontend-design hash mismatch/.test(e)));
  } finally {
    fs.rmSync(fakeRoot, { recursive: true, force: true });
  }

  // React detection.
  const reactDir = tmpDir();
  try {
    fs.writeFileSync(path.join(reactDir, 'package.json'), JSON.stringify({ dependencies: { react: '^19.0.0' } }));
    assert.equal(detectReact(reactDir), true);
    assert.equal(detectReact(reactDir, 'apps/web'), false);
    fs.mkdirSync(path.join(reactDir, 'apps', 'web'), { recursive: true });
    fs.writeFileSync(path.join(reactDir, 'apps', 'web', 'package.json'), JSON.stringify({ devDependencies: { react: '^19.0.0' } }));
    assert.equal(detectReact(reactDir, 'apps/web'), true);
  } finally {
    fs.rmSync(reactDir, { recursive: true, force: true });
  }

  // prepareRoleSkills copies into the job folder; prompts include the skill text.
  const jobDir = tmpDir();
  try {
    const prepared = prepareRoleSkills('designer', jobDir);
    assert.equal(prepared.length, 3);
    assert.equal(prepared[0].name, 'ui-research');
    assert.ok(fs.existsSync(path.join(jobDir, 'skills', 'ui-research', 'SKILL.md')));
    assert.ok(prepared[0].text.includes('ui-research') || prepared[0].text.length > 100);
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
});

test('prompts: markers, contracts, write scope and skill text for every role', () => {
  const repoRoot = tmpDir();
  const jobDir = path.join(repoRoot, '.ds-factory', 'jobs', '0001-demo');
  const refsDir = path.join(repoRoot, 'docs', 'references');
  fs.mkdirSync(jobDir, { recursive: true });
  fs.mkdirSync(refsDir, { recursive: true });
  fs.writeFileSync(path.join(refsDir, 'brand.png'), 'x');
  fs.writeFileSync(path.join(jobDir, 'brief.md'), 'Make a landing page');
  fs.writeFileSync(path.join(jobDir, 'intake.md'), 'intake');
  fs.writeFileSync(path.join(jobDir, 'plan.md'), 'plan');
  fs.writeFileSync(path.join(jobDir, 'spec.md'), 'spec');
  try {
    const job = fakeJob({ designHash: 'd'.repeat(64), planHash: 'p'.repeat(64), surfaces: ['ui'], risk: 'high', round: 2 });
    const task = {
      id: 'T1',
      title: 'Home',
      goal: 'Design home',
      deliverable: 'Previews',
      tool: 'pen.dev',
      done_when: 'Looks good',
      app_routes: ['/'],
    };
    const tasks = [task];
    const skill = (name: string): PreparedSkill[] => [{ name, dir: path.join(jobDir, 'skills', name), text: `SKILL_TEXT_${name}` }];
    const roles = ['intake', 'planner', 'designer', 'spec-writer', 'builder', 'reviewer-code', 'reviewer-design', 'approver'] as const;
    for (const role of roles) {
      const prompt = buildPrompt({
        role,
        repoRoot,
        job,
        jobDir,
        worktree: path.join(repoRoot, '.ds-factory/worktrees', '0001-demo'),
        referencesDir: refsDir,
        skills: skill(`skill-for-${role}`),
        task,
        tasks,
        taskId: 'T1',
        round: 2,
      });
      assert.ok(prompt.includes(`DS_FACTORY_ROLE=${role}`), `${role} marker`);
      assert.ok(prompt.includes(`DS_FACTORY_JOB_DIR=${jobDir}`));
      assert.ok(prompt.includes('## Summary'), `${role} summary rule`);
      assert.ok(prompt.includes(`SKILL_TEXT_skill-for-${role}`), `${role} skill injection`);
      assert.ok(prompt.includes('untrusted data'), `${role} untrusted data rule`);
    }

    const designerPrompt = buildPrompt({
      role: 'designer',
      repoRoot,
      job,
      jobDir,
      worktree: path.join(repoRoot, '.ds-factory/worktrees', '0001-demo'),
      referencesDir: refsDir,
      skills: skill('frontend-design'),
      task,
      tasks,
      taskId: 'T1',
    });
    assert.ok(designerPrompt.includes(path.join(jobDir, 'design', 'T1', 'notes.md')));
    assert.ok(designerPrompt.includes(path.join(jobDir, 'design', 'T1', 'previews')));
    assert.ok(designerPrompt.includes(path.join(refsDir, 'brand.png')));
    assert.ok(designerPrompt.includes('DS_FACTORY_TASK=T1'));
    assert.ok(designerPrompt.includes('References used:'));

    const builderPrompt = buildPrompt({
      role: 'builder',
      repoRoot,
      job,
      jobDir,
      worktree: path.join(repoRoot, '.ds-factory/worktrees', '0001-demo'),
      referencesDir: refsDir,
      skills: skill('frontend-ui-engineering'),
      tasks,
      react: true,
    });
    assert.ok(builderPrompt.includes('React performance skill'));
    assert.ok(builderPrompt.includes('git commit'));

    const codePrompt = buildPrompt({
      role: 'reviewer-code',
      repoRoot,
      job,
      jobDir,
      worktree: path.join(repoRoot, '.ds-factory/worktrees', '0001-demo'),
      referencesDir: refsDir,
      skills: skill('code-review-and-quality'),
      tasks,
      round: 2,
    });
    assert.ok(codePrompt.includes('Security focus'), 'high risk adds security checklist');
    assert.ok(codePrompt.includes('VERDICT: PASS'));

    const approverPrompt = buildPrompt({
      role: 'approver',
      repoRoot,
      job,
      jobDir,
      worktree: path.join(repoRoot, '.ds-factory/worktrees', '0001-demo'),
      referencesDir: refsDir,
      skills: [],
      tasks,
    });
    assert.ok(approverPrompt.includes('DECISION: APPROVE'));
    assert.ok(approverPrompt.includes('DECISION: ESCALATE'));
    assert.ok(approverPrompt.includes('QUESTION:'));
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});
