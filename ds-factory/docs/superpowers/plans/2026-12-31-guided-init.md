# Guided `ds-factory init` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ds-factory init` detects the machine's setup, explains each choice, and writes a config that works without hand-editing.

**Architecture:** Detection collects facts, a pure function turns them into recommended answers, and the wizard lets the person change those answers. `initProject` stays synchronous and turns answers into files. The CLI connects the parts, and tests replace detection and prompts with fakes.

**Tech Stack:** TypeScript (ESM, NodeNext), Node 24, `yaml`, `@clack/prompts` ^1.9.1, `node:test` through `tsx`.

**Spec:** [2026-12-31-guided-init-design.md](../specs/2026-12-31-guided-init-design.md)

## Global Constraints

- Node.js 24+. The only new dependency is `@clack/prompts`; only `src/setup/wizard.ts` imports it.
- Only OpenCode and Claude Code are supported.
- New configs write `mode` explicitly, `cli` by default. The parser fallback in `src/core/config.ts` stays `session`.
- Every detection command has a 15-second limit; the models.dev request has a 10-second limit. A failure means "unknown", never a crash.
- No test calls a real harness, a real model or the network.
- The person's project and user data never leave the machine.
- Init makes no test calls to models.
- No `<fill>` text in generated files.
- Nothing is written before "Write files".

## Review Focus

1. The harness command hangs or prints an error: init still finishes and lets the person type values (Task 2).
2. The person presses Ctrl+C on any question: the folder stays byte-for-byte unchanged (Task 4).
3. A typed model id contains shell characters or starts with `-`: it is refused before it reaches the config (Tasks 1 and 5).
4. An existing config has comments, custom aliases or custom arguments: `--reconfigure` keeps them (Task 6).
5. An old config sends the designer to a text-only model: `doctor` warns, but does not fail on missing data (Task 7).

## Running tests

Run one new test file while working:

```sh
npx tsx --test test/setup.test.ts
```

Before each commit, run the type check and **all** test files. Start each file as its own process, at most four at once (the development machine has four cores). Split `e2e`, `loopholes` and `project` in two with `--test-name-pattern` / `--test-skip-pattern`, using the same pattern for both halves so that no test is missed. Baseline before this work: 91 tests, all passing.

## Files

| File | Responsibility |
|---|---|
| `src/setup/types.ts` (new) | Shared types |
| `src/setup/models.ts` (new) | Catalogue join, filters, presets, id validation |
| `src/setup/detect.ts` (new) | Harness, model, MCP and project detection |
| `src/setup/answers.ts` (new) | Recommended answers from detection and flags |
| `src/setup/render.ts` (new) | Config text, rules text, design notes |
| `src/setup/wizard.ts` (new) | Questions and the clack adapter |
| `src/setup/reconfigure.ts` (new) | Edit an existing config in place, diff |
| `src/commands/init.ts` | Write files from answers |
| `src/commands/doctor.ts` | Two new warnings, better fixes |
| `src/cli.ts` | Flags and wiring |
| `test/setup.test.ts` (new) | Tests for `src/setup/*` and the new CLI paths |

`answers.ts`, `render.ts` and `reconfigure.ts` are not in the spec's table. They keep `init.ts` and `wizard.ts` small.

## Task 0: Separate the existing work

- [ ] **Step 1:** With the user's go-ahead, create branch `guided-init` from `main`.
- [ ] **Step 2:** Commit the existing uncommitted changes there as their own commit, without `docs/superpowers/`.
- [ ] **Step 3:** Commit the spec and this plan: `docs: add guided init design and plan`.
- [ ] **Step 4:** `git status --short` prints nothing.

---

### Task 1: Model catalogue and presets

**Files:** Create `src/setup/types.ts`, `src/setup/models.ts`, `test/setup.test.ts`. Modify `package.json` (add the test file to `test`).

**Interfaces — produces:**

