// A job is "design" (with design steps) or "develop" (without). Intake suggests, the person decides.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openBrowser } from './browser.js';
import { agent, brief, drive, roles, suggests, TASK, toSpec, withRepo, write } from './agent.js';
import { SAMPLE_BRIEF, writeOutsideFile, type TestEnv } from './helpers.js';
import { runCli } from '../src/cli.js';
import { approveJob, feedbackJob, redesignJob, requestChanges, retryJob } from '../src/commands/actions.js';
import { createBriefJob } from '../src/commands/brief.js';
import { parseIntake, parseJobType } from '../src/core/contracts.js';
import { runFactory } from '../src/core/engine.js';
import { jobDir, loadJob, saveJob } from '../src/core/jobs.js';
import { startDashboard } from '../src/dashboard/server.js';
import type { AgentRequest, Job, JobType } from '../src/core/types.js';

const typedBrief = (repo: string, env: TestEnv, type?: JobType): string => createBriefJob(repo, writeOutsideFile(env, 'brief.md', SAMPLE_BRIEF), undefined, type).id;
const DEVELOP_PLAN = `## Summary\n- plan\n\n\`\`\`json\n${JSON.stringify({ tasks: [{ ...TASK, tool: undefined }] })}\n\`\`\`\n`;
const developPlanner = (req: AgentRequest): void => write(req.outputPath!, DEVELOP_PLAN);
const develop = (calls: AgentRequest[] = [], script: Parameters<typeof agent>[0] = {}) => agent({ planner: developPlanner, ...script }, calls);

async function cli(repo: string, args: string[]): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    const code = await runCli(args, { out: (l) => lines.push(l), err: (l) => lines.push(l) });
    return { code, text: lines.join('\n') };
  } finally {
    process.chdir(cwd);
  }
}

test('develop: goes from plan approval to delivery without a design step', async () => {
  await withRepo(async (repo, env) => {
    const id = typedBrief(repo, env);
    const calls: AgentRequest[] = [];
    const run = develop(calls, { intake: suggests('develop', 'only the state is wrong') });
    const planned = await drive(repo, id, run);
    assert.deepEqual([planned.stage, planned.type, planned.typeBy, planned.typeReason], ['plan-review', 'develop', 'intake', 'only the state is wrong']);
    const approved = await approveJob(repo, id);
    assert.equal(approved.job.stage, 'spec');
    assert.doesNotMatch(approved.message, /design/i);
    const done = await drive(repo, id, run);
    assert.equal(done.stage, 'done', done.error);
    assert.equal(done.designHash, undefined);
    // No dev server in this project, so the gate has no screenshots to review.
    assert.deepEqual(roles(calls), ['intake', 'planner', 'spec-writer', 'builder', 'reviewer-code', 'approver']);
    const prompt = (role: string): string => calls.find((c) => c.role === role)!.prompt;
    assert.doesNotMatch(prompt('planner'), /Skill: ui-research/);
    for (const role of ['spec-writer', 'builder']) assert.match(prompt(role), /no design step/i, role);
    assert.doesNotMatch(prompt('approver'), /review-design\.md/);
  });
});

test('develop: the design review runs when the gate made screenshots', async () => {
  await withRepo(async (repo, env) => {
    const id = typedBrief(repo, env, 'develop');
    const calls: AgentRequest[] = [];
    await drive(repo, id, develop(calls));
    await approveJob(repo, id);
    await runFactory(repo, {
      jobQuery: id,
      deps: {
        runAgent: develop(calls),
        browserRunner: async (o) => {
          const shot = path.join(o.shotsDir, 'home.png');
          write(shot, 'png');
          return { errors: [], shots: [shot] };
        },
      },
    });
    assert.equal(loadJob(repo, id).stage, 'done', loadJob(repo, id).error);
    const review = calls.find((c) => c.role === 'reviewer-design');
    assert.match(review?.prompt ?? '', /no approved design/i);
    assert.match(calls.find((c) => c.role === 'approver')!.prompt, /review-design\.md/);
  }, { dev: true });
});

test('develop: the spec must name the approved plan, and an edited plan stops the job', async () => {
  await withRepo(async (repo, env) => {
    const id = typedBrief(repo, env, 'develop');
    await drive(repo, id, develop());
    await approveJob(repo, id);
    const bad = await drive(repo, id, develop([], { 'spec-writer': (req) => write(req.outputPath!, '## Summary\n- spec\n') }));
    assert.equal(bad.stage, 'needs-human');
    assert.match(bad.error ?? '', new RegExp(`Plan hash: ${bad.planHash}`));
    await retryJob(repo, id);
    fs.appendFileSync(path.join(jobDir(repo, id), 'plan.md'), '\nmore\n');
    assert.equal((await drive(repo, id, develop())).reason, 'approval-invalid');
  });
});

test('develop: feedback rebuilds a stopped job', async () => {
  await withRepo(async (repo, env) => {
    const id = typedBrief(repo, env, 'develop');
    await drive(repo, id, develop());
    await assert.rejects(feedbackJob(repo, id, 'x'), /Cannot send feedback/);
    await approveJob(repo, id);
    const stopped = await drive(repo, id, develop([], { approver: (req) => write(req.outputPath!, '## Summary\n- no\n\nDECISION: ESCALATE\nQUESTION: ok?\n') }));
    assert.equal(stopped.reason, 'approver-escalated');
    assert.equal((await feedbackJob(repo, id, 'Use euros')).job.stage, 'build');
    assert.equal((await drive(repo, id, develop())).stage, 'done');
  });
});

