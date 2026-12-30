// The dashboard page: one self-contained document, no network requests except to this server.
// String.raw keeps backslashes, so the script below must not contain backticks or "${".
export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ds-factory Dashboard</title>
<style>
  :root {
    color-scheme: light;
    --paper: #ffffff; --field: #f5f6f9; --line: #e4e7ed;
    --tint-blue: #dbe5ff; --tint-violet: #f0dffb; --tint-orange: #ffebcf; --tint-cyan: #d3f0f7; --tint-red: #ffdfe0; --tint-green: #d8f3e5;
    --blue: #4f7df3; --violet: #b04bdc; --orange: #f0981c; --cyan: #2aa5c6; --red: #e5484d; --green: #45b883;
    --accent: #2b54e6; --ink: #1c2030; --ink-soft: #595f70;
    --body: Inter, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    --mono: "Cascadia Code", ui-monospace, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 14px/1.5 var(--body); }
  button, input, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; }
  h1, h2, h3, p { margin: 0; }
  h1, h2, h3 { font-weight: 600; line-height: 1.35; }
  a { color: var(--accent); }
  svg.i { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .app { padding: 20px 28px 32px; }
  .top { display: flex; align-items: center; gap: 10px 18px; flex-wrap: wrap; min-height: 36px; padding-bottom: 6px; }
  h1 { font-size: 18px; }
  .status { display: flex; align-items: center; gap: 8px; color: var(--ink-soft); }
  .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--tone, var(--ink-soft)); }
  .status .dot { width: 8px; height: 8px; background: var(--line); box-shadow: 0 0 0 1px var(--ink-soft); }
  .running .status .dot { background: var(--green); box-shadow: 0 0 0 3px var(--tint-green); }
  .offline .status .dot { background: var(--red); box-shadow: 0 0 0 3px var(--tint-red); }
  .btn { display: inline-flex; align-items: center; gap: 8px; min-height: 36px; padding: 6px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); font-weight: 500; }
  .btn:hover { background: var(--field); }
  .btn.go { border-color: var(--accent); background: var(--accent); color: var(--paper); }
  .btn.go:hover { filter: brightness(1.1); }
  .btn.icon { justify-content: center; width: 36px; padding: 0; color: var(--ink-soft); }
  .btn.icon:hover { color: var(--accent); }
  .btn:disabled { opacity: .55; cursor: wait; }
  .top .btn { margin-left: auto; }

  .bar { display: flex; align-items: center; gap: 0 22px; flex-wrap: wrap; border-bottom: 1px solid var(--line); }
  .tab { display: flex; align-items: center; gap: 7px; min-height: 50px; margin-bottom: -1px; padding: 0 2px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--ink-soft); font-weight: 500; }
  .tab:hover { color: var(--ink); }
  .tab[aria-pressed="true"] { border-color: var(--accent); color: var(--ink); }
  .tab[aria-pressed="true"] svg { color: var(--accent); }
  .num { min-width: 20px; padding: 0 6px; border-radius: 10px; background: var(--field); color: var(--ink-soft); font-size: 12px; line-height: 20px; text-align: center; }
  .num.hot { background: var(--tint-orange); color: var(--ink); }
  .tools { display: flex; gap: 12px; margin-left: auto; padding: 7px 0; }
  .search { display: flex; align-items: center; gap: 8px; width: 230px; padding: 0 12px; border-radius: 8px; background: var(--field); color: var(--ink-soft); }
  .search:focus-within { outline: 2px solid var(--accent); }
  .search input { width: 100%; min-height: 36px; border: 0; outline: 0; background: none; color: var(--ink); }
  .search input::placeholder { color: var(--ink-soft); opacity: 1; }
  .view { display: flex; }
  .view button { display: grid; place-items: center; width: 36px; height: 36px; border: 1px solid var(--line); background: var(--paper); color: var(--ink-soft); }
  .view button:first-child { border-radius: 8px 0 0 8px; }
  .view button:last-child { margin-left: -1px; border-radius: 0 8px 8px 0; }
  .view button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent); color: var(--paper); }

  .board { display: grid; grid-template-columns: repeat(6, minmax(190px, 1fr)); gap: 16px; margin: 0 -28px; padding: 20px 28px 12px; overflow-x: auto; }
  .col { min-width: 0; }
  .col-head { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 12px; border-radius: 8px; background: var(--field); }
  .col-head h2 { font-size: 14px; font-weight: 500; }
  .col-head .num { background: var(--paper); }
  .cards { display: grid; gap: 8px; margin-top: 8px; }
  .card { display: block; width: 100%; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--paper); text-align: left; }
  .card:hover { border-color: var(--accent); }
  .name { display: block; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
  .ago { display: block; margin-bottom: 10px; color: var(--ink-soft); font-size: 13px; }
  .fact { display: flex; align-items: center; gap: 9px; margin-top: 7px; color: var(--ink-soft); font-size: 13px; }
  .fact.you { color: var(--ink); font-weight: 600; }
  .why { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; margin-top: 5px; overflow: hidden; overflow-wrap: anywhere; font-size: 13px; }
  .card img { display: block; width: 100%; aspect-ratio: 2; margin-top: 11px; border: 1px solid var(--line); border-radius: 6px; object-fit: cover; object-position: top; }
  .more { justify-self: start; padding: 4px 2px; border: 0; background: none; color: var(--accent); font-weight: 500; }

  .board.list { display: block; }
  .list .col { margin-bottom: 20px; }
  .list .col:not(:has(.card)) { display: none; }
  .list .cards { gap: 0; border: 1px solid var(--line); border-radius: 10px; }
  .list .card { display: grid; grid-template-columns: minmax(0, 1fr) 200px 180px; align-items: center; gap: 0 20px; border: 0; border-radius: 10px; }
  .list .card + .card { border-top: 1px solid var(--line); border-radius: 0; }
  .list .card:hover { background: var(--field); }
  .list .card img { display: none; }
  .list .fact, .list .ago { margin: 0; }
  .list .why { grid-row: 2; grid-column: 1; -webkit-line-clamp: 1; margin-top: 2px; }
  .list .more { padding: 10px 12px; }

  .empty { max-width: 520px; margin: 11vh auto; text-align: center; }
  .empty h2 { font-size: 18px; margin-bottom: 4px; }
  .empty p { color: var(--ink-soft); }
  .empty .cmd { justify-content: center; }
  .cmd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
  .cmd code { min-width: 0; padding: 7px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--field); font: 13px/1.55 var(--mono); overflow-wrap: anywhere; }

  .sheet { width: min(880px, 100vw); max-width: none; height: 100dvh; max-height: none; margin: 0 0 0 auto; padding: 0; border: 0; background: var(--paper); color: inherit; overflow-y: auto; box-shadow: 0 0 60px rgb(60 80 120 / .25); }
  .sheet:focus { outline: none; }
  body:has(.sheet[open]) { overflow: hidden; }
  .sheet::backdrop { background: var(--line); opacity: .7; }
  .sheet[open] { animation: enter .2s ease-out; }
  @keyframes enter { from { transform: translateX(32px); opacity: 0; } }
  .sheet-top { position: relative; padding: 24px 76px 20px 28px; border-bottom: 1px solid var(--line); }
  .sheet-top h2 { font-size: 20px; overflow-wrap: anywhere; }
  .facts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 18px; margin-top: 9px; color: var(--ink-soft); }
  .chip { display: inline-flex; align-items: center; gap: 7px; padding: 2px 11px 2px 9px; border-radius: 12px; background: var(--tint); color: var(--ink); font-weight: 500; }
  .chip .dot { width: 8px; height: 8px; background: var(--state); }
  .close { position: absolute; top: 20px; right: 24px; display: grid; place-items: center; width: 36px; height: 36px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); }
  .close:hover { background: var(--field); }
  .part { padding: 24px 28px 0; }
  .part:last-child { padding-bottom: 40px; }
  .part h3 { margin-bottom: 6px; font-size: 16px; }
  .part p { max-width: 72ch; overflow-wrap: anywhere; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 12px; }
  label.ask { display: block; margin-top: 18px; font-weight: 500; }
  textarea { display: block; width: 100%; min-height: 88px; margin-top: 6px; padding: 10px 12px; border: 1px solid var(--ink-soft); border-radius: 8px; background: var(--paper); resize: vertical; }
  .problem { margin-top: 10px; padding: 9px 12px; border-radius: 8px; background: var(--tint-red); }
  .problem:empty { display: none; }
  .shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 14px; margin-top: 10px; }
  .shots figure { margin: 0; }
  .shots img { display: block; width: 100%; height: 180px; object-fit: contain; border: 1px solid var(--line); border-radius: 10px; background: var(--field); }
  .shots figcaption { margin-top: 5px; font-size: 13px; color: var(--ink-soft); overflow-wrap: anywhere; }
  .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .tabs button { min-height: 32px; padding: 3px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); color: var(--ink-soft); }
  .tabs button:hover { background: var(--field); }
  .tabs button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent); color: var(--paper); }
  pre { margin: 12px 0 0; padding: 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--field); font: 13px/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
  .toast { position: fixed; inset: 20px auto auto 50%; margin: 0; padding: 10px 18px 10px 14px; max-width: min(560px, calc(100vw - 32px)); translate: -50% 0; border: 0; border-radius: 12px; background: var(--ink); color: var(--paper); box-shadow: 0 12px 32px -8px rgb(60 80 120 / .5); overflow-wrap: anywhere; }
  .toast:popover-open { display: flex; align-items: baseline; gap: 10px; }
  .toast .dot { width: 9px; height: 9px; background: var(--green); }
  .toast.bad .dot { background: var(--red); }

  @media (max-width: 760px) {
    .app { padding: 18px 16px 28px; }
    .bar { gap: 0 18px; }
    .tools { width: 100%; margin: 0; padding: 12px 0; }
    .search { flex: 1; width: auto; }
    .board { grid-template-columns: repeat(6, 76vw); margin: 0 -16px; padding: 16px 16px 12px; scroll-snap-type: x proximity; scroll-padding: 16px; }
    .col { scroll-snap-align: start; }
    .list .card { grid-template-columns: minmax(0, 1fr); }
    .list .fact { margin: 7px 0 0; }
    .list .why { grid-row: auto; }
    .part { padding: 20px 16px 0; }
    .sheet-top { padding: 18px 64px 16px 16px; }
    .close { top: 14px; right: 14px; }
  }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
