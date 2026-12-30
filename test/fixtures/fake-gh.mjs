// Fake GitHub CLI used by tests. State lives in FAKE_GH_DIR/state.json.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.FAKE_GH_DIR;
if (!dir) {
  process.stderr.write('FAKE_GH_DIR is not set\n');
  process.exit(2);
}
fs.mkdirSync(dir, { recursive: true });
const stateFile = path.join(dir, 'state.json');
let state = {
  auth: true,
  operator: 'operator',
  nextPrNumber: 42,
  issues: [],
  comments: {},
  prs: [],
  createdLabels: [],
  calls: [],
};
if (fs.existsSync(stateFile)) {
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) };
  } catch {
    /* start fresh */
  }
}

const argv = process.argv.slice(2);
state.calls.push(argv);

function save() {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

const VALUE_FLAGS = new Set([
  '--json',
  '--jq',
  '--label',
  '--state',
  '--limit',
  '--body',
  '--body-file',
  '--title',
  '--base',
  '--head',
  '--add-label',
  '--remove-label',
  '--color',
  '--description',
  '--repo',
  '--milestone',
  '--assignee',
]);

function parse(start) {
  const flags = {};
  const bools = [];
  const positionals = [];
  for (let i = start; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      if (VALUE_FLAGS.has(a)) {
        const v = argv[i + 1];
        i++;
        if (!flags[a]) flags[a] = [];
        flags[a].push(v);
      } else {
        bools.push(a);
      }
    } else {
      positionals.push(a);
    }
  }
  return { flags, bools, positionals };
}

function readBody(flags) {
  if (flags['--body-file']) {
    const f = flags['--body-file'][0];
    if (f === '-') return fs.readFileSync(0, 'utf8');
    return fs.readFileSync(f, 'utf8');
  }
  if (flags['--body']) return flags['--body'][0];
  return '';
}

function fatal(msg, code = 1) {
  save();
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}

const cmd = argv[0];

if (cmd === '--version') {
  process.stdout.write('gh version 2.0.0-fake\n');
  process.exit(0);
}

if (cmd === 'auth' && argv[1] === 'status') {
  if (state.auth) {
    process.stdout.write('github.com\n  Logged in to github.com account operator\n');
    process.exit(0);
  }
  fatal('You are not logged into any GitHub hosts.');
}

if (cmd === 'api' && argv[1] === 'user') {
  process.stdout.write(`${JSON.stringify({ login: state.operator })}\n`);
  process.exit(0);
}

if (cmd === 'label' && argv[1] === 'create') {
  const name = argv[2];
  if (!state.createdLabels.includes(name)) state.createdLabels.push(name);
  save();
  process.exit(0);
}

if (cmd === 'issue' && argv[1] === 'list') {
  const { flags } = parse(2);
  const want = flags['--label'] ? flags['--label'][0] : undefined;
  const issues = state.issues
    .filter((i) => (i.state ?? 'open') === 'open')
    .filter((i) => !want || (i.labels || []).includes(want))
    .map((i) => ({
      number: i.number,
      title: i.title,
      body: i.body ?? '',
      url: i.url ?? `https://github.com/acme/demo/issues/${i.number}`,
      author: { login: i.author ?? 'alice' },
      labels: (i.labels || []).map((name) => ({ name })),
    }));
  process.stdout.write(`${JSON.stringify(issues)}\n`);
  process.exit(0);
}

if (cmd === 'issue' && argv[1] === 'view') {
  const n = Number(argv[2]);
  const issue = state.issues.find((i) => i.number === n);
  if (!issue) fatal(`issue #${n} not found`);
  process.stdout.write(
    `${JSON.stringify({ author: { login: issue.author ?? 'alice' }, comments: state.comments[String(n)] || [] })}\n`,
  );
  process.exit(0);
}

if (cmd === 'issue' && argv[1] === 'comment') {
  const n = Number(argv[2]);
  const { flags } = parse(3);
  const body = readBody(flags);
  const key = String(n);
  if (!state.comments[key]) state.comments[key] = [];
  state.comments[key].push({ author: { login: state.operator }, body, createdAt: new Date().toISOString() });
  save();
  process.stdout.write(`https://github.com/acme/demo/issues/${n}#issuecomment-${state.comments[key].length}\n`);
  process.exit(0);
}

if (cmd === 'issue' && argv[1] === 'edit') {
  const n = Number(argv[2]);
  const issue = state.issues.find((i) => i.number === n);
  if (!issue) fatal(`issue #${n} not found`);
  const { flags } = parse(3);
  const labels = new Set(issue.labels || []);
  for (const label of flags['--add-label'] || []) {
    for (const part of String(label).split(',')) labels.add(part.trim());
  }
  for (const label of flags['--remove-label'] || []) {
    for (const part of String(label).split(',')) labels.delete(part.trim());
  }
  issue.labels = [...labels];
  save();
  process.exit(0);
}

if (cmd === 'pr' && argv[1] === 'create') {
  const { flags, bools } = parse(2);
  const number = state.nextPrNumber ?? 42;
  state.nextPrNumber = number + 1;
  const body = readBody(flags);
  const pr = {
    number,
    url: `https://github.com/acme/demo/pull/${number}`,
    base: flags['--base'] ? flags['--base'][0] : 'main',
    head: flags['--head'] ? flags['--head'][0] : '',
    title: flags['--title'] ? flags['--title'][0] : '',
    body,
    draft: bools.includes('--draft'),
    ready: false,
    merged: false,
    closed: false,
    mergeMethod: undefined,
  };
  state.prs.push(pr);
  save();
  process.stdout.write(`${pr.url}\n`);
  process.exit(0);
}

if (cmd === 'pr' && argv[1] === 'ready') {
  const n = Number(argv[2]);
  const pr = state.prs.find((p) => p.number === n);
  if (!pr) fatal(`pr #${n} not found`);
  pr.ready = true;
  pr.draft = false;
  save();
  process.exit(0);
}

if (cmd === 'pr' && argv[1] === 'merge') {
  const n = Number(argv[2]);
  const pr = state.prs.find((p) => p.number === n);
  if (!pr) fatal(`pr #${n} not found`);
  if (state.failMerge) fatal(`GraphQL: Pull request #${n} is not mergeable (fake failure)`);
  if (argv.includes('--squash')) pr.mergeMethod = 'squash';
  else if (argv.includes('--merge')) pr.mergeMethod = 'merge';
  else if (argv.includes('--rebase')) pr.mergeMethod = 'rebase';
  pr.merged = true;
  save();
  process.stdout.write(`Merged pull request #${n}\n`);
  process.exit(0);
}

if (cmd === 'pr' && argv[1] === 'close') {
  const n = Number(argv[2]);
  const pr = state.prs.find((p) => p.number === n);
  if (!pr) fatal(`pr #${n} not found`);
  pr.closed = true;
  save();
  process.stdout.write(`Closed pull request #${n}\n`);
  process.exit(0);
}

fatal(`fake gh: unsupported command: ${argv.join(' ')}`, 2);
