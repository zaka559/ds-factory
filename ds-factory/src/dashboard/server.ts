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

const PAGE = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>ds-factory Dashboard</title>\n<style>\n  :root { --bg:#14151b; --panel:#1a1c24; --card:#20222c; --card2:#252835; --line:#2b2e3b; --text:#e4e5ea; --muted:#868ba0; --faint:#5b6075; --active:#8be9fd; --pass:#50fa7b; --warn:#ffb86c; --bad:#ff5555; --violet:#bd93f9; --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; }\n  *{box-sizing:border-box} html,body{margin:0} body{background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,\"Inter\",\"Segoe UI\",sans-serif;-webkit-font-smoothing:antialiased}\n  button{font:inherit;color:inherit} a{color:var(--active)}\n  header{display:flex;align-items:baseline;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:28px 32px 8px}\n  h1{margin:0;font-size:18px;font-weight:600;letter-spacing:-.01em} .status{font-family:var(--mono);font-size:12px;color:var(--muted)}\n  .dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--pass);margin-right:6px;vertical-align:1px}\n  .status.error{color:var(--bad)} .status.error .dot{background:var(--bad)}\n  .board{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;padding:20px 32px 40px;align-items:start}\n  .col{min-width:0} .col-head{display:flex;align-items:center;gap:8px;padding:0 2px 10px;border-bottom:1px solid var(--line);margin-bottom:12px}\n  .col-head h2{margin:0;font-size:13px;font-weight:600} .col-head .who{font-size:11px;color:var(--faint);font-family:var(--mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n  .col-head .count{margin-left:auto;font-family:var(--mono);font-size:11px;color:var(--muted)}\n  .col.human .col-head{border-bottom-color:color-mix(in srgb,var(--bad) 55%,transparent)} .col.human h2{color:var(--bad)} .col.done h2{color:var(--violet)}\n  .empty{color:var(--faint);font-size:12px;padding:4px 2px}\n  .card{display:block;width:100%;text-align:left;cursor:pointer;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;margin-bottom:10px;transition:background .15s,border-color .15s,transform .15s}\n  .card:hover{background:var(--card2);transform:translateY(-1px)} .card.live{border-color:color-mix(in srgb,var(--active) 35%,var(--line))}\n  .card.human{border-color:var(--bad);box-shadow:0 0 0 1px color-mix(in srgb,var(--bad) 40%,transparent),0 8px 24px -12px color-mix(in srgb,var(--bad) 60%,transparent)}\n  .card.done{opacity:.72}\n  .card-top{display:flex;align-items:center;gap:8px;margin-bottom:4px} .num{font-family:var(--mono);font-size:12px;color:var(--muted);min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n  .pulse{width:7px;height:7px;border-radius:50%;background:var(--active);animation:pulse 1.6s ease-in-out infinite}\n  .flag{margin-left:auto;font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--bad);white-space:nowrap}\n  .flag.wait{color:var(--warn)} .feature{font-size:13px;line-height:1.4;margin:0 0 6px}\n  .meta{display:flex;gap:10px;margin-top:8px;font-family:var(--mono);font-size:10.5px;color:var(--muted);flex-wrap:wrap}\n  .hint{margin-top:10px;padding-top:8px;border-top:1px solid var(--line);font-family:var(--mono);font-size:10.5px;color:var(--muted);line-height:1.6;overflow-wrap:anywhere}\n  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}\n  @media (prefers-reduced-motion: reduce){.pulse{animation:none}}\n  .scrim{position:fixed;inset:0;background:rgba(5,6,10,.55);opacity:0;pointer-events:none;transition:opacity .2s}\n  .drawer{position:fixed;top:0;right:0;bottom:0;width:min(980px,100vw);background:var(--panel);border-left:1px solid var(--line);display:grid;grid-template-rows:auto 1fr;transform:translateX(100%);transition:transform .25s ease}\n  .open .scrim{opacity:1;pointer-events:auto} .open .drawer{transform:none}\n  .d-head{padding:20px 24px 16px;border-bottom:1px solid var(--line);position:relative}\n  .d-head h3{margin:4px 40px 6px 0;font-size:16px;font-weight:600;line-height:1.35}\n  .close{position:absolute;top:16px;right:16px;width:32px;height:32px;border-radius:8px;border:1px solid var(--line);background:none;cursor:pointer;color:var(--muted);font-size:18px}\n  .close:hover{color:var(--text);border-color:var(--muted)}\n  .d-body{display:grid;grid-template-columns:220px 1fr;min-height:0}\n  .files{border-right:1px solid var(--line);padding:14px 10px;overflow-y:auto}\n  .files .group{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--faint);margin:12px 8px 4px}\n  .file{display:block;width:100%;text-align:left;background:none;border:0;border-radius:6px;padding:5px 8px;cursor:pointer;font-family:var(--mono);font-size:12px;color:var(--muted)}\n  .file:hover{background:var(--card);color:var(--text)} .file.on{background:var(--card2);color:var(--text)}\n  .doc{overflow-y:auto;padding:22px 28px 60px;min-width:0}\n  .box{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:0 0 16px;white-space:pre-wrap;overflow-wrap:anywhere}\n  .box h4{margin:0 0 8px;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}\n  .actions{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0} textarea{width:100%;min-height:72px;background:#101218;color:var(--text);border:1px solid var(--line);border-radius:8px;padding:10px;font:inherit}\n  .btn{background:var(--active);color:#111;border:0;border-radius:8px;padding:8px 12px;cursor:pointer;font-weight:600}\n  .btn.secondary{background:transparent;color:var(--text);border:1px solid var(--line)} .btn:disabled{opacity:.5;cursor:wait}\n  .gallery{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 16px} .gallery figure{margin:0;border:1px solid var(--line);border-radius:8px;padding:6px;background:var(--card);max-width:320px}\n  .gallery img{max-width:300px;max-height:220px;display:block;border-radius:4px} .gallery figcaption{font-size:11px;color:var(--muted);margin-top:4px;font-family:var(--mono);overflow-wrap:anywhere}\n  pre.viewer{background:#0f1117;color:#d7dbe7;border:1px solid var(--line);border-radius:8px;padding:12px;overflow:auto;max-height:460px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}\n  .muted{color:var(--muted)} .small{font-size:12px} .mono{font-family:var(--mono)}\n  footer{padding:0 32px 32px;font-family:var(--mono);font-size:11px;color:var(--faint);display:flex;gap:20px;flex-wrap:wrap}\n  @media (max-width:1100px){.board{grid-template-columns:repeat(3,minmax(0,1fr));row-gap:28px}}\n  @media (max-width:700px){header{padding:20px 16px 4px}.board{grid-template-columns:1fr;padding:16px 16px 32px}footer{padding:0 16px 24px}.d-body{grid-template-columns:1fr;grid-template-rows:auto 1fr}.files{border-right:0;border-bottom:1px solid var(--line);display:flex;gap:4px;overflow-x:auto}.files .group{display:none}.file{width:auto;white-space:nowrap}.doc{padding:18px 16px 48px}}\n</style>\n</head>\n<body>\n<header><h1>ds-factory Dashboard</h1><div class=\"status\" id=\"status\">connecting…</div></header>\n<main class=\"board\" id=\"board\"></main>\n<footer><span>ds-factory run [job]</span><span>ds-factory status [job]</span><span>ds-factory prompt [job]</span><span>ds-factory handoff [job]</span><span id=\"totals\"></span></footer>\n<div id=\"overlay\"><div class=\"scrim\" data-close></div><aside class=\"drawer\" role=\"dialog\" aria-modal=\"true\"><div class=\"d-head\"><div class=\"num mono muted\" id=\"d-num\"></div><h3 id=\"d-title\"></h3><div class=\"mono small muted\" id=\"d-links\"></div><button class=\"close\" data-close aria-label=\"Close\">×</button></div><div class=\"d-body\"><nav class=\"files\" id=\"d-files\"></nav><article class=\"doc\" id=\"d-doc\"></article></div></aside></div>\n<script>\nconst TOKEN = new URLSearchParams(location.search).get('token') || '';\nconst COLS = [\n  {label:'Intake', who:'planner input', stages:['intake','needs-info']},\n  {label:'Plan', who:'planner / you', stages:['plan','plan-review']},\n  {label:'Design', who:'designer / you', stages:['design','design-review']},\n  {label:'Build', who:'builder / gate / review', stages:['spec','build','gate','review','approve','delivering']},\n  {label:'Needs human', who:'you', stages:['needs-human'], cls:'human'},\n  {label:'Done', who:'merged / rejected', stages:['done','rejected'], cls:'done'},\n];\nconst LIVE = new Set(['intake','plan','design','spec','build','gate','review','approve','delivering']);\nconst $ = (id)=>document.getElementById(id);\nconst esc = (s)=>String(s??'').replace(/[&<>\"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\nlet jobs=[], selected=null, detail=null, activeFile=null;\nasync function api(url, options={}) {\n  const headers={...(options.headers||{})};\n  if (options.method && options.method!=='GET') { headers['content-type']='application/json'; headers['x-ds-factory-token']=TOKEN; }\n  const res = await fetch(url,{...options,headers}); const data = await res.json().catch(()=>({error:'Bad response'}));\n  if(!res.ok) throw new Error(data.error || ('Request failed: '+res.status)); return data;\n}\nfunction nextAction(job){\n  switch(job.stage){\n    case 'plan-review': return `ds-factory approve ${job.id}  |  ds-factory request-changes ${job.id} -m \"...\"`;\n    case 'design-review': return `ds-factory approve ${job.id}  |  ds-factory request-changes ${job.id} -m \"...\"`;\n    case 'needs-info': return `ds-factory reply ${job.id} -m \"...\"`;\n    case 'needs-human': return `${job.resumeStage?`ds-factory retry ${job.id}  |  `:''}ds-factory feedback ${job.id} -m \"...\"`;\n    case 'done': return job.prUrl || 'Delivered';\n    case 'rejected': return 'Rejected';\n    default: return `ds-factory run ${job.id}`;\n  }\n}\nfunction card(job){\n  const live=LIVE.has(job.stage), human=job.stage==='needs-human', done=job.stage==='done'||job.stage==='rejected';\n  const flag = human ? '<span class=\"flag\">your call</span>' : (job.stage==='needs-info'||job.stage==='plan-review'||job.stage==='design-review') ? `<span class=\"flag wait\">${esc(job.stage)}</span>` : '';\n  return `<button class=\"card ${live?'live':''} ${human?'human':''} ${done?'done':''}\" data-job=\"${esc(job.id)}\">\n    <div class=\"card-top\">${live?'<span class=\"pulse\"></span>':''}<span class=\"num\">${esc(job.id)}</span>${flag}</div>\n    <p class=\"feature\">${esc(job.title)}</p>\n    <div class=\"meta\"><span>round ${esc(job.round)}</span>${job.source?`<span>${esc(job.source)}</span>`:''}${job.prUrl?`<span>PR</span>`:''}</div>\n    ${job.reason?`<div class=\"hint\">${esc(job.reason)}</div>`:''}\n  </button>`;\n}\nfunction renderBoard(){\n  const by = new Map(COLS.map(c=>[c,[]]));\n  for(const j of jobs){ const col=COLS.find(c=>c.stages.includes(j.stage)) || COLS[4]; by.get(col).push(j); }\n  $('board').innerHTML = COLS.map(c=>`<section class=\"col ${c.cls||''}\"><div class=\"col-head\"><h2>${esc(c.label)}</h2><span class=\"who\">${esc(c.who)}</span><span class=\"count\">${by.get(c).length||''}</span></div>${by.get(c).map(card).join('')||'<div class=\"empty\">—</div>'}</section>`).join('');\n  $('totals').textContent = `${jobs.filter(j=>LIVE.has(j.stage)).length} running · ${jobs.length} jobs`;\n}\nasync function poll(){\n  const status=$('status');\n  try{ jobs=(await api('/api/jobs')).jobs; renderBoard(); if(selected) await refreshDetail(false); status.className='status'; status.innerHTML='<span class=\"dot\"></span>live · '+new Date().toLocaleTimeString(); }\n  catch(err){ status.className='status error'; status.innerHTML='<span class=\"dot\"></span>'+esc(err.message); }\n}\nasync function openDrawer(id){ selected=id; activeFile=null; document.body.classList.add('open'); await refreshDetail(true); }\nfunction closeDrawer(){ selected=null; detail=null; document.body.classList.remove('open'); }\nasync function refreshDetail(full){\n  try{\n    const d = await api('/api/jobs/'+encodeURIComponent(selected));\n    detail=d;\n    const job=d.job;\n    $('d-num').textContent = `${job.id} · ${job.stage} · round ${job.round}`;\n    $('d-title').textContent = job.title;\n    $('d-links').innerHTML = [job.prUrl?`<a href=\"${esc(job.prUrl)}\" target=\"_blank\" rel=\"noopener\">PR</a>`:'', job.issue?`issue #${esc(job.issue)}`:'', job.branch?`branch ${esc(job.branch)}`:''].filter(Boolean).join(' · ');\n    const files=d.files||[];\n    if(!activeFile || !files.includes(activeFile)) activeFile = files.includes('plan.md') ? 'plan.md' : (files[0]||null);\n    const groups={};\n    for(const f of files){ const g=f.includes('/')?f.split('/')[0]:'job'; (groups[g] ||= []).push(f); }\n    $('d-files').innerHTML = Object.entries(groups).map(([g,fs])=>`<div class=\"group\">${esc(g)}</div>`+fs.map(f=>`<button class=\"file ${f===activeFile?'on':''}\" data-file=\"${esc(f)}\">${esc(f.split('/').pop())}</button>`).join('')).join('') || '<div class=\"empty\">No files yet.</div>';\n    if(full) await renderDoc();\n  }catch(err){ if(full) $('d-doc').innerHTML = `<p class=\"muted\">${esc(err.message)}</p>`; }\n}\nasync function renderDoc(){\n  const job=detail.job;\n  const parts=[];\n  parts.push(`<div class=\"box\"><h4>Next action</h4><div class=\"mono small\">${esc(nextAction(job))}</div></div>`);\n  if(job.reason || job.error) parts.push(`<div class=\"box\"><h4>State</h4>${job.reason?`<div><b>Reason:</b> ${esc(job.reason)}</div>`:''}${job.error?`<div style=\"margin-top:8px;white-space:pre-wrap\">${esc(job.error)}</div>`:''}${job.resumeStage?`<div style=\"margin-top:8px\"><b>Resume stage:</b> ${esc(job.resumeStage)}</div>`:''}</div>`);\n  if(job.question) parts.push(`<div class=\"box\"><h4>Question</h4>${esc(job.question)}</div>`);\n  if(job.stage==='plan-review' || job.stage==='design-review'){\n    parts.push(`<div class=\"box\"><h4>${job.stage==='plan-review'?'Plan approval':'Design task approval'}</h4><div class=\"actions\"><button class=\"btn\" id=\"approve-btn\">${job.stage==='plan-review'?'Approve plan':'Approve design task'}</button></div><textarea id=\"change-message\" placeholder=\"Request changes...\"></textarea><div class=\"actions\"><button class=\"btn secondary\" id=\"changes-btn\">Request changes</button></div></div>`);\n  } else if(job.stage==='needs-human'){\n    parts.push(`<div class=\"box\"><h4>Feedback</h4><textarea id=\"feedback-message\" placeholder=\"Feedback for the builder...\"></textarea><div class=\"actions\"><button class=\"btn secondary\" id=\"feedback-btn\">Send feedback</button></div><div class=\"muted small\">CLI: ${job.resumeStage?`ds-factory retry ${esc(job.id)} · `:''}ds-factory redesign ${esc(job.id)} -m \"...\" · ds-factory reject ${esc(job.id)} -m \"...\"</div></div>`);\n  } else if(job.stage==='needs-info'){\n    parts.push(`<div class=\"box\"><h4>Needs info</h4><div class=\"muted small\">Reply with: <span class=\"mono\">ds-factory reply ${esc(job.id)} -m \"...\"</span></div></div>`);\n  }\n  const previews = detail.previews||[];\n  if(previews.length){ parts.push(`<div class=\"box\"><h4>Previews</h4><div class=\"gallery\">${previews.map(p=>`<figure><a href=\"${esc(p.url)}\" target=\"_blank\" rel=\"noopener\"><img src=\"${esc(p.url)}\" alt=\"${esc(p.label)}\" loading=\"lazy\"></a><figcaption>${esc(p.task)} · ${esc(p.rel.split('/').pop())}</figcaption></figure>`).join('')}</div></div>`); }\n  parts.push(`<div class=\"box\"><h4>Artifact</h4><div class=\"muted small\" style=\"margin-bottom:8px\">${activeFile?esc(activeFile):'Select a file'}</div><pre class=\"viewer\" id=\"viewer\">Loading...</pre></div>`);\n  $('d-doc').innerHTML = parts.join('');\n  const approveBtn=$('approve-btn'); if(approveBtn) approveBtn.onclick=()=>doAction('approve',{note:''});\n  const changesBtn=$('changes-btn'); if(changesBtn) changesBtn.onclick=()=>{ const m=$('change-message').value.trim(); if(!m) return alert('Describe the changes.'); doAction('request-changes',{message:m}); };\n  const feedbackBtn=$('feedback-btn'); if(feedbackBtn) feedbackBtn.onclick=()=>{ const m=$('feedback-message').value.trim(); if(!m) return alert('Describe feedback.'); doAction('feedback',{message:m}); };\n  await loadFile();\n}\nasync function loadFile(){\n  const viewer=$('viewer'); if(!viewer) return;\n  if(!activeFile){ viewer.textContent='Select an artifact.'; return; }\n  const res = await fetch('/files/'+encodeURIComponent(selected)+'/'+activeFile.split('/').map(encodeURIComponent).join('/'));\n  const text = await res.text();\n  viewer.textContent = res.ok ? text : ('Could not load file: '+text);\n}\nasync function doAction(action, body){\n  try{ const res = await api('/api/jobs/'+encodeURIComponent(selected)+'/'+action,{method:'POST',body:JSON.stringify(body)}); alert(res.message); await poll(); await refreshDetail(true); }\n  catch(err){ alert(err.message||String(err)); }\n}\ndocument.addEventListener('click',(e)=>{\n  if(e.target.closest('a')) return;\n  const cardEl=e.target.closest('[data-job]'); if(cardEl) return openDrawer(cardEl.dataset.job);\n  const fileEl=e.target.closest('[data-file]'); if(fileEl){ activeFile=fileEl.dataset.file; document.querySelectorAll('.file').forEach(b=>b.classList.toggle('on', b.dataset.file===activeFile)); loadFile(); return; }\n  if(e.target.closest('[data-close]')) closeDrawer();\n});\ndocument.addEventListener('keydown',(e)=>{ if(e.key==='Escape') closeDrawer(); });\npoll(); setInterval(poll, 5000);\n</script>\n</body>\n</html>";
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

  const allowedHosts = (): string[] => [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`];
  /** Refuses DNS rebinding: a foreign page whose hostname resolves to 127.0.0.1 still sends its own Host. */
  const checkHost = (req: http.IncomingMessage): boolean => allowedHosts().includes((req.headers.host ?? '').toLowerCase());
  const checkSameOrigin = (req: http.IncomingMessage): boolean => {
    const origin = req.headers.origin?.toLowerCase();
    return !origin || allowedHosts().some((h) => origin === `http://${h}`);
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        if (!checkHost(req)) {
          sendJson(res, 403, { error: 'Unknown host refused' });
          return;
        }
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
