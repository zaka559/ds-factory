import type { Readable, Writable } from 'node:stream';
import * as clack from '@clack/prompts';
import type { ProjectSection } from '../core/types.js';
import {
  CLAUDE_MODELS,
  HARNESS_LABELS,
  KNOWN_DESIGN_TOOLS,
  NOT_CONNECTED,
  connectedFirst,
  connectionState,
  designConnected,
  isPlaceholder,
  providersOf,
  recommendedDesignTool,
  recommendedModels,
} from './answers.js';
import { isModelId, presetModels, visionCandidates } from './models.js';
import { designFor } from './render.js';
import type { Detection, HarnessAnswers, HarnessDetection, HarnessName, ModelChoice, ModelInfo, RulesAnswers, SetupAnswers, SetupFlags } from './types.js';

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface Prompter {
  select<T extends string>(o: { message: string; choices: Choice<T>[]; initial?: T }): Promise<T>;
  /** Like select, with a search field for long lists. */
  search<T extends string>(o: { message: string; choices: Choice<T>[]; initial?: T }): Promise<T>;
  text(o: { message: string; initial?: string; validate?(value: string): string | undefined }): Promise<string>;
  note(message: string, title?: string): void;
}

export class WizardCancelled extends Error {}

export interface WizardInput {
  detection: Detection;
  flags: SetupFlags;
  initial: SetupAnswers;
  /** false when docs/rules.md exists, because it is never changed. */
  askRules: boolean;
  /** Reconfigure: the design tool in the config is the person's own choice, so a new harness does not replace it. */
  keepDesign?: boolean;
  gitAuthorSet: boolean;
  githubProblems(): string[];
  /** Returns the problem, or undefined when the branch can be used. */
  validateBase(name: string): string | undefined;
  reviewText(answers: SetupAnswers): string;
}

/** clack shows a hint only on the highlighted choice, but people compare choices by it. */
export function clackOptions<T extends string>(choices: Choice<T>[]): Array<{ value: string; label: string }> {
  return choices.map((c) => ({ value: c.value, label: c.hint ? `${c.label}: ${c.hint}` : c.label }));
}

export function clackPrompter(io: { input?: Readable; output?: Writable } = {}): Prompter {
  const answered = <T>(value: T | symbol): T => {
    if (clack.isCancel(value)) throw new WizardCancelled();
    return value as T;
  };
  return {
    async select<T extends string>(o: { message: string; choices: Choice<T>[]; initial?: T }): Promise<T> {
      const options = clackOptions(o.choices);
      return answered(await clack.select<string>({ ...io, message: o.message, options, initialValue: o.initial })) as T;
    },
    async search<T extends string>(o: { message: string; choices: Choice<T>[]; initial?: T }): Promise<T> {
      const options = clackOptions(o.choices);
      const picked = await clack.autocomplete<string>({
        ...io,
        message: o.message,
        options,
        initialValue: o.initial,
        maxItems: 10,
        // "Type a model id" stays visible, because an id that is not listed is the reason to choose it.
        filter: (text, option) => option.value === TYPED || `${option.label ?? ''} ${option.value}`.toLowerCase().includes(text.trim().toLowerCase()),
        // Without a match clack would answer undefined.
        validate: (value) => (value === undefined ? 'Nothing matches. Change the search text.' : undefined),
      });
      return answered(picked) as T;
    },
    async text(o) {
      const validate = o.validate;
      const value = await clack.text({
        ...io,
        message: o.message,
        initialValue: o.initial,
        ...(validate ? { validate: (v: string | undefined) => validate(v ?? '') } : {}),
      });
      return answered<string>(value) ?? '';
    },
    note: (message, title) => clack.note(message, title, io),
  };
}

type StepName = 'harness' | 'mode' | 'models' | 'design' | 'project' | 'delivery';
const TYPED = '';
const ALIASES = ['fast', 'smart', 'vision'] as const;
const ALIAS_USE: Record<keyof ModelChoice, string> = {
  fast: 'sorts incoming requests',
  smart: 'plans, builds and reviews code',
  vision: 'designs and reviews designs, must accept images',
};