```ts
// types.ts
export type HarnessName = 'opencode' | 'claude-code';
export type HarnessMode = 'cli' | 'session';
export type PresetName = 'free' | 'low' | 'premium';
export interface ModelInfo {
  id: string;            // provider/model
  provider: string;
  known: boolean;        // found in the catalogue
  vision?: boolean;      // undefined = unknown
  eligible: boolean;     // may be used by presets
  inputPrice?: number;   // USD per million tokens
  outputPrice?: number;
  released?: string;
}
export interface ModelChoice { fast: string; smart: string; vision: string }

// models.ts
export type Catalogue = Record<string, { models?: Record<string, unknown> }>;
export function isModelId(value: string): boolean;
export function joinCatalogue(ids: string[], catalogue: Catalogue): ModelInfo[];
export function presetModels(models: ModelInfo[], provider: string, preset: PresetName): { fast: string; smart: string; vision?: string } | undefined;
export function visionCandidates(models: ModelInfo[]): ModelInfo[]; // known text-only models removed
```

- [ ] **Step 1: Write the failing tests** with this catalogue (all entries have `tool_call: true`, text output and 200,000 context unless noted):

| id | vision | output price | released | note |
|---|---|---|---|---|
| `p/free-old` | yes | 0 | 2026-01-01 | |
| `p/free-new` | no | 0 | 2026-06-01 | |
| `p/low-a`, `p/low-b` | yes | 5 | 2026-05-01 | tie |
| `p/prem` | yes | 5.01 | 2026-05-01 | |
| `p/small` | yes | 0 | 2026-12-01 | context 127,999 |
| `p/notools` | yes | 0 | 2026-12-01 | `tool_call: false` |
| `p/gone` | yes | 0 | 2026-12-01 | `status: "deprecated"` |
| `p/org/nested` | yes | none | 2026-12-01 | id contains a second `/` |

```ts
assert.deepEqual(presetModels(models, 'p', 'free'), { fast: 'p/free-new', smart: 'p/free-new', vision: 'p/free-old' });
assert.deepEqual(presetModels(models, 'p', 'low'), { fast: 'p/low-a', smart: 'p/low-a', vision: 'p/low-a' });
assert.equal(presetModels(models, 'p', 'premium')?.smart, 'p/prem');
assert.equal(presetModels(models, 'other', 'free'), undefined);
assert.equal(joinCatalogue(['p/org/nested'], catalogue)[0].known, true);
assert.deepEqual(joinCatalogue(['p/missing'], catalogue)[0], { id: 'p/missing', provider: 'p', known: false, eligible: false });
const seen = visionCandidates(joinCatalogue(['p/free-new', 'p/free-old', 'p/missing'], catalogue)).map((m) => m.id);
assert.deepEqual(seen, ['p/free-old', 'p/missing']);
for (const ok of ['haiku', 'p/a-1.5:free', 'p/org/m@1#high']) assert.equal(isModelId(ok), true);
for (const bad of ['', '-x', 'a b', 'a&b', 'a"b', 'a%b', 'a;b']) assert.equal(isModelId(bad), false);
```