</style>
</head>
<body>
<div class="app">
  <header class="top">
    <h1>Jobs</h1>
    <div class="status" role="status"><span class="dot"></span><span id="status">Connecting</span></div>
    <button type="button" class="btn go" id="run" data-copy="npx ds-factory run" hidden>Copy run command</button>
  </header>
  <div class="bar">
    <button type="button" class="tab" data-filter="all"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h3.5v10H2zM6.5 3H10v6.5H6.5zM11 3h3v8h-3z"/></svg>All jobs <span class="num" id="n-all"></span></button>
    <button type="button" class="tab" data-filter="you"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5" r="2.7"/><path d="M2.5 14c.5-3 2.7-4.5 5.5-4.5s5 1.5 5.5 4.5"/></svg>Needs you <span class="num" id="n-you"></span></button>
    <button type="button" class="tab" data-filter="agents"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/></svg>With agents <span class="num" id="n-agents"></span></button>
    <div class="tools">
      <label class="search"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/></svg><input id="search" type="search" placeholder="Search jobs" aria-label="Search jobs" autocomplete="off"></label>
      <div class="view">
        <button type="button" data-view="list" aria-label="List view"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 4H14M5.5 8H14M5.5 12H14M2 4h.5M2 8h.5M2 12h.5"/></svg></button>
        <button type="button" data-view="board" aria-label="Board view"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12v10H2zM6 3v10M10 3v10"/></svg></button>
      </div>
    </div>
  </div>
  <main id="main"></main>