test('type: the choice of the person wins, a missing one means design, an unknown one is refused', async () => {
  await withRepo(async (repo, env) => {
    const chosen = typedBrief(repo, env, 'design');
    const calls: AgentRequest[] = [];
    const job = await drive(repo, chosen, agent({ intake: suggests('develop') }, calls));
    assert.deepEqual([job.type, job.typeBy, job.typeReason], ['design', 'you', undefined]);
    const open = await drive(repo, brief(repo, env));
    assert.deepEqual([open.type, open.typeBy], ['design', 'intake']);
  });
  assert.equal(parseJobType('develop'), 'develop');
  assert.throws(() => parseJobType('dev'), /type must be design or develop/);
  const intake = (type: unknown): string => `\`\`\`json\n${JSON.stringify({ decision: 'ACCEPT', type })}\n\`\`\``;
  assert.throws(() => parseIntake(intake('dev')), /type must be design or develop/);
  assert.equal(parseIntake(intake(undefined)).type, undefined);
});

test('type: a design plan needs a design tool for each task, a develop plan does not', async () => {
  await withRepo(async (repo, env) => {
    const id = typedBrief(repo, env, 'design');
    const job = await drive(repo, id, agent({ planner: developPlanner }));
    assert.equal(job.stage, 'needs-human');
    assert.match(job.error ?? '', /task T1 missing tool/);
  });
});

test('type: changing it at plan-review plans again; later it is refused', async () => {
  await withRepo(async (repo, env) => {
    const id = typedBrief(repo, env);
    await drive(repo, id, develop([], { intake: suggests('develop') }));
    await assert.rejects(requestChanges(repo, id, '', 'develop'), /already a develop job/);
    await assert.rejects(requestChanges(repo, id, ''), /message is required/);
    const { job } = await requestChanges(repo, id, '', 'design');
    assert.deepEqual([job.stage, job.type, job.typeBy, job.typeReason, job.planHash], ['plan', 'design', 'you', undefined, undefined]);
    const calls: AgentRequest[] = [];
    await drive(repo, id, agent({}, calls));
    assert.match(calls[0].prompt, /changed the job type from develop to design/);
    await approveJob(repo, id);
    assert.equal((await drive(repo, id)).stage, 'design-review');
    await assert.rejects(requestChanges(repo, id, 'x', 'develop'), /plan-review/);
    assert.equal(loadJob(repo, id).type, 'design');
  });
});

test('type: redesign can change it, and a job from an older version is a design job', async () => {
  await withRepo(async (repo, env) => {
    const id = typedBrief(repo, env, 'develop');
    const stopped = await drive(repo, id, develop([], { planner: () => { throw new Error('down'); } }));
    assert.equal(stopped.stage, 'needs-human');
    assert.equal((await redesignJob(repo, id, 'needs a new look', 'design')).job.type, 'design');
    const old = loadJob(repo, id);
    delete old.type;
    delete old.typeBy;
    saveJob(repo, old);
    await toSpec(repo, id);
    const done = await drive(repo, id);
    assert.equal(done.stage, 'done', done.error);
    assert.ok(done.designHash);
  });
});

test('cli: --type is accepted, checked and shown', async () => {
  await withRepo(async (repo, env) => {
    const file = writeOutsideFile(env, 'b.md', SAMPLE_BRIEF);
    assert.match((await cli(repo, ['brief', file, '--type', 'dev'])).text, /type must be design or develop/);
    assert.equal((await cli(repo, ['brief', file, '--type', 'develop'])).code, 0);
    assert.match((await cli(repo, ['status', '0001'])).text, /type: develop \(chosen by you\)/);
    const id = typedBrief(repo, env);
    assert.match((await cli(repo, ['status', '0002'])).text, /type: not decided yet/);
    await drive(repo, id, develop([], { intake: suggests('develop', 'the toggle exists') }));
    const shown = (await cli(repo, ['status', '0002'])).text;
    assert.match(shown, /type: develop \(suggested by intake: the toggle exists\)/);
    assert.match(shown, /No design step\. To change: ds-factory request-changes \S+ --type design/);
    assert.match((await cli(repo, ['status'])).text, /0002-\S+ {2}\[plan-review\] {2}develop/);
    assert.equal((await cli(repo, ['request-changes', '0002', '--type', 'design'])).code, 0);
    assert.equal(loadJob(repo, id).stage, 'plan');
  });
});

test('dashboard: shows the type and changes it at plan-review', async (t) => {
  const browser = await openBrowser();
  if (!browser) return t.skip('no browser installed');
  let handle: Awaited<ReturnType<typeof startDashboard>> | undefined;
  try {
    await withRepo(async (repo, env) => {
      const id = typedBrief(repo, env);
      const waiting: Job = await drive(repo, id, develop([], { intake: suggests('develop', 'only <b>data</b> changes') }));
      assert.equal(waiting.stage, 'plan-review');
      handle = await startDashboard(repo, 0);
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(handle.url);
      const card = page.locator(`[data-job="${id}"]`);
      assert.match(await card.innerText(), /Develop[\s\S]*Review plan/);
      await card.click();
      await page.waitForSelector('#message');
      assert.match(await page.innerText('.work'), /no design step/);
      assert.match(await page.innerText('.fields'), /Develop/);
      assert.match(await page.innerText('#sheet'), /only <b>data<\/b> changes/);
      await page.fill('#message', 'It needs a new look');
      await page.click('[data-act="type"]');
      await page.waitForSelector('#sheet', { state: 'hidden' });
      const job = loadJob(repo, id);
      assert.deepEqual([job.stage, job.type, job.typeBy], ['plan', 'design', 'you']);
      assert.match(fs.readFileSync(path.join(jobDir(repo, id), 'feedback-1.md'), 'utf8'), /It needs a new look/);
      assert.deepEqual(errors, []);
      await page.close();
      await browser.close();
      await handle.close();
      handle = undefined;
    });
  } finally {
    await browser.close();
    await handle?.close();
  }
});
