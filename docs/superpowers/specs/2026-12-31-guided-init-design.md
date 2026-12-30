# Guided `ds-factory init`

Status: approved 2026-12-31
Date: 2026-12-31

## Intent

A person who has just installed ds-factory should be able to run `npx ds-factory init`, understand each choice, and finish with a setup that works. Today init writes placeholder values and tells the person to edit YAML.

Problems found in the current code:

- `renderConfig` writes the model ids `provider/fast-model` and `provider/smart-model`, which `doctor` reports as errors.
- It always writes a `claude-code` harness, so `doctor` also fails on machines without the `claude` command.
- `design.tool` is always `pen.dev`. Nothing checks that a design tool is connected.
- The default mode is `session`, where the person's open chat does the work. The configured model is not applied there, so choosing models has no effect.
- `docs/rules.md` is created with `<fill>` blanks. The rules are added to agent prompts with the blanks still in them.

## Goals

1. Detect what is installed before asking anything.
2. Explain every question in one line and recommend an answer.
3. Write only values that were detected, chosen or typed.
4. Finish with `doctor` and show exact fixes for anything left.
5. Let the person change answers later without editing YAML.

## Non-goals

- Supporting harnesses other than OpenCode and Claude Code. Each needs its own adapter.
- Installing harnesses or design tools, or signing in to them. Init prints the instructions.
- Making test calls to models. They can cost money.
- Ranking models by quality. The catalogue has price, date and capabilities, but no quality score.
- A browser-based setup screen.

Failure would be: init asks things it could detect, hides the fact that agents run unattended, or changes existing projects without being asked.

## Approaches

| Approach | Trade-off |
|---|---|
| **A. Terminal wizard with `@clack/prompts` (chosen)** | Searchable lists and a clear layout. Adds one small dependency. |
| B. Terminal wizard with Node's `readline` | No dependency, but we would write and maintain arrow-key and search handling on Windows and Unix. |
| C. Setup page in the local dashboard | Richest display, but the dashboard needs a config first and init would stop working over SSH. |

`@inquirer/prompts` was also considered. Its current version (10.0.3) needs Node 24.15 or newer on the 24 line, while ds-factory supports every Node 24 release.

The user decided that ds-factory runs the agents by default and that chat mode stays selectable. The choice of approach A is the author's call.

## What the person sees

```text
Found: OpenCode 2.2.6, 173 models, pencil connected
       Claude Code not found

1/6 Harness      > OpenCode (installed)
2/6 Who runs it  > ds-factory runs the agents (recommended)
                   You run them in your chat
3/6 Models       > Free / Low cost / Premium / Pick each
4/6 Design tool  > Pencil (connected) / Figma / Penpot / Other
5/6 Project      > type, platforms, styling
6/6 Delivery     > local / GitHub, base branch

Review > Write files / Change an answer / Cancel
```

### 1. Harness

- List OpenCode and Claude Code, with installed ones first. Only selected harnesses go into the config.
- When both are installed, ask which is the default. Mixing harnesses per role stays a manual config edit.
- When neither is installed, show install links and offer to continue with a harness that will be installed later.

### 2. Who runs the agents

- **ds-factory runs them** (`mode: cli`, default). Models are applied per role. The explanation must say that agents run without asking for each permission, act as the person's user account, and may use paid models.
- **You run them in chat** (`mode: session`). The explanation must say that the model selected in the chat does the work. Step 3 then becomes advice, and the screen says so.
- For Claude Code in `cli` mode, `claude -p` denies actions that need approval unless a permission mode is set. Init writes `extra_args: ["--permission-mode", "auto"]` and shows this on the review screen. OpenCode already receives `--auto` from its adapter.
- Init always writes `mode` explicitly. The parser's fallback for configs without `mode` stays `session`, so existing projects do not change.

### 3. Models

OpenCode:

1. Get model ids from `opencode models`.
2. Get vision support, price and release date from OpenCode's local `models.json`. Find its folder with `opencode debug paths`.
3. If ids are missing there, read the public catalogue at `https://models.dev/api.json`, with a 10-second limit. The request contains no project or user data. If it fails, continue and mark details as unknown.
4. Ask for the provider when there is more than one, then offer the presets.

Presets use only models that support tools, produce text, have at least 128,000 tokens of context and are not deprecated. Within a preset, the newest model wins; ties are broken by id.

| Preset | Output price per million tokens |
|---|---|
| Free | 0 |
| Low cost | above 0, up to $5 |
| Premium | above $5 |

- Hide presets that have no matching model. Always show the exact model ids and prices before the person accepts.
- Prices are catalogue prices. The screen notes that a subscription may bill differently.
- "Pick each" gives a searchable list for the three aliases: `fast`, `smart` and `vision`.
- `intake` uses `fast`. `designer` and `reviewer-design` use `vision`. All other roles use `smart`.
- The `vision` list leaves out text-only models. Models with unknown support are shown with a warning.
- If a preset has no vision model, ask for one separately.
- Typed ids are accepted when they contain only letters, digits and `._:/@#-`.