</div>
<dialog class="sheet" id="sheet" aria-labelledby="sheet-title"></dialog>
<div class="toast" id="toast" role="status" popover="manual"></div>
<script>
'use strict';
const TOKEN = new URLSearchParams(location.search).get('token') || '';
const COLUMNS = [
  { name: 'Intake', tone: 'blue', stages: ['intake', 'needs-info'] },
  { name: 'Plan', tone: 'violet', stages: ['plan', 'plan-review'] },
  { name: 'Design', tone: 'orange', stages: ['design', 'design-review'] },
  { name: 'Build', tone: 'cyan', stages: ['spec', 'build', 'gate', 'review', 'approve', 'delivering'] },
  { name: 'Stopped', tone: 'red', stages: ['needs-human'] },
  { name: 'Finished', tone: 'green', stages: ['done', 'rejected'] },
];
const YOURS = ['needs-info', 'plan-review', 'design-review', 'needs-human'];
const STAGES = { intake: 'Reading the brief', 'needs-info': 'Waiting for your answer', plan: 'Planning', 'plan-review': 'Plan ready to check', design: 'Designing', 'design-review': 'Design ready to check', spec: 'Writing the spec', build: 'Building', gate: 'Running checks', review: 'In review', approve: 'Final approval', delivering: 'Delivering', 'needs-human': 'Stopped', done: 'Delivered', rejected: 'Rejected' };
const REASONS = {
  'agent-error': 'The agent failed or stopped before it finished.',
  'agent-violation': 'The agent changed files it is not allowed to change.',
  'approval-invalid': 'The approved plan or design changed after you approved it.',
  'approver-escalated': 'The approver agent wants your decision.',
  'max-rounds': 'The work did not pass its checks in the allowed number of rounds.',
  'plan-invalid': 'The plan is not valid.',
  'worktree-create-failed': 'The working copy for this job could not be created.',
};
const DOCS = { 'intake.md': 'Intake', 'plan.md': 'Plan', 'spec.md': 'Spec', 'build.md': 'Build notes', 'decision.md': 'Decision', 'gate.md': 'checks', 'review-code.md': 'code review', 'review-design.md': 'design review' };
const HISTORY = 5;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const columnOf = (job) => COLUMNS.find((c) => c.stages.includes(job.stage)) || COLUMNS[4];
const FINISHED = COLUMNS[5];
/** The chip color says the column; its dot says who has the job: you, an agent, or nobody. */
const colors = (job) => {
  const tone = columnOf(job).tone;
  return '--tint:var(--tint-' + tone + ');--state:var(--' + (job.stage === 'needs-human' || job.stage === 'rejected' ? 'red' : isYours(job) ? 'orange' : isFinished(job) ? 'green' : 'blue') + ')';
};
/** "0001" for "0001-the-title-again". Commands accept it, unless two jobs share the number. */
const shortId = (job) => {
  const number = /^\d+(?=-)/.exec(job.id)?.[0];
  return number && jobs.filter((j) => j.id.startsWith(number)).length === 1 ? number : job.id;
};
const reasonOf = (job) => REASONS[job.reason] || job.reason || '';
const command = (text) => '<div class="cmd"><code>' + esc(text) + '</code><button type="button" class="btn icon" data-copy="' + esc(text) + '" aria-label="Copy command" title="Copy command">' + icon(ICONS.copy) + '</button></div>';

