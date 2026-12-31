import YAML from 'yaml';
import { CONFIG_REL, validateConfig } from '../core/config.js';
import type { ProjectConfig, Role } from '../core/types.js';
import { HARNESS_COMMANDS } from './detect.js';
import { CLAUDE_UNATTENDED_ARGS, PLACEHOLDER_MODELS, STANDARD_ROLE_ALIASES } from './render.js';
import type { HarnessName, SetupAnswers } from './types.js';

const KNOWN = Object.keys(HARNESS_COMMANDS) as HarnessName[];
/** Matches the layout of renderConfig, so an edit does not reformat the rest of the file. */
const LAYOUT = { lineWidth: 0 } as const;

export function answersFromConfig(config: ProjectConfig): SetupAnswers {
  const name = config.default_harness as HarnessName;
  if (!KNOWN.includes(name)) {
    throw new Error(`default_harness "${name}" was set up by hand, so init cannot change it. Edit ${CONFIG_REL} instead.`);
  }
  return {
    harnesses: KNOWN.filter((n) => config.harnesses[n]).map((n) => {
      const { models } = config.harnesses[n];
      const smart = models.smart ?? Object.values(models)[0] ?? PLACEHOLDER_MODELS.smart;
      return { name: n, models: { fast: models.fast ?? smart, smart, vision: models.vision ?? smart } };
    }),
    defaultHarness: name,
    mode: config.harnesses[name].mode ?? 'session',
    design: { ...config.design },
    project: structuredClone(config.project),
    rules: {},
    delivery: config.delivery,
    baseBranch: config.base_branch,
  };
}

interface Edit {
  path: string[];
  /** undefined = remove */
  value: unknown;
}

function listEdits(config: ProjectConfig, answers: SetupAnswers): Edit[] {
  const before = answersFromConfig(config);
  const edits: Edit[] = [];
  const set = (path: string[], current: unknown, value: unknown): void => {
    if (JSON.stringify(current) !== JSON.stringify(value)) edits.push({ path, value });
  };

  set(['project', 'setup'], config.project.setup, answers.project.setup);
  set(['project', 'checks'], config.project.checks, answers.project.checks);
  if (config.project.dev && answers.project.dev) {
    set(['project', 'dev', 'command'], config.project.dev.command, answers.project.dev.command);
    set(['project', 'dev', 'url'], config.project.dev.url, answers.project.dev.url);
  } else {
    set(['project', 'dev'], config.project.dev, answers.project.dev);
  }
  set(['design', 'tool'], config.design.tool, answers.design.tool);
  set(['design', 'notes'], config.design.notes, answers.design.notes);
  set(['base_branch'], config.base_branch, answers.baseBranch);
  set(['default_harness'], config.default_harness, answers.defaultHarness);
  set(['delivery'], config.delivery, answers.delivery);

  // Model aliases of every harness after the change. Harnesses with other names are not touched.
  const aliases = new Map<string, string[]>();
  for (const [name, harness] of Object.entries(config.harnesses)) aliases.set(name, Object.keys(harness.models));
  for (const name of KNOWN) {
    const wanted = answers.harnesses.find((h) => h.name === name);
    const existing = config.harnesses[name];
    if (!wanted) {
      set(['harnesses', name], existing, undefined);
      aliases.delete(name);
      continue;
    }
    const extraArgs = name === 'claude-code' && answers.mode === 'cli' ? CLAUDE_UNATTENDED_ARGS : undefined;
    aliases.set(name, [...(aliases.get(name) ?? []), 'fast', 'smart', 'vision']);
    if (!existing) {
      const added = { command: HARNESS_COMMANDS[name], mode: answers.mode, models: wanted.models, ...(extraArgs ? { extra_args: extraArgs } : {}) };
      set(['harnesses', name], undefined, added);
      continue;
    }
    // The default harness must run in the chosen mode. Another one changes only when the answer changed.
    const mode = name === answers.defaultHarness ? (existing.mode ?? 'session') : before.mode;
    if (answers.mode !== mode) set(['harnesses', name, 'mode'], existing.mode, answers.mode);
    for (const alias of ['fast', 'smart', 'vision'] as const) {
      set(['harnesses', name, 'models', alias], existing.models[alias], wanted.models[alias]);
    }
    if (extraArgs && !existing.extra_args) set(['harnesses', name, 'extra_args'], undefined, extraArgs);
  }

  for (const [role, standard] of Object.entries(STANDARD_ROLE_ALIASES) as Array<[Role, string]>) {
    const current = config.roles[role];
    const harness = current?.harness && aliases.has(current.harness) ? current.harness : undefined;
    if (current?.harness && !harness) set(['roles', role, 'harness'], current.harness, undefined);
    const effective = harness ?? answers.defaultHarness;
    const available = aliases.get(effective) ?? [];
    const alias = current?.model ?? 'smart';
    // Configs from before the vision alias sent the designer to "smart".
    const isOld = standard === 'vision' && alias === 'smart' && !config.harnesses[effective]?.models.vision;
    if ((isOld || !available.includes(alias)) && available.includes(standard)) {
      if (current) set(['roles', role, 'model'], current.model, standard);
      else set(['roles', role], undefined, { model: standard });
    }
  }
  return edits;
}

