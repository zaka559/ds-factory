import { presetCandidates, presetModels } from './models.js';
import { CLAUDE_UNATTENDED_ARGS, PLACEHOLDER_MODELS, defaultAnswers, designFor } from './render.js';
import type { Detection, HarnessDetection, HarnessName, McpServer, ModelChoice, ModelInfo, PresetName, SetupAnswers, SetupFlags } from './types.js';

export const HARNESS_LABELS: Record<HarnessName, string> = { opencode: 'OpenCode', 'claude-code': 'Claude Code' };
export const CLAUDE_MODELS: ModelChoice = { fast: 'haiku', smart: 'opus', vision: 'opus' };
/** In order of preference: the first connected one is recommended, and the first of all when none is. */
export const KNOWN_DESIGN_TOOLS = ['Penpot', 'Pencil (pen.dev)', 'Figma'];
export const NOT_CONNECTED = 'Design tasks will stop until it is connected.';

export function isPlaceholder(id: string): boolean {
  return Object.values(PLACEHOLDER_MODELS).includes(id);
}

export function providersOf(models: ModelInfo[]): string[] {
  return [...new Set(models.map((m) => m.provider))].sort((a, b) => Number(b === 'opencode') - Number(a === 'opencode') || (a < b ? -1 : 1));
}

/** Free, then low cost. Premium is never picked without asking. */
export function recommendedModels(harness: HarnessDetection): ModelChoice {
  if (harness.name === 'claude-code') return CLAUDE_MODELS;
  const allowed: PresetName[] = [];
  for (const preset of ['free', 'low'] as const) {
    allowed.unshift(preset);
    for (const provider of providersOf(harness.models)) {
      const found = presetModels(harness.models, provider, preset);
      if (!found) continue;
      const vision = found.vision ?? allowed.flatMap((p) => presetCandidates(harness.models, p)).find((m) => m.vision)?.id;
      return { fast: found.fast, smart: found.smart, vision: vision ?? PLACEHOLDER_MODELS.vision };
    }
  }
  return PLACEHOLDER_MODELS;
}

/** undefined = unknown */
export function designConnected(tool: string, mcp: McpServer[] | undefined): boolean | undefined {
  return mcp?.some((s) => s.connected && designFor(s.name).tool === designFor(tool).tool);
}

export function recommendedDesignTool(mcp: McpServer[] | undefined): string {
  return KNOWN_DESIGN_TOOLS.find((tool) => designConnected(tool, mcp)) ?? KNOWN_DESIGN_TOOLS[0];
}

/** "Pencil (pen.dev)" is `--design-tool pencil`. */
const flagValue = (tool: string): string => tool.toLowerCase().split(' ')[0];

/** Connected ones first, because those work without more setup. */
export function connectedFirst(tools: string[], mcp: McpServer[] | undefined): string[] {
  return [...tools].sort((a, b) => Number(designConnected(b, mcp) ?? false) - Number(designConnected(a, mcp) ?? false));
}

export function connectionState(tool: string, mcp: McpServer[] | undefined): string {
  const connected = designConnected(tool, mcp);
  return connected === undefined ? 'could not be checked' : connected ? 'connected' : 'not connected';
}

/** What init would ask in a terminal and no flag has answered, one line per flag. */
export function openQuestions(detection: Detection, flags: SetupFlags, answers: SetupAnswers): string[] {
  const { mcp } = detection.harnesses.find((h) => h.name === answers.defaultHarness) ?? {};
  const { models } = answers.harnesses[0];
  const open: Array<[string, string]> = [];
  if (!flags.harness && detection.harnesses.filter((h) => h.installed).length !== 1) {
    open.push(['--harness', detection.harnesses.map((h) => `${h.name} (${h.installed ? 'installed' : 'not installed'})`).join(', ')]);
  }
  if (!flags.mode) open.push(['--mode', 'session (recommended: one chat of yours leads the job, and its model does the work), cli (ds-factory runs the agents unattended, with the --model-... flags)']);
  if (answers.mode === 'cli') for (const [alias, given] of [['fast', flags.modelFast], ['smart', flags.modelSmart], ['vision', flags.modelVision]] as const) {
    if (!given) open.push([`--model-${alias}`, isPlaceholder(models[alias]) ? 'no suitable model was found, so pass an id' : `recommended: ${models[alias]}`]);
  }
  if (!flags.designTool) {
    open.push(['--design-tool', connectedFirst(KNOWN_DESIGN_TOOLS, mcp).map((tool) => `${flagValue(tool)} (${connectionState(tool, mcp)})`).join(', ')]);
  }
  if (!flags.delivery) open.push(['--delivery', 'local (recommended), github']);
  if (!flags.base) open.push(['--base', 'auto (recommended), or a branch name']);
  return open.map(([flag, choices]) => `${flag.padEnd(16)}${choices}`);
}

