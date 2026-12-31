// What is sent to the agents: enough to do the work, and nothing twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agent, brief, drive, toSpec, withRepo, write } from './agent.js';
import { commitAll } from './helpers.js';
import { feedbackJob } from '../src/commands/actions.js';
import { projectNotes } from '../src/core/projectNotes.js';
import { SKILL_BRIEFS } from '../src/core/skillBriefs.js';
import { packageRoot, skillsForRole } from '../src/core/skills.js';
import { ROLES, type AgentRequest, type AgentResult, type Role } from '../src/core/types.js';
import { gateSummary } from '../src/prompts.js';

/** Like a real harness: every run returns a session that can be resumed. */
const withSessions = (run: (req: AgentRequest) => Promise<AgentResult>) => async (req: AgentRequest): Promise<AgentResult> => ({ ...(await run(req)), sessionId: `s-${req.role}` });
const ofRole = (calls: AgentRequest[], role: Role): AgentRequest[] => calls.filter((c) => c.role === role);

test('skills: every skill that a role gets has a short version, and the full one is a file', async () => {
  const used = new Set(ROLES.flatMap((role) => skillsForRole(role, { react: true })));
  for (const name of used) {
    const full = fs.readFileSync(path.join(packageRoot(), 'skills', name, 'SKILL.md'), 'utf8');
    assert.ok(SKILL_BRIEFS[name], name);
    assert.ok(SKILL_BRIEFS[name].length < Math.min(full.length, 2400), `${name}: ${SKILL_BRIEFS[name].length}`);
    // A brief may only point to files that are really there.
    for (const [file] of SKILL_BRIEFS[name].matchAll(/\b(?:references\/)?[\w-]+\.md\b/g)) {
      assert.ok(fs.existsSync(path.join(packageRoot(), 'skills', name, file)), `${name}: ${file}`);
    }
  }
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    const calls: AgentRequest[] = [];
    await toSpec(repo, id, agent({}, calls));
    assert.match(ofRole(calls, 'designer')[0].prompt, /short version\. The full text is SKILL\.md/);
  });
});

test('project notes: name pages, components, styles and packages, and stay short', async () => {
  await withRepo(async (repo, env) => {
    write(path.join(repo, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' }, dependencies: { react: '^19' } }));
    write(path.join(repo, 'src', 'pages', 'Home.tsx'), 'x');
    write(path.join(repo, 'src', 'components', 'Button.tsx'), 'x');
    write(path.join(repo, 'src', 'components', 'Button.test.tsx'), 'x');
    write(path.join(repo, 'src', 'theme.css'), 'x');
    write(path.join(repo, 'not-committed.css'), 'x');
    commitAll(repo, 'feat: app');
    const notes = projectNotes(repo);
    for (const part of ['Scripts: dev', 'Dependencies: react', 'src/pages/Home.tsx', 'src/components/Button.tsx', 'src/theme.css', 'src/components/ (']) assert.ok(notes.includes(part), part);
    assert.doesNotMatch(notes, /Button\.test|\.ds-factory/);
    for (let i = 0; i < 400; i++) write(path.join(repo, 'src', 'components', `A-very-long-component-name-to-fill-the-notes-${i}`, 'Part.tsx'), 'x');
    commitAll(repo, 'feat: many');
    assert.ok(projectNotes(repo).length <= 4100);
    assert.equal(projectNotes(path.join(env.root, 'nowhere')), '');

    const id = brief(repo, env);
    const calls: AgentRequest[] = [];
    await drive(repo, id, agent({}, calls));
    for (const call of calls) assert.match(call.prompt, /## Project notes/, call.role);
    assert.match(ofRole(calls, 'planner')[0].prompt, /## Where things are/);
  });
});

test('retry: a file with the wrong format is corrected in the same session with a short prompt', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toSpec(repo, id);
    const calls: AgentRequest[] = [];
    const run = agent({
      'spec-writer': (req, normal) => {
        if (ofRole(calls, 'spec-writer').length === 1) return write(req.outputPath!, 'no summary\n');
        assert.equal(fs.readFileSync(req.outputPath!, 'utf8'), 'no summary\n', 'the file is still there to correct');
        const hash = ofRole(calls, 'spec-writer')[0].prompt.match(/Design hash: [0-9a-f]{64}/)![0];
        return write(req.outputPath!, `## Summary\n- spec\n\n${hash}\n`);
      },
      'reviewer-code': (req, normal) => {
        if (ofRole(calls, 'reviewer-code').length === 1) return write(req.outputPath!, '## Summary\n- no verdict\n');
        return normal();
      },
    }, calls);
    const job = await drive(repo, id, withSessions(run));
    assert.equal(job.stage, 'done', job.error);
    for (const role of ['spec-writer', 'reviewer-code'] as const) {
      const [first, second] = ofRole(calls, role);
      assert.equal(first.sessionId, undefined, role);
      assert.equal(second.sessionId, `s-${role}`);
      assert.ok(second.prompt.length < 1500 && second.prompt.length < first.prompt.length / 2, `${role}: ${second.prompt.length}`);
      assert.match(second.prompt, /Correct only that/);
    }
    assert.equal(ofRole(calls, 'reviewer-design').length, 1);
  });
});

test('retry: an agent that does not correct its file does not pass', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toSpec(repo, id);
    let n = 0;
    const job = await drive(repo, id, withSessions(agent({ 'spec-writer': (req) => { if (n++ === 0) write(req.outputPath!, 'no summary\n'); } })));
    assert.deepEqual([job.stage, job.reason], ['needs-human', 'agent-error']);
  });
});

