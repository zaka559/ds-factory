# ds-factory

Small local runtime for UI/UX design + front-end delivery. Agents do the work; the runtime enforces state, approvals, hashes, gate, and delivery.

- Human checkpoints are mandatory: approve the plan, then approve each design task (last approval = design sign-off). Jobs without design work have only the plan approval.
- Design stays in your MCP design tool; ds-factory stores previews, notes, and source link/path.
- Per-project install (no global link). File-based state, git worktrees, one active run.
- Clean project layout: `docs/` for human inputs, `.ds-factory/` for runtime state.
- Local-first; GitHub delivery is optional.

## Requirements

- Node.js 24+
- git (no GitHub account or git identity needed for local delivery)
- A harness CLI (`opencode` or `claude`) + configured MCP design tool
- Playwright Chromium (installed below)
- Only for GitHub delivery: your own git `user.name` / `user.email`, an `origin` remote and `gh auth login`

## Install in a project

Run this in your project folder. It installs the ready-built package from this public repository, so you need no clone, build step or GitHub account.

```sh
npm install --save-dev https://github.com/zaka559/ds-factory/raw/main/release/ds-factory-0.4.1.tgz
npx playwright install chromium
npx ds-factory --version
```

Then run the guided setup shown below.

- The package is not on the npm registry, so `npm install ds-factory` does not work.
- To update, run the same command with the newer file name from [`release/`](https://github.com/zaka559/ds-factory/tree/main/release).
- The address of 0.2.0 has changed. If `npm install` or `npm ci` fails in a project that uses it, run the install command above.

## Setup

```sh
npx ds-factory init          # existing project
npx ds-factory init --new    # new project (Vite + React + TypeScript preset)
```

Init looks at your computer and your project first, then asks six questions. Each one has a recommended answer:

1. **Harness**: OpenCode or Claude Code, whichever is installed.
2. **Who runs the agents**: ds-factory (default) or you, in your own chat.
3. **Models**: Free, Low cost, Premium, or pick each one. Prices and image support come from the model catalogue ([models.dev](https://models.dev)).
4. **Design tool**: Penpot (default), Pencil, Figma or another MCP design tool. Init shows which ones are connected. If Penpot is not connected and another one is, that one is recommended.
5. **Project**: setup, check and dev commands, and a few facts for `docs/rules.md`.
6. **Delivery**: local or GitHub, and the base branch.

Nothing is written until you choose "Write files". Init then runs `doctor` and lists what is left to fix. It never overwrites existing files.

**Agents run unattended by default.** They work without asking for each permission, act as your user account, and may use paid models. Choose "You run them in your chat" (`--mode session`) to see every step. In that mode the model selected in your chat does the work, and the model ids in the config are not used.

### New project with base branch `dev`

```sh
mkdir my-app && cd my-app
npm init -y
npm install --save-dev https://github.com/zaka559/ds-factory/raw/main/release/ds-factory-0.4.1.tgz
npx playwright install chromium
npx ds-factory init --new --base dev
```

This creates `main`, makes the initial commit, then creates and checks out `dev`. In a repository that already has commits, the base branch must exist locally.

Delivery is `local` by default: finished work is merged into your base branch on this machine. If git has no `user.name` / `user.email`, init sets a placeholder commit author ("ds-factory") for this project only. GitHub delivery works through pull requests and needs your own git author.

### Without questions

`init --yes` accepts the recommendations. Without a terminal (CI, or an agent that runs the command) and without `--yes`, init writes nothing: it lists the open questions with their flags and exits with code 1. A flag for every question also works. `--yes` picks free models first, then low-cost ones, and never a premium one. Each flag answers one question:

| Flag | Values |
|---|---|
| `--harness` | `opencode`, `claude-code` |
| `--mode` | `cli` (ds-factory runs the agents), `session` (your chat) |
| `--model-fast`, `--model-smart`, `--model-vision` | model ids |
| `--design-tool` | for example `penpot`, `pencil`, `figma` |
| `--delivery` | `local`, `github`, `auto` |
| `--base` | branch name or `auto` |

## Change the settings

```sh
npx ds-factory init --reconfigure
npx ds-factory init --reconfigure --yes --model-smart opencode/some-model
```

You see the changed lines before they are written (with `--yes`, they are printed after). Comments and your own keys are kept. Only comments inside a list that you change are lost. Existing jobs keep the config they were created with.

You can also edit `.ds-factory/config.yaml` yourself. Agents cannot change it.

```yaml
base_branch: "dev" # auto | dev | main | ...
default_harness: opencode
harnesses:
  opencode:
    command: opencode
    mode: cli # cli | session; configs without this line use session
    models:
      fast: "opencode/deepseek-v4.1-flash-free"
      smart: "opencode/deepseek-v4.1-flash-free"
      vision: "opencode/nemotron-3.5-super-vl-free" # must accept images
roles:
  intake: { model: fast }
  planner: { model: smart }
  designer: { model: vision }
  spec-writer: { model: smart }
  builder: { model: smart }
  reviewer-code: { model: smart }
  reviewer-design: { model: vision }
  approver: { model: smart }
delivery: local # local | github | auto (github when it is ready, else local)
```

For Claude Code, init also writes `extra_args: [ "--permission-mode", "auto" ]`. Without a permission mode, `claude -p` cannot edit files.

Add mood-board files to `docs/references/` (user-managed, read-only for agents), then check the setup at any time with `npx ds-factory doctor`.

## Chat mode

With `mode: session`, each role works in a chat that you can watch. Run `npx ds-factory run` in a terminal and leave it open:

1. ds-factory writes `docs/handoff-current.md` and opens a new chat window that starts with the instructions of the role.
2. You answer the permission questions of that chat. When its file is saved, ds-factory continues and opens the next chat. You can close the old window.
3. When your approval is needed, `run` ends. Approve, then run it again.

A new chat for each role keeps every chat small, and no chat reviews its own work. The two reviews of a design job open at the same time.

- A role has 30 minutes. After that the job stops, and `retry` opens a new chat. If you closed a window too early, stop `run` with Ctrl+C and start it again.
- Where no window can be opened (SSH, CI), ds-factory prints the line to paste into a new chat. To always get that, set `session: { open: false }` under the harness in the config.
- `session: { command: "..." }` replaces the command in the new window. Placeholders: `{prompt}` `{output}` `{role}` `{model}` `{cwd}`.
- OpenCode chats get no edit rules, because they have no option for them. The checks after each run still apply.

## Dashboard

`npx ds-factory dashboard` opens on this computer only. The header says which agent is working. **Board** shows the jobs by step, **List** puts the jobs that need you first, and **Finished** shows what was delivered.

- A job opens in a panel over the right side of the page: the plan or the screens, the files as readable pages, and what the agents and you did. Your text box and the buttons are together at the bottom. Click a screen to open it in full size.
- **Labels** come from intake: Design or Develop, New look, Same style or Redesign, UI, Security, and High risk.
- **Run**, **Approve and run**, **Send and run** and **Try again** start the agents, which may use paid models. **Approve only** and **Send only** do not.
- One job runs at a time. Closing the dashboard does not stop a run. Its output is in `.ds-factory/jobs/<job>/logs/run-*.log`.
- Actions need the private link that the command prints.
- The cost is what the harness reported and can be lower than your bill.

## Token use

ds-factory sends each role what it needs, and nothing twice:

- **Skills** are sent as a short version. The full skill is a file in the job folder that the agent opens when it needs a detail.
- **Project notes** (pages, components, styles, packages, folders) are made from git for each run, without a model. The planner adds the places that matter for the job to `plan.md`.
- **A file in the wrong format** is corrected in the same session with a short prompt (`cli` mode).
- **From round 2 on**, the builder gets only the findings, and each reviewer checks its earlier findings and the changes since its last review. After `feedback` or `redesign`, everything is reviewed again.

No check is skipped to save tokens.

## Job types

| Type | For | You approve |
|---|---|---|
| `design` | The look has to be decided: new screen, redesign, new visual component | The plan and each design task |
| `develop` | The look is decided or not affected: bug fix, data, refactoring, text change | The plan |

Intake suggests a type and gives a reason. When it is unsure, it picks `design`. Your choice always wins:

```sh
npx ds-factory brief ./brief.md --type develop          # decide at the start
npx ds-factory request-changes <job> --type design      # change it at plan-review; the plan is written again
npx ds-factory redesign <job> --type design -m "..."    # change it for a stopped job
```

`status` and the dashboard show the type. In a `develop` job, the design review only looks for unwanted visual changes, and it runs only when the gate made screenshots.

## Flow

```mermaid
flowchart TD
  A[brief/issue] --> I[intake]
  I -->|NEEDS-INFO| NI[needs-info] -->|reply| I
  I -->|REJECT| R[rejected]
  I -->|ACCEPT| P[plan] --> PR[plan-review]
  PR -->|request changes| P
  PR -->|approve plan, develop job| S
  PR -->|approve plan, design job| D[design T1..Tn] --> DR[design-review]
  DR -->|request changes| D
  DR -->|approve task / last=sign-off| S[spec] --> B[build] --> G[gate]
  G -->|fail| B
  G -->|pass| V[review]
  V -->|CHANGES| B
  V -->|PASS| AP[approve] -->|APPROVE| DL[deliver] --> DN[done]
  AP -->|ESCALATE| NH[needs-human]
  DL -->|fail| NH
```

Typical run:

```sh
npx ds-factory brief ./brief.md
npx ds-factory run                  # -> plan-review
npx ds-factory approve <job>        # approve plan
npx ds-factory run                  # -> design-review (T1)
npx ds-factory approve <job>        # approve each task; last = sign-off
npx ds-factory run                  # spec/build/gate/review/deliver
npx ds-factory status <job>
```

## Commands

| Command | Purpose |
|---|---|
| `npx ds-factory init [--new] [--yes]` | Guided setup |
| `npx ds-factory init --reconfigure` | Change the settings |
| `npx ds-factory doctor` | Check env/config/harness/skills |
| `npx ds-factory brief <file> [--title "..."] [--type design\|develop]` | Create local job |
| `npx ds-factory run [job]` | Advance runnable jobs |
| `npx ds-factory status [job] [--json]` | Show status |
| `npx ds-factory approve <job> [--note "..."]` | Approve plan/design task |
| `npx ds-factory request-changes <job> -m "..." [--type design\|develop]` | Send plan/design back, or change the job type |
| `npx ds-factory feedback <job> -m "..."` | needs-human -> rebuild (fresh round) |
| `npx ds-factory retry <job>` | Resume saved needs-human stage |
| `npx ds-factory redesign <job> -m "..." [--type design\|develop]` | Archive design/plan/spec and replan |
| `npx ds-factory reject <job> -m "..."` | Terminal cleanup |
| `npx ds-factory reply <job> -m "..."` | Answer local needs-info |
| `npx ds-factory dashboard [--port 4317]` | Local UI: see all jobs, review, approve and run |

## Notes

- Run `doctor` first; fix every ERROR.
- Approvals are CLI/dashboard only (never GitHub comments).
- `docs/references/`, `docs/rules.md`, `AGENTS.md`, `CLAUDE.md` and `.ds-factory/config.yaml` are read-only for agents; changes during a run => `needs-human`. Do not edit them yourself while a run is active.
- Each role does only its own job. Only the designer designs and only the builder writes code; the planner does neither. In `cli` mode ds-factory gives every role except intake and the builder rules that refuse other edits, and refuses design tools to everyone but the designer and the builder (who may read them). Every run is checked afterwards:
  - Code in the job worktree is saved as `.ds-factory/jobs/<job>/logs/stray-*.patch` and taken back. The role gets one more attempt, then the job stops.
  - A plan with more than 15 lines of code is refused.
  - A change in your main project folder stops the job. ds-factory cannot tell your edits from those of an agent, so do not save files there while a run is active. It never changes or deletes them. If they are yours, run `retry`. Commits are fine.
- To use your own agent or settings for all roles, put `--agent` (OpenCode) or `--settings` (Claude Code) in `extra_args`. ds-factory then leaves out its edit rules, but still checks.
- Setup, checks and the dev server run inside `project.root`. The gate fails if a check rewrites tracked files (for example `lint --fix`): commit the result instead.
- Only the commit that passed gate and review is delivered. If the job branch moves later it is gated and reviewed again; if the base branch moved, it is merged into the job branch and re-gated first.
- Agents and project commands run with `DS_FACTORY_AGENT=1`; the CLI refuses human decisions there. This is a guard rail, not a sandbox: agents run as your user.
- `approval-invalid` => `redesign`. `max-rounds` / approver escalate => `feedback` or `redesign` (`feedback` needs a signed-off design, or an approved plan in a `develop` job). Delivery/resume issue => fix cause, then `retry`.
- Local delivery needs a clean checkout on `base_branch`. GitHub delivery needs your own git author, `origin` and `gh auth login`; jobs are refused until all three are ready.

## Dev

```sh
npm install
npm run build
npm test
```

To publish a new version, raise `version` in `package.json`, change the file name in the install commands above, then build the package and commit it. Never replace an existing file in `release/`: projects lock its checksum.

```sh
npm pack --pack-destination release
```

Bundled skills keep their authors' `LICENSE` files in `skills/<name>/`; sources and pinned commits are in `skills.lock.json`.