let jobs = [], running = false, allDone = false, filter = 'all', view = localStorage.getItem('ds-factory-view') === 'list' ? 'list' : 'board';
let selected = null, detail = null, detailKey = '', activeFile = null;
const drafts = new Map(); // text that was typed but not sent, per job

async function api(url, options = {}) {
  const headers = {};
  if (options.method === 'POST') { headers['content-type'] = 'application/json'; headers['x-ds-factory-token'] = TOKEN; }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({ error: 'The dashboard server sent an unreadable answer.' }));
  if (!res.ok) throw new Error(data.error || 'Request failed: ' + res.status);
  return data;
}

/** Replaces the content only when it changed, and keeps keyboard focus on the same control. */
function paint(el, html) {
  if (el.painted === html) return;
  const key = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  el.innerHTML = el.painted = html;
  if (key) el.querySelector('[data-key="' + CSS.escape(key) + '"]')?.focus();
}

const isYours = (job) => YOURS.includes(job.stage);
const isFinished = (job) => FINISHED.stages.includes(job.stage);
const FILTERS = { all: () => true, you: isYours, agents: (job) => !isYours(job) && !isFinished(job) };

function where(job) {
  if (job.stage === 'design' && job.taskCount > 1) return 'Designing task ' + (job.taskIndex + 1) + ' of ' + job.taskCount;
  return STAGES[job.stage] + (job.round > 1 && columnOf(job).name === 'Build' ? ', round ' + job.round : '');
}

function ago(iso) {
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!(min >= 1)) return 'Just now';
  if (min < 60) return min + ' min ago';
  if (min < 1440) return Math.floor(min / 60) + ' h ago';
  return count(Math.floor(min / 1440), 'day') + ' ago';
}

const icon = (d) => '<svg class="i" viewBox="0 0 16 16" aria-hidden="true">' + d + '</svg>';
const ICONS = { copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>', you: '<circle cx="8" cy="8" r="6"/><path d="M8 4.7v4M8 11.2v.1"/>', agent: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>', done: '<path d="m3 8.5 3.2 3.2L13 5"/>', rejected: '<path d="m4 4 8 8M12 4l-8 8"/>', tasks: '<path d="M2.5 2.5h11v11h-11zM5 8l2 2 4-4"/>' };

