import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Job } from '../core/types.js';
import { jobDir, listJobs, loadJob, safeJoin } from '../core/jobs.js';
import { isGitRepo, repoRootOf } from '../core/git.js';
import { parsePlan } from '../core/contracts.js';
import { approveJob, feedbackJob, requestChanges } from '../commands/actions.js';

interface DashboardHandle {
  url: string;
  port: number;
  token: string;
  close: () => Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
};

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ds-factory Dashboard</title>
<style>
  :root { color-scheme: light; --bg:#f6f7f9; --panel:#ffffff; --ink:#17202a; --muted:#5d6d7e; --line:#dde3ea; --accent:#2457d6; --ok:#18794e; --warn:#9a6700; --bad:#b42318; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--ink); }
  header { padding:12px 20px; background:var(--panel); border-bottom:1px solid var(--line); display:flex; align-items:center; gap:12px; }
  header h1 { font-size:16px; margin:0; }
  header span { color:var(--muted); font-size:12px; }
  main { display:grid; grid-template-columns: 290px 1fr; gap:16px; padding:16px; max-width:1500px; margin:0 auto; }
  .panel { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:14px; }
  .jobs { display:flex; flex-direction:column; gap:8px; }
  .job { text-align:left; width:100%; background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:9px 10px; cursor:pointer; font:inherit; color:inherit; }
  .job:hover { border-color:#9fb3d9; }
  .job.active { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent) inset; }
  .job .id { font-family:ui-monospace, monospace; font-size:12px; color:var(--muted); }
  .job .title { font-weight:600; }
  .badge { display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; background:#eef2f7; color:#344054; }
  .badge.needs-human, .badge.rejected { background:#fde8e7; color:var(--bad); }
  .badge.plan-review, .badge.design-review, .badge.needs-info { background:#fff4d6; color:var(--warn); }
  .badge.done { background:#dcf5e7; color:var(--ok); }
  h2 { font-size:15px; margin:0 0 8px; }
  h3 { font-size:13px; margin:14px 0 6px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  .muted { color:var(--muted); }
  .box { background:#f9fafb; border:1px solid var(--line); border-radius:6px; padding:10px; white-space:pre-wrap; overflow-wrap:anywhere; }
  textarea { width:100%; min-height:70px; font:inherit; padding:8px; border:1px solid var(--line); border-radius:6px; }
  button.action { background:var(--accent); color:#fff; border:0; border-radius:6px; padding:7px 12px; font:inherit; cursor:pointer; }
  button.action.secondary { background:#fff; color:var(--ink); border:1px solid var(--line); }
  button.action:disabled { opacity:.5; cursor:wait; }
  .gallery { display:flex; flex-wrap:wrap; gap:10px; }
  .gallery figure { margin:0; border:1px solid var(--line); border-radius:6px; padding:6px; background:#fbfcfd; max-width:320px; }
  .gallery img { max-width:300px; max-height:220px; display:block; border-radius:4px; }
  .gallery figcaption { font-size:12px; color:var(--muted); margin-top:4px; overflow-wrap:anywhere; }
  .files button { background:#fff; border:1px solid var(--line); border-radius:6px; padding:4px 8px; cursor:pointer; font:inherit; font-size:12px; }
  pre.viewer { background:#0f172a; color:#e2e8f0; border-radius:6px; padding:12px; overflow:auto; max-height:460px; white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; }
  .tabs { display:flex; gap:6px; flex-wrap:wrap; }
  .tabs button.active { border-color:var(--accent); color:var(--accent); }
  .error { color:var(--bad); font-weight:600; }
  .hidden { display:none; }
  @media (max-width: 850px) { main { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<header><h1>ds-factory Dashboard</h1><span>Local only. Approvals and feedback mutate job state; jobs run with <code>ds-factory run</code>.</span></header>
<main>
  <section class="panel">
    <h2>Jobs</h2>
    <div id="jobs" class="jobs"></div>
  </section>
  <section class="panel" id="detail"><p class="muted">Select a job.</p></section>
</main>
<script>
const TOKEN = new URLSearchParams(location.search).get('token') || '';
const state = { jobs: [], selected: null, detail: null, activeFile: null };
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const child of children) { if (child !== null && child !== undefined) node.append(child); }
  return node;
};
async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') {
    headers['content-type'] = 'application/json';
    headers['x-ds-factory-token'] = TOKEN;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({ error: 'Bad response' }));
  if (!res.ok) throw new Error(data.error || ('Request failed: ' + res.status));
  return data;
}
async function refreshJobs() {
  const data = await api('/api/jobs');
  state.jobs = data.jobs;
  renderJobs();
}
function renderJobs() {
  const root = document.getElementById('jobs');
  root.replaceChildren();
  if (!state.jobs.length) { root.append(el('p', { class: 'muted', text: 'No jobs yet. Create one with "ds-factory brief".' })); return; }
  for (const job of state.jobs) {
    const btn = el('button', { class: 'job' + (state.selected === job.id ? ' active' : ''), onclick: () => selectJob(job.id) },
      el('div', { class: 'row' }, el('span', { class: 'id', text: job.id }), el('span', { class: 'badge ' + job.stage, text: job.stage })),
      el('div', { class: 'title', text: job.title }),
      el('div', { class: 'muted', text: 'round ' + job.round + (job.reason ? ' · ' + job.reason : '') }),
    );
    root.append(btn);
  }
}
async function selectJob(id) {
  state.selected = id; state.activeFile = null;
  renderJobs();
  try {
    state.detail = await api('/api/jobs/' + encodeURIComponent(id));
    renderDetail();
  } catch (err) { renderError(err); }
}
function renderError(err) {
  const detail = document.getElementById('detail');
  detail.replaceChildren(el('p', { class: 'error', text: err.message || String(err) }));
}
function actionButton(label, fn, secondary) {
  const btn = el('button', { class: 'action' + (secondary ? ' secondary' : ''), text: label });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await fn(); } catch (err) { alert(err.message || String(err)); } finally { btn.disabled = false; }
  });
  return btn;
}
async function approve(note) {
  const res = await api('/api/jobs/' + encodeURIComponent(state.selected) + '/approve', { method: 'POST', body: JSON.stringify({ note }) });
  alert(res.message);
  await refreshJobs(); await selectJob(state.selected);
}
async function requestChanges() {
  const box = document.getElementById('change-message');
  const message = box ? box.value.trim() : '';
  if (!message) { alert('Describe the changes you want.'); return; }
  const res = await api('/api/jobs/' + encodeURIComponent(state.selected) + '/request-changes', { method: 'POST', body: JSON.stringify({ message }) });
  alert(res.message);
  await refreshJobs(); await selectJob(state.selected);
}
async function sendFeedback() {
  const box = document.getElementById('feedback-message');
  const message = box ? box.value.trim() : '';
  if (!message) { alert('Describe your feedback.'); return; }
  const res = await api('/api/jobs/' + encodeURIComponent(state.selected) + '/feedback', { method: 'POST', body: JSON.stringify({ message }) });
  alert(res.message);
  await refreshJobs(); await selectJob(state.selected);
}
async function openFile(rel) {
  state.activeFile = rel;
  const res = await fetch('/files/' + encodeURIComponent(state.selected) + '/' + rel.split('/').map(encodeURIComponent).join('/'));
  const text = await res.text();
  const viewer = document.getElementById('viewer');
  if (viewer) viewer.textContent = res.ok ? text : ('Could not load file: ' + text);
  document.querySelectorAll('.files button').forEach((b) => b.classList.toggle('active', b.dataset.file === rel));
}
function renderDetail() {
  const detail = document.getElementById('detail');
  const { job, tasks, previews, files } = state.detail;
  detail.replaceChildren();
  detail.append(el('div', { class: 'row' },
    el('h2', { text: job.id + ' — ' + job.title }),
    el('span', { class: 'badge ' + job.stage, text: job.stage }),
    el('span', { class: 'muted', text: 'round ' + job.round + (job.planHash ? ' · plan ' + job.planHash.slice(0, 10) : '') + (job.designHash ? ' · design ' + job.designHash.slice(0, 10) : '') }),
  ));
  const meta = ['source: ' + job.source + (job.issue ? (' #' + job.issue) : ''), 'branch: ' + job.branch, 'delivery: ' + job.deliveryMode];
  if (job.prUrl) meta.push('PR: ' + job.prUrl);
  detail.append(el('p', { class: 'muted', text: meta.join(' · ') }));

  if (job.question) detail.append(el('h3', { text: 'Question for the author' }), el('div', { class: 'box', text: job.question }));
  if (job.reason) detail.append(el('h3', { text: 'Needs human · ' + job.reason }), el('div', { class: 'box', text: (job.error || '') + (job.resumeStage ? ('\\n\\nResume stage: ' + job.resumeStage) : '') }));
  else if (job.error) detail.append(el('div', { class: 'box', text: job.error }));

  const actions = el('div', { class: 'row' });
  if (job.stage === 'plan-review' || job.stage === 'design-review') {
    actions.append(actionButton(job.stage === 'plan-review' ? 'Approve plan' : 'Approve design task', () => approve('')));
    detail.append(el('h3', { text: job.stage === 'plan-review' ? 'Plan approval' : 'Design task approval' }), actions);
    detail.append(el('textarea', { id: 'change-message', placeholder: 'Request changes (what should be different?)' }));
    detail.append(el('div', { class: 'row' }, actionButton('Request changes', requestChanges, true)));
  } else if (job.stage === 'needs-human') {
    detail.append(el('h3', { text: 'Human feedback (returns to build with a fresh round budget)' }));
    detail.append(el('textarea', { id: 'feedback-message', placeholder: 'Feedback for the builder…' }));
    detail.append(el('div', { class: 'row' }, actionButton('Send feedback', sendFeedback, true)));
    const hint = job.resumeStage ? ('ds-factory retry ' + job.id) : (job.redesignCount >= 0 ? ('ds-factory redesign ' + job.id + ' -m "..."') : '');
    detail.append(el('p', { class: 'muted', text: 'CLI: ' + (job.resumeStage ? 'ds-factory retry ' + job.id + ' · ' : '') + 'ds-factory redesign ' + job.id + ' -m "..." · ds-factory reject ' + job.id + ' -m "..."' }));
  } else if (job.stage === 'needs-info') {
    detail.append(el('p', { class: 'muted', text: 'CLI: ds-factory reply ' + job.id + ' -m "..." (local jobs), or reply on the GitHub issue.' }));
  } else if (job.stage === 'done') {
    detail.append(el('p', { class: 'muted', text: 'Delivered.' + (job.prUrl ? (' ' + job.prUrl) : '') }));
  }

  detail.append(el('h3', { text: (job.stage === 'plan-review' ? 'Proposed plan' : 'Plan') }));
  if (!tasks || !tasks.length) detail.append(el('p', { class: 'muted', text: 'No plan yet.' }));
  else {
    const list = el('div', { class: 'box' });
    tasks.forEach((t) => list.append(el('div', { text: t.id + ' — ' + t.title + (job.taskApprovals && job.taskApprovals[t.id] ? ' ✓ approved' : '') + '\\n   ' + t.goal + '\\n   Deliverable: ' + t.deliverable + '\\n   Done when: ' + t.done_when + '\\n   Routes: ' + ((t.app_routes && t.app_routes.join(', ')) || 'none') })));
    detail.append(list);
  }

  detail.append(el('h3', { text: 'Previews' }));
  if (!previews || !previews.length) detail.append(el('p', { class: 'muted', text: 'No previews yet.' }));
  else {
    const gallery = el('div', { class: 'gallery' });
    for (const p of previews) {
      const fig = el('figure', {},
        el('a', { href: p.url, target: '_blank', rel: 'noopener' }, el('img', { src: p.url, alt: p.label, loading: 'lazy' })),
        el('figcaption', { text: p.task + ' · ' + p.rel }),
      );
      gallery.append(fig);
    }
    detail.append(gallery);
  }

  detail.append(el('h3', { text: 'Artifacts' }));
  const fileRow = el('div', { class: 'row files' });
  for (const f of files) {
    const b = el('button', { text: f, 'data-file': f, onclick: () => openFile(f) });
    fileRow.append(b);
  }
  detail.append(fileRow);
  detail.append(el('pre', { class: 'viewer', id: 'viewer', text: 'Select an artifact to read it.' }));
}
refreshJobs().catch((err) => renderError(err));
setInterval(() => { refreshJobs().catch(() => {}); }, 5000);
</script>
</body>
</html>
`;

function jobSummary(job: Job, repoRoot: string): Record<string, unknown> {
  let taskCount = 0;
  try {
    const planFile = path.join(jobDir(repoRoot, job.id), 'plan.md');
    if (fs.existsSync(planFile)) taskCount = parsePlan(fs.readFileSync(planFile, 'utf8')).length;
  } catch {
    /* plan not valid yet */
  }
  return {
    id: job.id,
    title: job.title,
    stage: job.stage,
    round: job.round,
    reason: job.reason,
    resumeStage: job.resumeStage,
    source: job.source,
    issue: job.issue,
    taskIndex: job.taskIndex,
    taskCount,
    prUrl: job.prUrl,
    updatedAt: job.updatedAt,
  };
}

function jobDetail(job: Job, repoRoot: string): Record<string, unknown> {
  const dir = jobDir(repoRoot, job.id);
  let tasks: unknown[] = [];
  try {
    const planFile = path.join(dir, 'plan.md');
    if (fs.existsSync(planFile)) tasks = parsePlan(fs.readFileSync(planFile, 'utf8'));
  } catch {
    tasks = [];
  }
  const previews: Array<{ task: string; rel: string; label: string; url: string }> = [];
  const designDir = path.join(dir, 'design');
  if (fs.existsSync(designDir)) {
    for (const taskEntry of fs.readdirSync(designDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!taskEntry.isDirectory()) continue;
      for (const sub of ['previews', 'round-shots']) {
        const pdir = path.join(designDir, taskEntry.name, sub);
        if (!fs.existsSync(pdir)) continue;
        for (const f of fs.readdirSync(pdir).sort()) {
          if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
          const rel = `design/${taskEntry.name}/${sub}/${f}`;
          previews.push({ task: taskEntry.name, rel, label: `${taskEntry.name} ${f}`, url: `/files/${encodeURIComponent(job.id)}/${rel.split('/').map(encodeURIComponent).join('/')}` });
        }
      }
    }
  }
  // Gate screenshots for each round.
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !/^round-\d+$/.test(entry.name)) continue;
    const shotsDir = path.join(dir, entry.name, 'shots');
    if (!fs.existsSync(shotsDir)) continue;
    for (const f of fs.readdirSync(shotsDir).sort()) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
      const rel = `${entry.name}/shots/${f}`;
      previews.push({ task: entry.name, rel, label: `${entry.name} ${f}`, url: `/files/${encodeURIComponent(job.id)}/${rel.split('/').map(encodeURIComponent).join('/')}` });
    }
  }
  const candidates = ['intake.md', 'plan.md', 'spec.md', 'build.md', 'decision.md'];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !/^round-\d+$/.test(entry.name)) continue;
    for (const f of ['gate.md', 'review-code.md', 'review-design.md']) {
      candidates.push(`${entry.name}/${f}`);
    }
  }
  const files = candidates.filter((rel) => fs.existsSync(path.join(dir, rel)));
  return {
    job,
    tasks,
    previews,
    files,
  };
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 1_000_000) throw new Error('Request body too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error('Request body must be a JSON object');
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

export async function startDashboard(cwd: string, port = 4317, opts: { token?: string; host?: string } = {}): Promise<DashboardHandle> {
  if (!isGitRepo(cwd)) throw new Error('Not inside a git repository.');
  const repoRoot = repoRootOf(cwd);
  const token = opts.token ?? randomBytes(24).toString('hex');
  const host = opts.host ?? '127.0.0.1';
  let boundPort = port;

  const checkToken = (req: http.IncomingMessage): boolean => {
    const raw = req.headers['x-ds-factory-token'];
    const provided = Array.isArray(raw) ? raw[0] : raw;
    if (!provided) return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const checkSameOrigin = (req: http.IncomingMessage): boolean => {
    const hostHeader = (req.headers.host ?? '').toLowerCase();
    const allowedHosts = [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`];
    if (!allowedHosts.includes(hostHeader)) return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    const o = origin.toLowerCase();
    return allowedHosts.some((h) => o === `http://${h}`);
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const method = req.method ?? 'GET';
        const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? `127.0.0.1:${boundPort}`}`);
        const pathname = parsedUrl.pathname;

        if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(PAGE);
          return;
        }

        if (method === 'GET' && pathname === '/api/jobs') {
          const jobs = listJobs(repoRoot).map((j) => jobSummary(j, repoRoot));
          sendJson(res, 200, { jobs });
          return;
        }

        const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
        if (method === 'GET' && jobMatch) {
          const id = decodeURIComponent(jobMatch[1]);
          let job: Job;
          try {
            job = loadJob(repoRoot, id);
          } catch {
            sendJson(res, 404, { error: 'Unknown job' });
            return;
          }
          sendJson(res, 200, jobDetail(job, repoRoot));
          return;
        }

        const actionMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/(approve|request-changes|feedback)$/);
        if (method === 'POST' && actionMatch) {
          if (!checkSameOrigin(req)) {
            sendJson(res, 403, { error: 'Cross-origin request refused' });
            return;
          }
          if (!checkToken(req)) {
            sendJson(res, 403, { error: 'Missing or invalid session token' });
            return;
          }
          const id = decodeURIComponent(actionMatch[1]);
          const action = actionMatch[2];
          let body: Record<string, unknown>;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            sendJson(res, 400, { error: (err as Error).message });
            return;
          }
          try {
            let result;
            if (action === 'approve') {
              const note = typeof body.note === 'string' ? body.note : undefined;
              result = await approveJob(repoRoot, id, { ...(note ? { note } : {}), approver: 'dashboard' });
            } else if (action === 'request-changes') {
              result = await requestChanges(repoRoot, id, typeof body.message === 'string' ? body.message : '');
            } else {
              result = await feedbackJob(repoRoot, id, typeof body.message === 'string' ? body.message : '');
            }
            sendJson(res, 200, { ok: true, message: result.message, job: jobSummary(result.job, repoRoot) });
          } catch (err) {
            const msg = (err as Error).message;
            const status = /Unknown job|Cannot |is required|is busy/.test(msg) ? 409 : 400;
            sendJson(res, status, { error: msg });
          }
          return;
        }

        const fileMatch = pathname.match(/^\/files\/([^/]+)\/(.+)$/);
        if (method === 'GET' && fileMatch) {
          const jobId = decodeURIComponent(fileMatch[1]);
          const relRaw = fileMatch[2]
            .split('/')
            .map((s) => decodeURIComponent(s))
            .join('/');
          let job: Job;
          try {
            job = loadJob(repoRoot, jobId);
          } catch {
            sendJson(res, 404, { error: 'Unknown job' });
            return;
          }
          const dir = jobDir(repoRoot, job.id);
          let abs: string;
          try {
            abs = safeJoin(dir, relRaw);
          } catch {
            sendJson(res, 400, { error: 'Invalid path' });
            return;
          }
          try {
            const realDir = fs.realpathSync(dir);
            const realFile = fs.realpathSync(abs);
            if (!realFile.startsWith(realDir + path.sep)) {
              sendJson(res, 403, { error: 'Path escapes job folder' });
              return;
            }
            if (!fs.statSync(realFile).isFile()) {
              sendJson(res, 404, { error: 'Not a file' });
              return;
            }
            const type = CONTENT_TYPES[path.extname(realFile).toLowerCase()];
            if (!type) {
              sendJson(res, 415, { error: 'File type is not served' });
              return;
            }
            res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
            fs.createReadStream(realFile).pipe(res);
          } catch {
            sendJson(res, 404, { error: 'File not found' });
          }
          return;
        }

        sendJson(res, 404, { error: 'Not found' });
      } catch (err) {
        try {
          sendJson(res, 500, { error: (err as Error).message });
        } catch {
          /* response already sent */
        }
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      const addr = server.address() as AddressInfo | null;
      boundPort = addr && typeof addr === 'object' ? addr.port : port;
      resolve();
    });
  });

  return {
    url: `http://127.0.0.1:${boundPort}/?token=${token}`,
    port: boundPort,
    token,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