- [ ] **Step 2:** Run `test/setup.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement. `isModelId` is `/^[A-Za-z0-9][A-Za-z0-9._:/@#-]*$/`. Split ids at the first `/`; ignore a `#variant` suffix for the lookup. Eligible means tools, text output, context of at least 128,000 and not deprecated. Malformed catalogue entries count as not found.
- [ ] **Step 4:** Run the file again. Expected: PASS.
- [ ] **Step 5:** Run the full check, then commit `feat: add model catalogue and presets`.

---

### Task 2: Detection

**Files:** Create `src/setup/detect.ts`. Move `detectPackageManager` and `detectProject` there from `src/commands/init.ts`. Test in `test/setup.test.ts`.

**Interfaces — consumes:** Task 1 types, `spawnCommand` (`src/adapters/process.ts`), `commandExists` (`src/commands/doctor.ts`).

**Produces:**

```ts
// types.ts
export interface McpServer { name: string; connected: boolean }
export interface HarnessDetection {
  name: HarnessName;
  command: string;
  installed: boolean;
  version?: string;
  models: ModelInfo[];
  mcp?: McpServer[];     // undefined = could not be checked
}
export interface RulesAnswers { type?: string; platforms?: string; stack?: string; styling?: string }
export interface Detection {
  harnesses: HarnessDetection[];   // always opencode, then claude-code
  project: ProjectSection;
  rules: RulesAnswers;
  notes: string[];
}

// detect.ts
export interface DetectDeps {
  run(command: string, args: string[], cwd: string): Promise<string | undefined>; // stdout, undefined on failure
  exists(command: string): boolean;
  readText(file: string): string | undefined;
  fetchCatalogue?(): Promise<Catalogue | undefined>;  // left out = no network
}
export const realDeps: DetectDeps;
export function parseOpencodeMcp(stdout: string): McpServer[];
export function parseClaudeMcp(stdout: string): McpServer[];
export function detectHarness(name: HarnessName, command: string, cwd: string, deps: DetectDeps): Promise<HarnessDetection>;
export function detectProject(cwd: string): { project: ProjectSection; rules: RulesAnswers; notes: string[] };
export function detectSetup(cwd: string, deps?: DetectDeps): Promise<Detection>;
```

- [ ] **Step 1: Write the failing tests** with fake deps:

```ts
assert.deepEqual(parseOpencodeMcp('✓ pencil  connected\r\n✗ figma  failed\r\n'), [{ name: 'pencil', connected: true }, { name: 'figma', connected: false }]);
assert.deepEqual(parseClaudeMcp('plugin:x:figma: https://a.b/mcp (HTTP) - ✔ Connected\npenpot: npx penpot - ✘ Failed to connect\nn: https://n - ! Needs authentication'),
  [{ name: 'plugin:x:figma', connected: true }, { name: 'penpot', connected: false }, { name: 'n', connected: false }]);
assert.deepEqual(parseOpencodeMcp(''), []);
```

  Named tests with these assertions:
  - `detect: missing harness runs nothing`: `exists` returns false, so `installed` is false and `run` is never called.
  - `detect: failing commands become unknown`: `run` returns undefined, so `installed` is true, `models` is `[]` and `mcp` is undefined.
  - `detect: local catalogue is enough`: every id is in the file, so `fetchCatalogue` is not called.
  - `detect: missing ids use the live catalogue`: called once, and its details are used. A second case returns undefined, and the ids stay with `known: false`.
  - `detect: broken local catalogue file is ignored`: content `{` does not throw.
  - `detect: rules suggestions`: dependencies `next` + `tailwindcss` give type `Web app`, platforms `Responsive web`, stack `Next.js`, styling `Tailwind CSS`. `expo` gives `Mobile app` and `iOS, Android`. `electron` gives `Desktop app`. No `package.json` gives `{}`.

- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - OpenCode commands: `--version`, `models`, `mcp list`, `debug paths`, all started together. The catalogue is `models.json` in the `cache` folder that `debug paths` prints.
  - Claude commands: `--version`, `mcp list`. Its models are `haiku`, `opus` and `sonnet`, with `provider: 'claude'`, `known: true`, `vision: true`, `eligible: false` and no prices.
  - `realDeps.run` uses `spawnCommand` with `timeoutMs: 15_000` and `shell` on Windows, and returns undefined for a timeout, an error or a non-zero exit. Strip ANSI codes before parsing.
  - `realDeps.fetchCatalogue` reads `https://models.dev/api.json` with `AbortSignal.timeout(10_000)` and no extra headers.
  - Other frameworks for `stack`: Vite, React, Vue, Svelte, Astro. Other `styling` values: MUI, Chakra UI, styled-components, Sass.
- [ ] **Step 4:** Run the file. Expected: PASS.
- [ ] **Step 5:** Run the full check, then commit `feat: detect harnesses, models and design tools`.

---

### Task 3: Write files from answers

**Files:** Create `src/setup/render.ts`. Modify `src/commands/init.ts`, `src/commands/doctor.ts` (placeholder pattern), `test/project.test.ts`.

**Interfaces — produces:**

```ts
// types.ts
export interface HarnessAnswers { name: HarnessName; models: ModelChoice }
export interface SetupAnswers {
  harnesses: HarnessAnswers[];
  defaultHarness: HarnessName;
  mode: HarnessMode;
  design: { tool: string; notes: string };
  project: ProjectSection;
  rules: RulesAnswers;
  delivery: 'auto' | 'github' | 'local';
  baseBranch: string;
}

// render.ts
export const PLACEHOLDER_MODELS: ModelChoice; // provider/fast-model, provider/smart-model, provider/vision-model
export const CLAUDE_UNATTENDED_ARGS: string[]; // ['--permission-mode', 'auto']
export const STANDARD_ROLE_ALIASES: Record<Role, 'fast' | 'smart' | 'vision'>;
export function designFor(tool: string): { tool: string; notes: string };
export function defaultAnswers(project: ProjectSection): SetupAnswers; // OpenCode, placeholders, cli, Pencil, local, auto
export function renderConfig(answers: SetupAnswers): string;
export function renderRules(rules: RulesAnswers, project: ProjectSection): string;

// init.ts
interface InitOptions { /* existing fields */ answers?: SetupAnswers }  // nonInteractive is removed
```

- [ ] **Step 1: Write the failing tests** in `test/setup.test.ts`:
  - `renderConfig: only selected harnesses`: OpenCode only gives `Object.keys(config.harnesses)` equal to `['opencode']` after `validateConfig(YAML.parse(text))`, with `mode: 'cli'`.
  - `renderConfig: roles`: `intake` is `fast`; `designer` and `reviewer-design` are `vision`; the other five are `smart`.
  - `renderConfig: Claude permissions`: `extra_args` equals `['--permission-mode', 'auto']` for `cli` and is absent for `session`.
  - `renderConfig: quoting`: a design tool named `My "tool": #1` survives the round trip.
  - `renderRules: no blanks`: empty answers contain neither `<fill` nor an empty `- Label:` line. Filled answers contain `- Project type: Web app`. Checks from `project.checks` appear on the `Lint/format/typecheck commands` line.
  - `initProject: answers`: base branch, delivery and models from the answers are in the loaded config. An existing `docs/rules.md` keeps its bytes.

- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Move the config text into `render.ts` and keep the existing explanatory comments that are still true. The mode comment must state that `cli` runs agents unattended and that `session` ignores the model ids.
  - `designFor` recognises names in this order: `/penpot/i` as `Penpot`, `/figma/i` as `Figma`, `/pencil|pen\.dev/i` as `Pencil (pen.dev)`. Other names are kept. Every note ends with the current sentence about raster previews. Pencil adds "Save the editable .pen file in the task folder and put its path in notes.md." Figma and Penpot add "Put the file link in notes.md."
  - Without `answers`, `initProject` uses `defaultAnswers`. Explicit `delivery` and `base` options win over answers.
  - Delete `askYesNo` and its two questions. Always print the existing references note.
  - `PLACEHOLDER_RE` also matches `provider/vision-model`.
- [ ] **Step 4:** Update `test/project.test.ts` for the new defaults: no `claude-code` harness, `designer` uses `vision`, three placeholder problems, and the new `renderConfig` argument. Change no other assertion.
- [ ] **Step 5:** Run both files. Expected: PASS.
- [ ] **Step 6:** Run the full check, then commit `feat: write init files from setup answers`.

---

### Task 4: Recommended answers and wizard

**Files:** Create `src/setup/answers.ts`, `src/setup/wizard.ts`. Modify `package.json` and `package-lock.json` (`npm install @clack/prompts@^1.9.1`).

**Interfaces — produces:**

```ts
// types.ts
export interface SetupFlags {
  harness?: HarnessName; mode?: HarnessMode;
  modelFast?: string; modelSmart?: string; modelVision?: string;
  designTool?: string; delivery?: 'auto' | 'github' | 'local'; base?: string;
}

// answers.ts
export function recommendedAnswers(detection: Detection, flags: SetupFlags): { answers: SetupAnswers; warnings: string[] };

// wizard.ts
export interface Choice<T> { value: T; label: string; hint?: string }
export interface Prompter {
  select<T>(o: { message: string; choices: Choice<T>[]; initial?: T }): Promise<T>;
  search<T>(o: { message: string; choices: Choice<T>[]; initial?: T }): Promise<T>;
  text(o: { message: string; initial?: string; validate?(v: string): string | undefined }): Promise<string>;
  note(message: string, title?: string): void;
}
export class WizardCancelled extends Error {}
export function clackPrompter(): Prompter;
export interface WizardInput {
  detection: Detection;
  flags: SetupFlags;
  initial: SetupAnswers;
  askRules: boolean;                               // false when docs/rules.md exists
  gitAuthorSet: boolean;
  githubProblems(): string[];
  validateBase(name: string): string | undefined;  // error text
  reviewText(answers: SetupAnswers): string;
}
export function runWizard(input: WizardInput, ui: Prompter): Promise<SetupAnswers | undefined>; // undefined = cancelled
```

- [ ] **Step 1: Write the failing tests for `recommendedAnswers`:**
  - Installed harness wins: only Claude installed gives default `claude-code` with `haiku`, `opus`, `opus`.
  - Both installed: only OpenCode is selected. Neither: OpenCode with placeholders and a warning that contains `--model-fast`.
  - Models: Free before Low cost, across providers; provider `opencode` first, then alphabetical. With only premium models, the placeholders stay.
  - No vision model in the preset: use the newest eligible vision model at the same or a lower price level from any provider, else the vision placeholder with a warning.
  - Design tool: the first connected of Pencil, Figma, Penpot. Otherwise Pencil with a warning that design tasks will stop until it is connected.
  - Every flag overrides its detected value.
- [ ] **Step 2: Write the failing wizard tests** with a scripted `Prompter` that answers by message and records every question:
  - Accepting every initial value returns answers equal to `initial`.
  - A flag for a question removes that question.
  - `session` mode: a note says the model selected in the chat does the work.
  - `cli` mode: a note contains `without asking for each permission`, `your user account` and `paid models`.
  - A preset with no models is not offered; offered presets show the exact id and price in the hint.
  - A preset without a vision model asks for the vision model separately.
  - In `session` mode, the model question says that the choice is advice only.
  - "Pick each": the vision list has no known text-only model, and unknown ones have the hint `vision support unknown`.
  - Selecting GitHub without a git author offers only "Use local" or "Cancel setup".
  - "Change an answer", then "Delivery", asks only the delivery questions and returns to the review.
  - `WizardCancelled` thrown at each question in turn returns undefined.
- [ ] **Step 3:** Run the file. Expected: FAIL.
- [ ] **Step 4:** Implement.
  - One function per step (`harness`, `mode`, `models`, `design`, `project`, `delivery`), all editing one draft. Changing the harness runs the mode, models and design steps again.
  - Skip the provider question when there is only one provider.
  - Free models show "Free models may use your prompts for training. Check the provider's terms." Prices show "Catalogue prices. A subscription may bill differently."
  - Project commands: "Use these" or "Edit". Editing uses one text field each for setup, checks and dev, with commands separated by `;`. A non-empty dev command must contain `{port}`; keep the current URL or use `http://127.0.0.1:{port}`.
  - With no harness installed, show `https://opencode.ai/docs/` and `https://code.claude.com/docs/en/setup`, and allow continuing.
  - `clackPrompter` throws `WizardCancelled` when `isCancel` is true. `search` uses clack's `autocomplete`.
- [ ] **Step 5:** Run the file. Expected: PASS.
- [ ] **Step 6:** Run the full check, then commit `feat: add guided init wizard`.

---

### Task 5: CLI wiring

**Files:** Modify `src/cli.ts`, `test/project.test.ts`. Test in `test/setup.test.ts`.

**Interfaces — produces:**

```ts
export interface CliDeps {
  keepDashboard?: boolean;
  detect?: (cwd: string) => Promise<Detection>;
  prompter?: Prompter;       // when set, counts as an interactive terminal
}
export async function runCli(argv: string[], ioArg?: Partial<CliIO>, cliOpts?: CliDeps): Promise<number>;
```

- [ ] **Step 1: Write the failing tests**, always with a fake `detect`:
  - `init --yes` writes the recommended config and exits 0. Output contains the chosen model id, `run unattended` and `--mode session`.
  - Without a terminal and without `--yes`, the result is the same.
  - With a prompter, "Write files" creates the config. Cancelling prints `Nothing was written.`, exits 1 and leaves an empty folder empty, without `.git`.
  - With an existing config, plain `init` calls neither `detect` nor the prompter, keeps the config bytes and prints `init --reconfigure`.
  - `--model-fast "a&b"`, `--harness codex` and `--mode auto` exit 1 before anything is written.
  - With `DS_FACTORY_AGENT=1`, `init` exits 1 and writes nothing.
  - After writing, the output lists doctor problems only, or `Doctor: OK`. The exit code stays 0. The last line is `Next: npx ds-factory brief <file>`.
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement. Order: read and validate flags, stop at an existing config, detect, recommended answers, wizard when interactive, `initProject`, doctor. With `--new`, use the existing `vite-react-ts` preset as `answers.project`. Add `init` to `HUMAN_COMMANDS`. Update both help texts.
- [ ] **Step 4:** In `test/project.test.ts`, pass a fake `detect` to `cli: init + doctor through the CLI`, and replace the assertion for the old "edit model ids" line.
- [ ] **Step 5:** Run both files. Expected: PASS.
- [ ] **Step 6:** Run the full check, then commit `feat: run the guided setup from init`.

---

### Task 6: `init --reconfigure`

**Files:** Create `src/setup/reconfigure.ts`. Modify `src/cli.ts`. Test in `test/setup.test.ts`.

**Interfaces — produces:**

```ts
export function answersFromConfig(config: ProjectConfig): SetupAnswers;
export function updateConfigText(text: string, answers: SetupAnswers): string; // validated before it is returned
export function diffLines(before: string, after: string): string[];            // only changed lines, prefixed "- " or "+ "
```

- [ ] **Step 1: Write the failing tests:**
  - A config with a comment, an unknown top-level key, `max_rounds: 5`, a custom alias `cheap` used by `planner`, and custom `extra_args` keeps all five after the smart model changes.
  - `designer: { model: smart }` becomes `vision`. A role's `harness` stays while that harness exists and is removed when it does not.
  - Same answers on a config made by `renderConfig` give identical text and an empty diff.
  - The CLI prints the diff before asking to write. Cancel keeps the bytes.
  - `--reconfigure --yes --model-smart p/x` changes only that model.
  - An active run lock exits 1 with the existing lock message, and the config is unchanged.
  - No config: exits 1 with `Run "ds-factory init" first`. Together with `--new`: exits 1.
  - A default harness other than `opencode` or `claude-code`: exits 1 and says to edit the YAML.
  - An existing job's saved config is unchanged, and the output contains `Existing jobs keep the config they were created with`.
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement with `YAML.parseDocument` and `setIn` / `deleteIn`, changing a node only when its value differs. Reset a role to its standard alias when it uses `fast`, `smart` or `vision`, or an alias that no longer exists. Add Claude's `extra_args` only for `cli` when the key is absent. Take and release the run lock before the questions, then hold it again around the final read and write. Stop if the file changed in between.
- [ ] **Step 4:** Run the file. Expected: PASS.
- [ ] **Step 5:** Run the full check, then commit `feat: add init --reconfigure`.

---

### Task 7: Doctor checks

**Files:** Modify `src/commands/doctor.ts`, `src/cli.ts`. Test in `test/setup.test.ts`.

**Interfaces — produces:** `runDoctor(cwd: string, harnesses?: HarnessDetection[]): DoctorReport`. It stays synchronous; without the second argument the two new checks are left out.

- [ ] **Step 1: Write the failing tests:**
  - `cli` mode with `designer` on a model with `vision: false`: check `vision-models` is `warn` and names the role and the model.
  - `vision` undefined, or `session` mode: no warning.
  - Design tool `Figma` with `figma` disconnected or absent: check `design-tool` is `warn`. Connected: `ok`. `mcp` undefined: no check.
  - Neither warning makes `report.ok` false.
  - A missing harness command gives its install link. A placeholder model gives `ds-factory init --reconfigure`.
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement. The `doctor` command detects each configured harness first, using the configured command and `realDeps` without `fetchCatalogue`, so `doctor` makes no network request itself. Only harnesses named `opencode` and `claude-code` are detected. `init` passes on the detection it already has.
- [ ] **Step 4:** Run the file. Expected: PASS.
- [ ] **Step 5:** Run the full check, then commit `feat: warn about vision models and design tools in doctor`.

---

### Task 8: Documentation and real run

**Files:** Modify `README.md`.

- [ ] **Step 1:** Update Setup, Configure and Commands: the wizard, `--yes`, `--reconfigure`, all new flags, `cli` as the default for new projects, what unattended means, and that old configs without `mode` stay in chat mode. Use the config from `renderConfig` as the example.
- [ ] **Step 2:** Run `npm run build`, then `init` in a new temporary folder in Windows Terminal with the real OpenCode and Pencil. Expected: OpenCode, its models and `pencil connected` are found, and `doctor` reports no model, harness or design-tool problem.
- [ ] **Step 3:** In the same folder, cancel `init --reconfigure` once and change one model once. Expected: no change, then a one-model diff.
- [ ] **Step 4:** Run the full check, then commit `docs: describe guided init`.

Not covered: a run with a real Claude Code installation, and a full job with paid or free models. Report both as unverified. A new release file is a separate step.