function card(job) {
  const kind = isYours(job) ? 'you' : isFinished(job) ? job.stage : 'agent';
  const why = job.stage === 'needs-info' ? job.question : job.stage === 'needs-human' ? job.question || reasonOf(job) : '';
  return '<button type="button" class="card" data-key="' + esc(job.id) + '" data-job="' + esc(job.id) + '">' +
    '<span><span class="name">' + esc(job.title) + '</span><span class="ago">' + ago(job.updatedAt) + '</span></span>' +
    '<span class="fact' + (kind === 'you' ? ' you' : '') + '">' + icon(ICONS[kind]) + '<span>' + esc(where(job)) + '</span></span>' +
    (why ? '<span class="why">' + esc(why) + '</span>' : '') +
    (job.taskCount ? '<span class="fact">' + icon(ICONS.tasks) + '<span>' + job.approvedCount + ' of ' + count(job.taskCount, 'design') + ' approved' + '</span></span>' : '') +
    (job.cover ? '<img src="' + esc(job.cover) + '" alt="">' : '') + '</button>';
}

function column(col, shown) {
  const here = shown.filter((j) => columnOf(j) === col).sort((a, b) => isYours(b) - isYours(a) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const visible = col === FINISHED && !allDone ? here.slice(0, HISTORY) : here;
  return '<section class="col"><div class="col-head"><span class="dot" style="--tone:var(--' + col.tone + ')"></span><h2>' + col.name + '</h2><span class="num">' + here.length + '</span></div><div class="cards">' +
    visible.map(card).join('') + (visible.length < here.length ? '<button type="button" class="more" data-more>Show all ' + here.length + '</button>' : '') + '</div></section>';
}

function render() {
  for (const name of Object.keys(FILTERS)) $('n-' + name).textContent = jobs.filter(FILTERS[name]).length;
  $('n-you').classList.toggle('hot', jobs.some(isYours));
  document.querySelectorAll('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === filter)));
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  $('run').hidden = running || !jobs.some(FILTERS.agents);
  const words = $('search').value.trim().toLowerCase();
  const shown = jobs.filter((j) => FILTERS[filter](j) && (j.title + ' ' + j.id).toLowerCase().includes(words));
  const empty = (title, body) => '<div class="empty"><h2>' + title + '</h2>' + body + '</div>';
  const left = document.querySelector('.board')?.scrollLeft || 0;
  paint($('main'), !jobs.length ? empty('Start your first job', '<p>Write a brief in a Markdown file, then hand it to ds-factory.</p>' + command('npx ds-factory brief <file>'))
    : !shown.length ? empty(words ? 'No job matches “' + esc(words) + '”' : filter === 'you' ? 'Nothing needs you right now' : 'The agents have no jobs right now', '<p>' + (words ? 'Search looks at titles and job ids.' : 'Your other jobs are under All jobs.') + '</p>')
    : '<div class="board ' + (view === 'list' ? 'list' : '') + '">' + COLUMNS.map((c) => column(c, shown)).join('') + '</div>');
  const board = document.querySelector('.board');
  if (board) board.scrollLeft = left;
}

async function poll() {
  try {
    const data = await api('/api/jobs');
    jobs = data.jobs; running = data.running;
    document.body.className = running ? 'running' : '';
    $('status').textContent = running ? 'Running' : 'Not running';
    render();
    if (selected) await loadDetail();
  } catch (err) {
    document.body.className = 'offline';
    $('status').textContent = err instanceof TypeError ? 'Disconnected. Start it again with npx ds-factory dashboard' : err.message;
  }
}

async function openJob(id) {
  selected = id; detail = null; detailKey = ''; activeFile = null;
  $('sheet').innerHTML = '';
  $('sheet').showModal();
  try { await loadDetail(); } catch (err) { if (selected === id) $('sheet').close(); toast(err.message, true); }
}

/** What the person decides about. When it changes, typed text may no longer fit. */
const stepOf = (job) => job.stage + ' ' + job.taskIndex + ' ' + job.round;

/** Redraws the panel, but not while the person types about the step that is shown. */
async function loadDetail() {
  const id = selected;
  const data = await api('/api/jobs/' + encodeURIComponent(id));
  if (id !== selected) return;
  const key = JSON.stringify(data);
  const moved = detail && stepOf(data.job) !== stepOf(detail.job);
  if (key === detailKey || (drafts.has(id) && detail && !moved)) return;
  detail = data; detailKey = key;
  if (!data.files.includes(activeFile)) activeFile = data.files.includes('plan.md') ? 'plan.md' : data.files[0] || null;
  renderSheet();
  if ($('message')) {
    $('message').value = drafts.get(id) || '';
    if (moved) $('problem').textContent = 'This job moved on. Check that your answer still fits, then send it again.';
  }
  await loadFile();
}

const part = (title, body) => '<section class="part">' + (title ? '<h3>' + title + '</h3>' : '') + body + '</section>';
const message = (label, action, button) => '<label class="ask" for="message">' + label + '</label><textarea id="message"></textarea><div class="row"><button type="button" class="btn" data-act="' + action + '">' + button + '</button></div><p class="problem" id="problem" role="alert"></p>';

function nextStep(job) {
  const cli = (verb, text) => command('npx ds-factory ' + verb + ' ' + shortId(job) + (text ? ' -m "' + text + '"' : ''));
  if (job.stage === 'plan-review' || job.stage === 'design-review') {
    const plan = job.stage === 'plan-review';
    const task = plan ? null : detail.tasks[job.taskIndex];
    return part(plan ? 'Is this plan right?' : 'Is this design right?',
      (task ? '<p>Task ' + (job.taskIndex + 1) + ' of ' + detail.tasks.length + ': ' + esc(task.title) + '</p>' : '') +
      '<div class="row"><button type="button" class="btn go" data-act="approve">' + (plan ? 'Approve plan' : 'Approve design') + '</button></div>' +
      message('What should change?', 'request-changes', 'Request changes'));
  }
  if (job.stage === 'needs-info') return part('Answer in your terminal', '<p>' + esc(job.question) + '</p>' + cli('reply', 'your answer'));
  if (job.stage === 'needs-human') return part('Why it stopped', '<p>' + esc(reasonOf(job)) + '</p>' + (job.question ? '<p>' + esc(job.question) + '</p>' : '') + (job.error ? '<pre>' + esc(job.error) + '</pre>' : '')) +
    part('What to do', (job.resumeStage ? '<p>Try the same step again:</p>' + cli('retry') : '') + message('Tell the builder what to fix', 'feedback', 'Send feedback') +
      '<p style="margin-top:20px">Start the design again, or drop the job:</p>' + cli('redesign', 'what to change') + cli('reject', 'reason'));
  if (job.stage === 'done' || job.stage === 'rejected') return job.reason ? part('', '<p>' + esc(reasonOf(job)) + '</p>') : '';
  return running ? '' : part('Ready to continue', command('npx ds-factory run ' + shortId(job)));
}

function docName(file) {
  const [dir, name] = file.includes('/') ? file.split('/') : ['', file];
  return dir ? dir.replace('round-', 'Round ') + ' ' + (DOCS[name] || name) : DOCS[name] || name;
}

function renderSheet() {
  const job = detail.job;
  const current = 'T' + (job.taskIndex + 1);
  const shots = [...detail.previews].sort((a, b) => (b.task === current) - (a.task === current));
  const facts = ['Job ' + shortId(job), job.issue ? 'Issue ' + job.issue : ''].filter(Boolean).map((f) => '<span>' + esc(f) + '</span>');
  if (/^https:\/\//.test(job.prUrl || '')) facts.push('<a href="' + esc(job.prUrl) + '" target="_blank" rel="noopener">Open pull request</a>');
  $('sheet').innerHTML =
    '<header class="sheet-top" style="' + colors(job) + '"><h2 id="sheet-title">' + esc(job.title) + '</h2><div class="facts"><span class="chip"><span class="dot"></span>' + esc(where(job)) + '</span>' + facts.join('') + '</div>' +
    '<button type="button" class="close" data-close aria-label="Close"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 3.5 9 9M12.5 3.5l-9 9"/></svg></button></header>' +
    nextStep(job) +
    (shots.length ? part('Screens', '<div class="shots">' + shots.map((p) => '<figure><a href="' + esc(p.url) + '" target="_blank" rel="noopener"><img src="' + esc(p.url) + '" alt="' + esc(p.label) + '" loading="lazy"></a><figcaption>' + esc(p.task.replace('round-', 'Round ') + ', ' + p.rel.split('/').pop()) + '</figcaption></figure>').join('') + '</div>') : '') +
    part('Documents', detail.files.length ? '<div class="tabs">' + detail.files.map((f) => '<button type="button" data-file="' + esc(f) + '" aria-pressed="' + (f === activeFile) + '">' + esc(docName(f)) + '</button>').join('') + '</div><pre id="viewer" tabindex="0"></pre>' : '<p>The agents have not written any documents yet.</p>');
}

async function loadFile() {
  const viewer = $('viewer'), file = activeFile;
  if (!viewer || !file) return;
  viewer.textContent = '';
  let text = 'This document could not be loaded.';
  try {
    const res = await fetch('/files/' + encodeURIComponent(selected) + '/' + file.split('/').map(encodeURIComponent).join('/'));
    if (res.ok) text = await res.text();
  } catch { /* the message above says it */ }
  if (file === activeFile) viewer.textContent = text;
}

let toastTimer;
function toast(text, bad = false) {
  const el = $('toast');
  if (el.matches(':popover-open')) el.hidePopover();
  el.className = bad ? 'toast bad' : 'toast';
  el.innerHTML = '<span class="dot"></span><span>' + esc(text) + '</span>';
  el.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidePopover(), 7000);
}

async function act(action) {
  const text = $('message').value.trim();
  if (action !== 'approve' && !text) { $('problem').textContent = 'Write what should change first.'; $('message').focus(); return; }
  if (action === 'approve' && text) { $('problem').textContent = 'You wrote a change request. Send it, or clear the text to approve.'; $('message').focus(); return; }
  const id = selected, title = detail.job.title, step = stepOf(detail.job);
  const shown = () => selected === id; // the person may have opened another job while waiting
  const lock = (on) => $('sheet').querySelectorAll('[data-act]').forEach((b) => { b.disabled = on; });
  lock(true);
  try {
    const now = await api('/api/jobs/' + encodeURIComponent(id));
    if (stepOf(now.job) !== step) { if (shown()) await loadDetail(); return; }
    const res = await api('/api/jobs/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: JSON.stringify(action === 'approve' ? { note: '' } : { message: text }) });
    drafts.delete(id);
    if (shown()) $('sheet').close();
    toast(res.message);
    await poll();
  } catch (err) {
    if (shown() && $('problem')) $('problem').textContent = err.message;
    else toast(title + ': ' + err.message, true);
  } finally {
    if (shown()) lock(false);
  }
}

/** The backdrop belongs to the dialog element, so only the position tells it from empty space in the panel. */
const beside = (e) => e.target === $('sheet') && e.clientX < $('sheet').getBoundingClientRect().left;
let pressedBeside = false;
document.addEventListener('pointerdown', (e) => { pressedBeside = beside(e); });
document.addEventListener('input', (e) => {
  if (e.target.id !== 'message') return;
  if (e.target.value.trim()) drafts.set(selected, e.target.value);
  else drafts.delete(selected);
});
document.addEventListener('click', (e) => {
  const hit = (name) => e.target.closest('[data-' + name + ']');
  if (hit('job')) openJob(hit('job').dataset.job);
  else if (hit('act')) act(hit('act').dataset.act);
  else if (hit('filter')) { filter = hit('filter').dataset.filter; render(); }
  else if (hit('view')) { view = hit('view').dataset.view; localStorage.setItem('ds-factory-view', view); render(); }
  else if (hit('more')) { allDone = true; render(); }
  else if (hit('copy')) navigator.clipboard.writeText(hit('copy').dataset.copy).then(() => toast('Copied: ' + hit('copy').dataset.copy), () => toast('Your browser blocked copying. Select the command instead.', true));
  else if (hit('file')) {
    activeFile = hit('file').dataset.file;
    $('sheet').querySelectorAll('[data-file]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.file === activeFile)));
    loadFile();
  } else if (hit('close') || (pressedBeside && beside(e))) $('sheet').close();
});
$('sheet').addEventListener('close', () => { if (!$('sheet').open) selected = detail = null; }); // the event is late: another job may be open by now
$('search').addEventListener('input', render);
poll();
setInterval(poll, 5000);
</script>
</body>
</html>
`;
