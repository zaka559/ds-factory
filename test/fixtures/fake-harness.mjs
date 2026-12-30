// Fake OpenCode / Claude Code harness used by tests.
// Role behavior is driven by markers the ds-factory embeds in every prompt and by
// an optional control.json inside FAKE_FACTORY_DIR.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const isOpencode = argv.includes('--file');
const kind = isOpencode ? 'opencode' : 'claude';

let prompt = '';
if (isOpencode) {
  const idx = argv.indexOf('--file');
  const file = idx >= 0 ? argv[idx + 1] : '';
  prompt = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
} else {
  prompt = fs.readFileSync(0, 'utf8');
}

function marker(name) {
  const m = prompt.match(new RegExp(`^${name}=(.*)$`, 'm'));
  return m ? m[1].trim() : '';
}

const role = marker('DS_FACTORY_ROLE');
const jobDir = marker('DS_FACTORY_JOB_DIR');
const taskId = marker('DS_FACTORY_TASK');
const round = Number(marker('DS_FACTORY_ROUND') || '1');
const output = marker('DS_FACTORY_OUTPUT');
const referencesDir = marker('DS_FACTORY_REFERENCES');

const ctrlDir = process.env.FAKE_FACTORY_DIR || '';
const ctrlFile = ctrlDir ? path.join(ctrlDir, 'control.json') : '';
let control = {};
if (ctrlFile && fs.existsSync(ctrlFile)) {
  try {
    control = JSON.parse(fs.readFileSync(ctrlFile, 'utf8'));
  } catch {
    control = {};
  }
}

const countsDir = ctrlDir ? path.join(ctrlDir, 'counts') : '';
if (countsDir) fs.mkdirSync(countsDir, { recursive: true });
const countFile = countsDir ? path.join(countsDir, `${role}.txt`) : '';
let prevCount = 0;
if (countFile && fs.existsSync(countFile)) prevCount = Number(fs.readFileSync(countFile, 'utf8').trim() || '0');
if (countFile) fs.writeFileSync(countFile, String(prevCount + 1));
const attempt = prevCount + 1;

if (ctrlDir) {
  fs.appendFileSync(
    path.join(ctrlDir, 'invocations.jsonl'),
    `${JSON.stringify({ role, kind, attempt, argv, cwd: process.cwd(), round, task: taskId, session: argv.includes('--session') ? argv[argv.indexOf('--session') + 1] : argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : undefined })}\n`,
  );
}

function seq(value, index) {
  if (Array.isArray(value)) return value[Math.min(index, value.length - 1)];
  return value;
}

function emit(text) {
  if (isOpencode) {
    process.stdout.write(
      `${JSON.stringify({ type: 'text', sessionID: `fake-session-${role}-${kind}`, text, usage: { total_tokens: 123, cost: 0.01 } })}\n`,
    );
  } else {
    process.stdout.write(
      `${JSON.stringify({ type: 'result', result: text, session_id: `fake-session-${role}-${kind}`, total_cost_usd: 0.02, usage: { input_tokens: 10, output_tokens: 20 } })}\n`,
    );
  }
}

function failNow() {
  if (!control.fail) return false;
  const spec = control.fail[role];
  if (spec === 'always') return true;
  return typeof spec === 'number' && prevCount < spec;
}

// --- Side-effect simulations for violation tests -----------------------------
if (control.touchReferences === role) {
  if (referencesDir) fs.writeFileSync(path.join(referencesDir, 'tampered-by-agent.txt'), 'tampered\n');
}
if (control.touchWorktree === role) {
  fs.writeFileSync(path.join(process.cwd(), 'stray-agent-file.txt'), 'stray\n');
}
if (control.extraFile && (control.extraFile === role || control.extraFile[role])) {
  const rel = typeof control.extraFile === 'object' ? control.extraFile[role] : `${role}-extra.md`;
  fs.writeFileSync(path.join(jobDir, rel), 'out of scope\n');
}

if (failNow()) {
  process.stderr.write(`fake harness failure for ${role} attempt ${attempt}\n`);
  process.exit(1);
}

function badOutputNow() {
  const spec = control.badOutput ? control.badOutput[role] : undefined;
  if (spec === 'always') return true;
  return typeof spec === 'number' && prevCount < spec;
}

const bad = badOutputNow();

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