test('rounds: the builder gets only the findings, and reviewers only the new changes', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toSpec(repo, id);
    const calls: AgentRequest[] = [];
    const run = agent({
      'reviewer-code': (req, normal) => {
        if (ofRole(calls, 'reviewer-code').length > 1) return normal();
        return write(req.outputPath!, '## Summary\n- FINDING-ONE: empty state missing\n\nVERDICT: CHANGES\n');
      },
    }, calls);
    const job = await drive(repo, id, withSessions(run));
    assert.equal(job.stage, 'done', job.error);
    const [build1, build2] = ofRole(calls, 'builder');
    assert.equal(build2.sessionId, 's-builder');
    assert.match(build2.prompt, /FINDING-ONE/);
    assert.doesNotMatch(build2.prompt, /### Skill:/);
    assert.ok(build2.prompt.length < build1.prompt.length);
    const [code1, code2] = ofRole(calls, 'reviewer-code');
    const reviewed = job.reviews!['round-1/review-code.md'].head;
    assert.ok(code1.prompt.includes(`git diff ${job.baseSha}..HEAD`));
    assert.ok(code2.prompt.includes(`git diff ${reviewed}..HEAD`));
    assert.match(code2.prompt, /FINDING-ONE/);
    assert.match(code2.prompt, /Security|security/);
    assert.ok(ofRole(calls, 'reviewer-design')[1].prompt.includes(`git diff ${reviewed}..HEAD`));
  });
});

test('rounds: after human feedback the next review looks at everything again', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toSpec(repo, id);
    await drive(repo, id, withSessions(agent({ approver: (req) => write(req.outputPath!, '## Summary\n- no\n\nDECISION: ESCALATE\nQUESTION: ok?\n') })));
    await feedbackJob(repo, id, 'HUMAN-WISH');
    const calls: AgentRequest[] = [];
    const job = await drive(repo, id, withSessions(agent({}, calls)));
    assert.equal(job.stage, 'done', job.error);
    assert.match(ofRole(calls, 'builder')[0].prompt, /HUMAN-WISH/);
    assert.ok(ofRole(calls, 'reviewer-code')[0].prompt.includes(`git diff ${job.baseSha}..HEAD`));
  });
});

test('rounds: when the builder session is gone, a new one gets the full prompt', async () => {
  await withRepo(async (repo, env) => {
    const id = brief(repo, env);
    await toSpec(repo, id);
    const calls: AgentRequest[] = [];
    let reviews = 0;
    const job = await drive(repo, id, withSessions(agent({
      builder: (req, normal) => {
        if (req.sessionId) throw new Error('session not found');
        normal();
      },
      'reviewer-code': (req, normal) => (reviews++ === 0 ? write(req.outputPath!, '## Summary\n- x\n\nVERDICT: CHANGES\n') : normal()),
    }, calls)));
    assert.equal(job.stage, 'done', job.error);
    const last = ofRole(calls, 'builder').at(-1)!;
    assert.equal(last.sessionId, undefined);
    assert.match(last.prompt, /### Spec \(approved\)/);
  });
});

test('gate report: passed commands and repeated evidence are left out, failures stay', async () => {
  await withRepo(async (_repo, env) => {
    const report = (status: string): string =>
      `## Summary\n- x\n\n## Result\nStatus: ${status}\n\n## Commands\n### \`lint\`\nstdout:\nOUTPUT\n## Browser smoke\nfake heading in output\n\n## Browser smoke\nRoutes: /\n\n## Evidence\n\`\`\`json\n{"stdout":"AGAIN"}\n\`\`\`\n`;
    const file = path.join(env.root, 'gate.md');
    write(file, report('PASS'));
    const passed = gateSummary(file);
    assert.doesNotMatch(passed, /OUTPUT|AGAIN/);
    assert.match(passed, /Routes: \//);
    assert.ok(passed.includes(`Full report: ${file}`));
    write(file, report('FAIL'));
    assert.match(gateSummary(file), /OUTPUT/);
    assert.doesNotMatch(gateSummary(file), /AGAIN/);
    assert.equal(gateSummary(path.join(env.root, 'none.md')), '');
  });
});
