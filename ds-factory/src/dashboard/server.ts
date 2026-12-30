import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Job } from '../core/types.js';
import { jobDir, listJobs, loadJob, safeJoin } from '../core/jobs.js';
import { isGitRepo, repoRootOf } from '../core/git.js';
import { isRunActive } from '../core/lock.js';
import { parsePlan } from '../core/contracts.js';
import { approveJob, feedbackJob, requestChanges } from '../commands/actions.js';
import { PAGE } from './page.js';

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

interface Preview {
  task: string;
  rel: string;
  label: string;
  url: string;
}

function designPreviews(repoRoot: string, id: string): Preview[] {
  const designDir = path.join(jobDir(repoRoot, id), 'design');
  if (!fs.existsSync(designDir)) return [];
  const previews: Preview[] = [];
  for (const taskEntry of fs.readdirSync(designDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
    if (!taskEntry.isDirectory()) continue;
    for (const sub of ['previews', 'round-shots']) {
      const pdir = path.join(designDir, taskEntry.name, sub);
      if (!fs.existsSync(pdir)) continue;
      for (const f of fs.readdirSync(pdir).sort()) {
        if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
        const rel = `design/${taskEntry.name}/${sub}/${f}`;
        previews.push({ task: taskEntry.name, rel, label: `${taskEntry.name} ${f}`, url: `/files/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}` });
      }
    }
  }
  return previews;
}

/** The first screen of the current design task, or of the last task that has one. */
function coverOf(previews: Preview[], taskIndex: number): string | undefined {
  const task = previews.some((p) => p.task === `T${taskIndex + 1}`) ? `T${taskIndex + 1}` : previews.at(-1)?.task;
  return previews.find((p) => p.task === task)?.url;
}

function jobSummary(job: Job, repoRoot: string): Record<string, unknown> {
  let taskCount = 0;
  try {
    const planFile = path.join(jobDir(repoRoot, job.id), 'plan.md');
    if (fs.existsSync(planFile)) taskCount = parsePlan(fs.readFileSync(planFile, 'utf8')).length;
  } catch {
    /* plan not valid yet */
  }
  let cover: string | undefined;
  try {
    cover = coverOf(designPreviews(repoRoot, job.id), job.taskIndex);
  } catch {
    /* one unreadable design folder must not hide the other jobs */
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
    approvedCount: Object.keys(job.taskApprovals).length,
    prUrl: job.prUrl,
    updatedAt: job.updatedAt,
    question: job.question,
    cover,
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
  const previews = designPreviews(repoRoot, job.id);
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
          sendJson(res, 200, { project: path.basename(repoRoot), running: isRunActive(repoRoot), jobs });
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
