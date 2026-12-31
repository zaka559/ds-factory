import type { Picture, RunReport } from '../core/types.js';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** One JSON object per line. A run that was stopped can end in the middle of a line. */
export function jsonLines(stdout: string): Json[] {
  const out: Json[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trimStart().startsWith('{')) continue;
    try {
      out.push(JSON.parse(line) as Json);
    } catch {
      /* not an event */
    }
  }
  return out;
}

/** Shapes that one tool call exported. OpenCode lists the calls that a script made to other tools. */
function exportedShapes(state: Json): string[] {
  const nested = isObject(state.metadata) && isObject(state.metadata.metadata) ? state.metadata.metadata : state.metadata;
  const calls = isObject(nested) && Array.isArray(nested.toolCalls) ? nested.toolCalls.filter(isObject) : [];
  const inputs = calls.length > 0 ? calls.filter((c) => /export_shape$/.test(String(c.tool)) && c.status === 'completed').map((c) => c.input) : [state.input];
  return inputs.map((input) => (isObject(input) && typeof input.shapeId === 'string' ? input.shapeId : '')).filter(Boolean);
}

function dataUris(state: Json): string[] {
  const content = Array.isArray(state.content) ? state.content : isObject(state.metadata) && Array.isArray(state.metadata.content) ? state.metadata.content : [];
  return content
    .filter(isObject)
    .map((c) => String(c.uri ?? ''))
    .filter((uri) => uri.startsWith('data:image/'));
}

/**
 * Pictures that the design tool exported, oldest first. The tool shows them to the agent, which cannot save them itself.
 * Reads the events of a run as well as an exported chat. A picture that cannot be matched to one shape is left out,
 * because a preview with the wrong name is worse than none.
 */
export function exportedPictures(value: unknown): Picture[] {
  if (Array.isArray(value)) return value.flatMap(exportedPictures);
  if (!isObject(value)) return [];
  if (isObject(value.state)) {
    const shapes = exportedShapes(value.state);
    const uris = dataUris(value.state);
    if (shapes.length !== uris.length) return [];
    return uris.map((uri, i) => ({ shape: shapes[i], data: Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64') }));
  }
  return Object.values(value).flatMap(exportedPictures);
}

/** Local time, with the date when it is not today. */
function clock(ms: number): string {
  const at = new Date(ms);
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : `${time} on ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;
}

function failure(event: Json): Pick<RunReport, 'error' | 'limited'> {
  const error = isObject(event.error) ? event.error : { message: event.error ?? event.message };
  const message = String(error.message ?? error.type ?? 'unknown');
  const limited = error.status === 429 || /(free|usage|rate)[-_. ]?limit|quota/i.test(String(error.type ?? ''));
  const wait = num(error.retryAfterMs);
  if (!limited) return { error: message };
  return { limited, error: `${message}${wait > 0 ? ` You can try again after ${clock((num(event.timestamp) || Date.now()) + wait)}.` : ''}` };
}

/** What happened in one OpenCode run, also when it was stopped. */
export function readRun(stdout: string): RunReport {
  const report: RunReport = { steps: 0, tokens: 0, costUsd: 0, texts: [], pictures: [] };
  for (const event of jsonLines(stdout)) {
    const part = isObject(event.part) ? event.part : event;
    if (event.type === 'step_finish') {
      const tokens = isObject(part.tokens) ? part.tokens : {};
      const cache = isObject(tokens.cache) ? tokens.cache : {};
      report.steps += 1;
      report.tokens += num(tokens.input) + num(tokens.output) + num(tokens.reasoning) + num(cache.read) + num(cache.write);
      report.costUsd += num(part.cost);
    } else if (event.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
      report.texts.push(part.text.trim());
    } else if (event.type === 'tool_use') {
      report.pictures.push(...exportedPictures(part));
    } else if (event.type === 'error' || typeof event.error === 'string') {
      Object.assign(report, failure(event));
    }
  }
  return report;
}