export async function runWizard(input: WizardInput, ui: Prompter): Promise<SetupAnswers | undefined> {
  const draft = structuredClone(input.initial);
  const { detection } = input;
  const detected = (name: HarnessName): HarnessDetection =>
    detection.harnesses.find((h) => h.name === name) ?? { name, command: name, installed: false, models: [] };

  const steps: Record<StepName, (flags: SetupFlags) => Promise<void>> = {
    async harness(flags) {
      if (flags.harness) return;
      if (!detection.harnesses.some((h) => h.installed)) {
        ui.note(
          'No harness is installed. Install one, or continue and install it later.\nOpenCode: https://opencode.ai/docs/\nClaude Code: https://code.claude.com/docs/en/setup',
        );
      }
      const sorted = [...detection.harnesses].sort((a, b) => Number(b.installed) - Number(a.installed));
      const choices: Choice<HarnessName | 'both'>[] = sorted.map((h) => ({
        value: h.name,
        label: HARNESS_LABELS[h.name],
        hint: h.installed ? 'installed' : 'not installed',
      }));
      const both = draft.harnesses.length > 1;
      if (both || sorted.every((h) => h.installed)) choices.push({ value: 'both', label: 'Both', hint: 'you choose the default' });
      const picked = await ui.select({
        message: '1/6 Harness: which tool do the agents run in?',
        choices,
        initial: both ? 'both' : draft.defaultHarness,
      });
      const names: HarnessName[] = picked === 'both' ? ['opencode', 'claude-code'] : [picked];
      const next =
        picked === 'both'
          ? await ui.select({
              message: '1/6 Which one is the default?',
              choices: names.map((name) => ({ value: name, label: HARNESS_LABELS[name] })),
              initial: draft.defaultHarness,
            })
          : picked;
      const kept = new Map(draft.harnesses.map((h) => [h.name, h]));
      const changed = next !== draft.defaultHarness;
      draft.harnesses = names.map((name): HarnessAnswers => kept.get(name) ?? { name, models: { ...recommendedModels(detected(name)) } });
      draft.defaultHarness = next;
      if (changed && !flags.designTool && !input.keepDesign) draft.design = designFor(recommendedDesignTool(detected(next).mcp));
    },

    async mode(flags) {
      if (flags.mode) return;
      ui.note(
        [
          'You run them in your chat: one chat leads the job and starts a helper with an empty memory for each role.',
          'The model selected in that chat does the work.',
          '',
          'ds-factory runs them: each role uses the model you choose next. Agents work without asking for each permission,',
          'act as your user account on this computer, and may use paid models.',
        ].join('\n'),
        'Who runs the agents',
      );
      draft.mode = await ui.select({
        message: '2/6 Who runs the agents?',
        choices: [
          { value: 'session', label: 'You run them in your chat', hint: 'recommended' },
          { value: 'cli', label: 'ds-factory runs them' },
        ],
        initial: draft.mode,
      });
    },

    async models(flags) {
      if (draft.mode === 'session') {
        ui.note('Nothing to choose here: the model that you select in the chat does the work. For the designer, select one that can see images.', '3/6 Models');
        return;
      }
      for (const harness of draft.harnesses) {
        await askModels(ui, detected(harness.name), harness, harness.name === draft.defaultHarness ? flags : {});
      }
    },

    async design(flags) {
      const { mcp } = detected(draft.defaultHarness);
      if (!flags.designTool) {
        const others = (mcp ?? []).filter((s) => s.connected).map((s) => designFor(s.name).tool);
        const tools = connectedFirst([...new Set([...KNOWN_DESIGN_TOOLS, ...others, draft.design.tool])], mcp);
        const picked = await ui.select({
          message: '4/6 Design tool: where do the agents design?',
          choices: [...tools.map((tool) => ({ value: tool, label: tool, hint: connectionState(tool, mcp) })), { value: TYPED, label: 'Other' }],
          initial: draft.design.tool,
        });
        const tool = picked || (await ui.text({ message: '4/6 Name of the design tool', validate: (v) => (v.trim() ? undefined : 'Enter a name.') }));
        if (tool !== draft.design.tool) draft.design = designFor(tool);
      }
      if (designConnected(draft.design.tool, mcp) === false) {
        ui.note(`${draft.design.tool} is not connected in ${HARNESS_LABELS[draft.defaultHarness]}. ${NOT_CONNECTED}`, 'Design tool');
      }
    },

    async project() {
      await askProject(ui, draft);
      if (input.askRules) draft.rules = await askRules(ui, draft.rules);
    },

    async delivery(flags) {
      if (!flags.delivery) {
        draft.delivery = await ui.select({
          message: '6/6 Delivery: where does finished work go?',
          choices: [
            { value: 'local', label: 'Local', hint: 'merged into your base branch on this computer; recommended' },
            { value: 'github', label: 'GitHub', hint: 'through pull requests' },
            ...(draft.delivery === 'auto' ? [{ value: 'auto' as const, label: 'Automatic', hint: 'GitHub when it is ready, else local' }] : []),
          ],
          initial: draft.delivery,
        });
      }
      if (draft.delivery === 'github' && !input.gitAuthorSet) {
        const next = await ui.select({
          message: '6/6 GitHub delivery needs your own git author (git config user.name and user.email). What now?',
          choices: [
            { value: 'local', label: 'Use local' },
            { value: 'cancel', label: 'Cancel setup' },
          ],
          initial: 'local',
        });
        if (next === 'cancel') throw new WizardCancelled();
        draft.delivery = 'local';
      } else if (draft.delivery === 'github') {
        const problems = input.githubProblems();
        if (problems.length > 0) ui.note(`GitHub delivery still needs ${problems.join('; ')}.`, 'GitHub');
      }
      if (!flags.base) {
        const base = await ui.text({
          message: '6/6 Base branch: jobs start from it and are delivered to it ("auto" finds main or master)',
          initial: draft.baseBranch,
          validate: input.validateBase,
        });
        draft.baseBranch = base.trim();
      }
    },
  };

  try {
    for (const name of Object.keys(steps) as StepName[]) await steps[name](input.flags);
    for (;;) {
      ui.note(input.reviewText(draft), 'Review');
      const next = await ui.select({
        message: 'Review: write these settings?',
        choices: [
          { value: 'write', label: 'Write files' },
          { value: 'change', label: 'Change an answer' },
          { value: 'cancel', label: 'Cancel' },
        ],
        initial: 'write',
      });
      if (next === 'write') return draft;
      if (next === 'cancel') return undefined;
      const step = await ui.select<StepName>({
        message: 'Which answer do you want to change?',
        choices: [
          { value: 'harness', label: 'Harness' },
          { value: 'mode', label: 'Who runs the agents' },
          { value: 'models', label: 'Models' },
          { value: 'design', label: 'Design tool' },
          { value: 'project', label: 'Project' },
          { value: 'delivery', label: 'Delivery' },
        ],
      });
      // Asked for by the person, so flags no longer hide the question.
      const again: StepName[] = step === 'harness' ? ['harness', 'mode', 'models', 'design'] : [step];
      for (const name of again) await steps[name]({});
    }
  } catch (err) {
    if (err instanceof WizardCancelled) return undefined;
    throw err;
  }
}