switch (role) {
  case 'intake': {
    const file = path.join(jobDir, 'intake.md');
    if (bad) {
      write(file, '## Summary\n- Broken intake output without a JSON contract\n');
      break;
    }
    const spec = seq(control.intake, prevCount) || {};
    const result = {
      decision: 'ACCEPT',
      risk: 'low',
      surfaces: ['ui'],
      scope: 'Implement the requested UI',
      design_kind: 'extend',
      ...spec,
    };
    if (result.decision === 'NEEDS-INFO' && !result.questions) result.questions = ['What brand color should be used?'];
    if (result.decision === 'REJECT' && !result.reason) result.reason = 'Out of scope for the ds-factory';
    write(
      file,
      ['## Summary', `- Reviewed the request`, `- Decision: ${result.decision}`, '', '```json', JSON.stringify(result, null, 2), '```', ''].join('\n'),
    );
    break;
  }
  case 'planner': {
    const file = path.join(jobDir, 'plan.md');
    if (bad) {
      write(file, '## Summary\n- Broken plan output without a task JSON block\n');
      break;
    }
    const tasks = [
      {
        id: 'T1',
        title: 'Home page',
        goal: 'Design the home page',
        deliverable: 'Editable design plus desktop and mobile previews',
        tool: 'pen.dev',
        done_when: 'Preview shows the hero, features and primary call to action',
        app_routes: ['/'],
      },
      {
        id: 'T2',
        title: 'Settings page',
        goal: 'Design the settings page',
        deliverable: 'Editable design plus desktop and mobile previews',
        tool: 'pen.dev',
        done_when: 'Preview shows grouped settings with clear labels',
        app_routes: [],
      },
    ];
    write(
      file,
      [
        '## Summary',
        `- Planned ${tasks.length} design task(s)`,
        '- Audited the existing project',
        '',
        ...tasks.map((t) => `## ${t.id} — ${t.title}\n${t.goal}\n`),
        '```json',
        JSON.stringify({ tasks }, null, 2),
        '```',
        '',
      ].join('\n'),
    );
    break;
  }
  case 'designer': {
    const taskDir = path.join(jobDir, 'design', taskId);
    write(
      path.join(taskDir, 'notes.md'),
      [
        '## Summary',
        `- Designed ${taskId}: layout, hierarchy and states`,
        '- Decisions: clear hero, consistent spacing scale, accessible contrast',
        '- Tool: pen.dev',
        `- Source: https://pen.dev/design/${path.basename(jobDir)}/${taskId}`,
        '',
        '## References used: none',
        '',
      ].join('\n'),
    );
    write(path.join(taskDir, 'previews', '01-desktop.png'), Buffer.from(PNG_1X1, 'base64'));
    break;
  }
  case 'spec-writer': {
    const file = path.join(jobDir, 'spec.md');
    if (bad) {
      write(file, '## Summary\n- Broken spec without a design hash\n');
      break;
    }
    const m = prompt.match(/Approved design hash:\s*([0-9a-f]{64})/);
    const hash = m ? m[1] : 'missing';
    write(
      file,
      [
        '## Summary',
        '- Wrote the build specification from the approved plan and design',
        '',
        '## Problem',
        'The requested UI is missing.',
        '',
        '## Solution',
        'Implement the approved design for every task.',
        '',
        '## User Stories',
        '1. As a user I can use the approved screens.',
        '',
        '## Implementation Decisions',
        '- Follow the approved previews and notes.',
        '',
        '## Testing Decisions',
        '- Config checks and browser smoke must pass for all app routes.',
        '',
        '## Out of Scope',
        '- Deployment.',
        '',
        `Design hash: ${hash}`,
        '',
      ].join('\n'),
    );
    break;
  }
  case 'builder': {
    const git = (args) => spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8', windowsHide: true });
    write(path.join(jobDir, 'build.md'), ['## Summary', `- Implemented approved design in round ${round}`, '- Ran project checks', ''].join('\n'));
    write(path.join(process.cwd(), 'gate-status.json'), `${JSON.stringify({ round, job: path.basename(jobDir) })}\n`);
    write(path.join(process.cwd(), 'src', `change-round-${round}.txt`), `round ${round} ${Date.now()}\n`);
    git(['add', '-A']);
    git(['commit', '-m', `feat: ds-factory build round ${round}`]);
    break;
  }
  case 'reviewer-code': {
    const file = output || path.join(jobDir, `round-${round}`, 'review-code.md');
    if (bad) {
      write(file, '## Summary\n- Broken review without a verdict\n');
      break;
    }
    const verdict = seq(control.reviewerCode ?? 'PASS', prevCount);
    write(
      file,
      [
        '## Summary',
        `- Reviewed the round ${round} diff`,
        `- Verdict: ${verdict}`,
        '',
        verdict === 'CHANGES' ? '- Major: missing empty state required by spec' : '- No blocking findings',
        '',
        `VERDICT: ${verdict}`,
        '',
      ].join('\n'),
    );
    break;
  }
  case 'reviewer-design': {
    const file = output || path.join(jobDir, `round-${round}`, 'review-design.md');
    if (bad) {
      write(file, '## Summary\n- Broken design review\n');
      break;
    }
    const verdict = seq(control.reviewerDesign ?? 'PASS', prevCount);
    write(
      file,
      [
        '## Summary',
        `- Compared the round ${round} implementation with approved previews`,
        `- Verdict: ${verdict}`,
        '',
        verdict === 'CHANGES' ? '- Major: spacing does not match approved preview' : '- No blocking visual findings',
        '',
        `VERDICT: ${verdict}`,
        '',
      ].join('\n'),
    );
    break;
  }
  case 'approver': {
    const file = output || path.join(jobDir, 'decision.md');
    if (bad) {
      write(file, '## Summary\n- Broken approver output\n');
      break;
    }
    const decision = seq(control.approver ?? 'APPROVE', prevCount);
    write(
      file,
      [
        '## Summary',
        `- Reviewed evidence and decided: ${decision}`,
        '',
        decision === 'APPROVE'
          ? 'All checks pass and both reviewers approved.'
          : 'Evidence is unclear; a human should decide.\n\nDECISION: ESCALATE\nQUESTION: Should the pricing page use annual billing copy?',
        ...(decision === 'APPROVE' ? ['', 'DECISION: APPROVE'] : []),
        '',
      ].join('\n'),
    );
    break;
  }
  default:
    process.stderr.write(`fake harness: unknown role "${role}"\n`);
    process.exit(3);
}

emit(`fake ${role} done`);