Claude Code: offer its model aliases, `haiku` for `fast` and `opus` for `smart` and `vision`, and allow typed ids.

### 4. Design tool

- Read connected MCP servers with `opencode mcp list` or `claude mcp list`.
- Recognise Pencil, Figma and Penpot by server name. Also list other connected servers by name, and "Other" for typed text.
- A tool that is not connected can be selected. Init then warns that design tasks will stop until it is connected.
- Write tool-specific `design.notes`: a `.pen` file path for Pencil, a file link for Figma and Penpot, and the current generic text for others.

### 5. Project

- Show the detected setup, checks and dev commands, and let the person correct them.
- Ask for project type, platforms, and styling or UI library. Suggest answers from `package.json` dependencies.
- Write the answers to a new `docs/rules.md`. Leave out lines without an answer, so no `<fill>` text reaches agents. If `docs/rules.md` already exists, it is never changed and these three questions are skipped.
- Keep the note about adding logos and references. Remove the two yes/no questions about them, because their answers only change that note.

### 6. Delivery

- Ask for local or GitHub delivery, and the base branch. Recommend local.
- For GitHub, run the existing readiness checks at once and show what is missing. The existing rule stays: GitHub delivery without a git author is refused before anything is written.

### Review and finish

- Nothing is written, and no git command changes the repository, before "Write files". Cancel or Ctrl+C leaves the folder as it was.
- After writing, run `doctor` and print each problem with its fix. A missing Playwright browser prints the install command; init does not download it.
- End with the next command: `npx ds-factory brief <file>`.

## Commands

| Command | Behaviour |
|---|---|
| `init` in a terminal | The wizard. Flags that are passed skip their question. |
| `init --yes`, or no terminal | No questions. Uses flags, then detected values, then recommendations. |
| `init --reconfigure` | Runs the wizard with current values selected, shows a diff, then writes. |

New flags: `--yes`, `--reconfigure`, `--harness`, `--mode`, `--model-fast`, `--model-smart`, `--model-vision`, `--design-tool`. Existing flags keep their meaning.

- Without questions, init picks the first available preset in the order Free, Low cost. It never picks Premium by itself. If it cannot find a model, it keeps the placeholder and says which flag to pass.
- Without questions, the mode is also `cli`. The output says that agents will run unattended, names the chosen models, and gives `--mode session` as the alternative.
- When a config exists, plain `init` leaves it untouched, as today, and mentions `--reconfigure`.
- `--reconfigure` edits the YAML document in place, so comments and unknown keys survive. It checks the run lock at the start and holds it only while writing, not while waiting for answers. It refuses if a run is active. Existing jobs keep the config they were created with; the output says so.
- Init is refused when `DS_FACTORY_AGENT` is set, because it can write the protected config.

## Structure

| Unit | Responsibility |
|---|---|
| `src/setup/detect.ts` | Find harnesses, models, MCP servers and project details. Every command has a time limit, and a failure becomes "unknown". |
| `src/setup/models.ts` | Pure functions: join ids with the catalogue, filter, build presets. |
| `src/setup/wizard.ts` | The questions. Takes detected values and returns answers. The only file that imports the prompt library. |
| `src/commands/init.ts` | Turns answers into files. `initProject` stays synchronous and never prompts. |
| `src/cli.ts` | Reads flags, then calls detect, wizard, `initProject` and `doctor`. |

Detection commands run at the same time, so startup is limited by the slowest one. Each has a 15-second limit.

`doctor` gains two checks for `cli` mode: `designer` and `reviewer-design` must not use a model known to lack vision (warning), and the configured design tool should be connected (warning).

## Tests

- Model filtering, presets and price limits, using a small saved catalogue.
- Parsing of model and MCP lists, including failure, timeout and empty output.
- `initProject` with answers: valid config, only selected harnesses, explicit mode, no `<fill>` text.
- `--yes` without a terminal, with and without a harness.
- Cancel leaves the folder unchanged.
- `--reconfigure` keeps comments, refuses during a run and leaves existing jobs alone.
- Existing init tests still pass, apart from assertions about placeholder defaults.
- One manual run of the wizard in Windows Terminal, with OpenCode and Pencil.

## Left to the builder

- Exact wording and colours, within the explanations required above.
- Confirming Claude Code's permission mode and MCP list output on a machine that has it. It is not installed on the author's machine, so this design relies on its documentation.

## Before building

The working tree has uncommitted changes in about 30 tracked files, including `init.ts`, `cli.ts` and `doctor.ts`. Commit them first so this work can be reviewed on its own.