function price(m: ModelInfo): string | undefined {
  if (m.outputPrice === undefined) return undefined;
  if (m.outputPrice === 0) return 'free';
  return m.inputPrice === undefined ? `$${m.outputPrice} out` : `$${m.inputPrice} in / $${m.outputPrice} out`;
}

async function askModels(ui: Prompter, detected: HarnessDetection, harness: HarnessAnswers, flags: SetupFlags): Promise<void> {
  const label = HARNESS_LABELS[harness.name];
  const { models } = detected;
  const fromFlags: Partial<ModelChoice> = {
    ...(flags.modelFast ? { fast: flags.modelFast } : {}),
    ...(flags.modelSmart ? { smart: flags.modelSmart } : {}),
    ...(flags.modelVision ? { vision: flags.modelVision } : {}),
  };
  Object.assign(harness.models, fromFlags);
  const open = ALIASES.filter((alias) => !fromFlags[alias]);
  if (open.length === 0) return;

  const pickEach = async (aliases: readonly (keyof ModelChoice)[]): Promise<void> => {
    for (const alias of aliases) harness.models[alias] = await askModel(ui, models, alias, harness.models[alias]);
  };
  if (models.length === 0) {
    ui.note(`The models of ${label} could not be listed. Type the ids, or leave them empty and set them later.`, 'Models');
    return pickEach(open);
  }
  if (models.some((m) => m.outputPrice !== undefined)) {
    ui.note(
      [
        'Prices are catalogue prices per million tokens. A subscription may bill differently.',
        ...(models.some((m) => m.outputPrice === 0) ? ["Free models may use your prompts for training. Check the provider's terms."] : []),
      ].join('\n'),
      'Models',
    );
  }
  if (open.length < ALIASES.length) return pickEach(open);

  const current = harness.models;
  const offers = new Map<string, Partial<ModelChoice>>();
  const choices: Choice<string>[] = [];
  const describe = (choice: Partial<ModelChoice>): string => {
    const named = (id: string): string => {
      const cost = price(models.find((m) => m.id === id) ?? ({} as ModelInfo));
      return cost ? `${id} (${cost})` : id;
    };
    const smart = choice.smart ?? '';
    return [
      named(smart),
      ...(choice.fast !== smart && choice.fast ? [`fast ${named(choice.fast)}`] : []),
      ...(choice.vision === undefined ? ['you choose the vision model'] : choice.vision !== smart ? [`vision ${named(choice.vision)}`] : []),
    ].join(', ');
  };
  const offer = (value: string, text: string, choice: Partial<ModelChoice> | undefined): void => {
    if (!choice) return;
    offers.set(value, choice);
    choices.push({ value, label: text, hint: describe(choice) });
  };
  if (harness.name === 'claude-code') {
    offer('recommended', 'Recommended', CLAUDE_MODELS);
  } else {
    const providers = providersOf(models);
    const mine = models.find((m) => m.id === current.smart)?.provider ?? providers[0];
    const provider =
      providers.length > 1
        ? await ui.search({
            message: `3/6 ${label}: which model provider?`,
            choices: providers.map((p) => ({ value: p, label: p, hint: `${models.filter((m) => m.provider === p).length} models` })),
            initial: mine,
          })
        : providers[0];
    offer('free', 'Free', presetModels(models, provider, 'free'));
    offer('low', 'Low cost', presetModels(models, provider, 'low'));
    offer('premium', 'Premium', presetModels(models, provider, 'premium'));
  }
  const matching = [...offers].find(
    ([, o]) => o.fast === current.fast && o.smart === current.smart && (o.vision === undefined || o.vision === current.vision),
  )?.[0];
  if (!matching && !isPlaceholder(current.smart)) {
    offers.set('current', { ...current });
    choices.unshift({ value: 'current', label: 'Keep the current models', hint: describe(current) });
  }
  choices.push({ value: 'pick', label: 'Pick each', hint: 'choose the fast, smart and vision model yourself' });

  const picked = await ui.select({ message: `3/6 Models for ${label}`, choices, initial: matching ?? choices[0].value });
  const chosen = offers.get(picked);
  if (!chosen) return pickEach(ALIASES);
  Object.assign(harness.models, chosen);
  if (chosen.vision === undefined) await pickEach(['vision']);
}