/** The text for a value in place of an existing node, or undefined when the document has to be written again. */
function inlineText(node: unknown, value: unknown): string | undefined {
  if (YAML.isScalar(node) && typeof value === 'string') {
    if (node.type === 'BLOCK_FOLDED' || node.type === 'BLOCK_LITERAL') return undefined;
    const plain = node.type === 'PLAIN' && /^[A-Za-z][A-Za-z0-9._/-]*$/.test(value) && YAML.parse(value) === value;
    return plain ? value : JSON.stringify(value);
  }
  if (YAML.isSeq(node) && node.flow && Array.isArray(value)) return value.length === 0 ? '[]' : `[ ${value.map((v) => JSON.stringify(v)).join(', ')} ]`;
  return undefined;
}

/** Applies the answers and keeps comments, unknown keys and custom values. The result is validated. */
export function updateConfigText(text: string, answers: SetupAnswers): string {
  const edits = listEdits(validateConfig(YAML.parse(text)), answers);
  if (edits.length === 0) return text;

  // Replace values where they stand, last one first so that earlier positions stay valid.
  const doc = YAML.parseDocument(text);
  const structural: Edit[] = [];
  const inline: Array<{ start: number; end: number; text: string }> = [];
  for (const edit of edits) {
    const node = doc.getIn(edit.path, true) as YAML.Node | undefined;
    const replacement = inlineText(node, edit.value);
    if (replacement === undefined || !node?.range || node.anchor) structural.push(edit);
    else inline.push({ start: node.range[0], end: node.range[1], text: replacement });
  }
  let next = text;
  for (const part of inline.sort((a, b) => b.start - a.start)) next = next.slice(0, part.start) + part.text + next.slice(part.end);

  if (structural.length > 0) {
    const crlf = next.includes('\r\n');
    const rest = YAML.parseDocument(next.replaceAll('\r\n', '\n'));
    for (const { path, value } of structural) {
      if (value === undefined) rest.deleteIn(path);
      else rest.setIn(path, rest.createNode(value, { flow: Array.isArray(value) || path[0] === 'roles' }));
    }
    next = rest.toString(LAYOUT);
    if (crlf) next = next.replaceAll('\n', '\r\n');
  }
  validateConfig(YAML.parse(next));
  return next;
}

/** Changed lines only, removed ones with "- " and added ones with "+ ". */
export function diffLines(before: string, after: string): string[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  // common[i][j] = length of the longest common part of a[i..] and b[j..]
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) out.push(`- ${a[i++]}`);
    else out.push(`+ ${b[j++]}`);
  }
  return out;
}