export function recommendedAnswers(detection: Detection, flags: SetupFlags): { answers: SetupAnswers; warnings: string[] } {
  const warnings: string[] = [];
  const name = flags.harness ?? detection.harnesses.find((h) => h.installed)?.name ?? 'opencode';
  const harness = detection.harnesses.find((h) => h.name === name) ?? detection.harnesses[0];
  if (!harness.installed) warnings.push(`${HARNESS_LABELS[name]} is not installed.`);

  const suggested = recommendedModels(harness);
  const models: ModelChoice = {
    fast: flags.modelFast ?? suggested.fast,
    smart: flags.modelSmart ?? suggested.smart,
    vision: flags.modelVision ?? suggested.vision,
  };
  const missing = (['fast', 'smart', 'vision'] as const).filter((alias) => isPlaceholder(models[alias]));
  if (missing.length > 0 && flags.mode === 'cli') warnings.push(`No suitable model was found. Pass ${missing.map((alias) => `--model-${alias} <id>`).join(' ')}.`);

  const design = designFor(flags.designTool ?? recommendedDesignTool(harness.mcp));
  if (!designConnected(design.tool, harness.mcp)) {
    const state = harness.mcp ? 'is not connected' : 'could not be checked';
    warnings.push(`${design.tool} ${state} in ${HARNESS_LABELS[name]}. ${NOT_CONNECTED}`);
  }

  const others = flags.designTool ? [] : KNOWN_DESIGN_TOOLS.filter((tool) => tool !== design.tool && designConnected(tool, harness.mcp));
  for (const tool of others) warnings.push(`${tool} is also connected. To use it, pass --design-tool ${flagValue(tool)}.`);

  return {
    answers: {
      ...defaultAnswers(detection.project),
      harnesses: [{ name, models }],
      defaultHarness: name,
      mode: flags.mode ?? 'session',
      design,
      rules: detection.rules,
      delivery: flags.delivery ?? 'local',
      baseBranch: flags.base ?? 'auto',
    },
    warnings,
  };
}

export function describeDetection(detection: Detection): string[] {
  return detection.harnesses.map((h) => {
    if (!h.installed) return `${HARNESS_LABELS[h.name]} not found`;
    const connected = h.mcp?.filter((s) => s.connected).map((s) => s.name) ?? [];
    const facts = [
      h.models.length > 0 ? `${h.models.length} models` : 'models could not be listed',
      h.mcp === undefined ? 'MCP servers could not be checked' : connected.length > 0 ? `${connected.join(', ')} connected` : 'no MCP server connected',
    ];
    return `${HARNESS_LABELS[h.name]}${h.version ? ` ${h.version}` : ''}, ${facts.join(', ')}`;
  });
}

export function summarizeAnswers(answers: SetupAnswers): string {
  const { project, rules } = answers;
  const commands = (list: string[]): string => list.join('; ') || 'none';
  return [
    ...answers.harnesses.flatMap((h) => [
      `Harness:   ${HARNESS_LABELS[h.name]}${answers.harnesses.length > 1 && h.name === answers.defaultHarness ? ' (default)' : ''}`,
      ...(answers.mode === 'cli' ? [`  fast:    ${h.models.fast}`, `  smart:   ${h.models.smart}`, `  vision:  ${h.models.vision}`] : []),
      ...(h.name === 'claude-code' && answers.mode === 'cli' ? [`  runs with ${CLAUDE_UNATTENDED_ARGS.join(' ')}`] : []),
    ]),
    `Agents:    ${answers.mode === 'cli' ? 'ds-factory runs them unattended' : 'you run them in your chat (its model does the work)'}`,
    `Design:    ${answers.design.tool}`,
    `Setup:     ${commands(project.setup)}`,
    `Checks:    ${commands(project.checks)}`,
    `Dev:       ${project.dev?.command ?? 'none (browser check is skipped)'}`,
    ...(Object.values(rules).some(Boolean) ? [`Rules:     ${[rules.type, rules.platforms, rules.stack, rules.styling].filter(Boolean).join(' | ')}`] : []),
    `Delivery:  ${answers.delivery}, base branch ${answers.baseBranch}`,
  ].join('\n');
}