async function askModel(ui: Prompter, models: ModelInfo[], alias: keyof ModelChoice, current: string): Promise<string> {
  const initial = isPlaceholder(current) ? undefined : current;
  const list = alias === 'vision' ? visionCandidates(models) : models;
  if (list.length > 0) {
    const choices: Choice<string>[] = list.map((m) => {
      const hint = [price(m), alias === 'vision' && m.vision === undefined ? 'vision support unknown' : undefined].filter(Boolean).join(', ');
      return { value: m.id, label: m.id, ...(hint ? { hint } : {}) };
    });
    if (initial && !list.some((m) => m.id === initial)) choices.unshift({ value: initial, label: initial, hint: 'current' });
    choices.push({ value: TYPED, label: 'Type a model id' });
    const picked = await ui.search({ message: `3/6 The ${alias} model (${ALIAS_USE[alias]})`, choices, initial });
    if (picked !== TYPED) return picked;
  }
  const typed = await ui.text({
    message: `3/6 Type the ${alias} model id (${ALIAS_USE[alias]}), or leave it empty to set it later`,
    initial: initial ?? '',
    validate: (v) => (v.trim() === '' || isModelId(v.trim()) ? undefined : 'Use letters, digits and . _ : / @ # - only.'),
  });
  return typed.trim() || current;
}

function splitCommands(value: string): string[] {
  return value.split(';').map((c) => c.trim()).filter(Boolean);
}

async function askProject(ui: Prompter, draft: SetupAnswers): Promise<void> {
  const { project } = draft;
  const show = (list: string[]): string => list.join('; ') || 'none';
  ui.note(`Setup:  ${show(project.setup)}\nChecks: ${show(project.checks)}\nDev:    ${project.dev?.command ?? 'none'}`, 'Project commands');
  const next = await ui.select({
    message: '5/6 Project commands: are these right?',
    choices: [
      { value: 'use', label: 'Use these' },
      { value: 'edit', label: 'Edit' },
    ],
    initial: 'use',
  });
  if (next === 'use') return;
  const setup = await ui.text({ message: '5/6 Setup commands, separated by ;', initial: project.setup.join('; ') });
  const checks = await ui.text({ message: '5/6 Check commands (lint, test, build), separated by ;', initial: project.checks.join('; ') });
  const dev = await ui.text({
    message: '5/6 Dev server command with {port}, or empty to skip the browser check',
    initial: project.dev?.command ?? '',
    validate: (v) => (v.trim() === '' || v.includes('{port}') ? undefined : 'The command must contain {port}.'),
  });
  const edited: ProjectSection = { root: project.root, setup: splitCommands(setup), checks: splitCommands(checks) };
  if (dev.trim()) edited.dev = { command: dev.trim(), url: project.dev?.url ?? 'http://127.0.0.1:{port}' };
  draft.project = edited;
}

async function askRules(ui: Prompter, rules: RulesAnswers): Promise<RulesAnswers> {
  const type = await ui.text({ message: '5/6 Project type, for example web app (empty to skip)', initial: rules.type ?? '' });
  const platforms = await ui.text({ message: '5/6 Platforms, for example responsive web (empty to skip)', initial: rules.platforms ?? '' });
  const styling = await ui.text({ message: '5/6 Styling or UI library, for example Tailwind CSS (empty to skip)', initial: rules.styling ?? '' });
  return {
    ...(type.trim() ? { type: type.trim() } : {}),
    ...(platforms.trim() ? { platforms: platforms.trim() } : {}),
    ...(rules.stack ? { stack: rules.stack } : {}),
    ...(styling.trim() ? { styling: styling.trim() } : {}),
  };
}
