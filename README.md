# ds-factory

Small local runtime for UI/UX design + front-end delivery. Agents do the work; the runtime enforces state, approvals, hashes, gate, and delivery.

- Human checkpoints are mandatory: approve the plan, pick one of three directions when the look is new, then approve each design task (last approval = design sign-off). Jobs without design work have only the plan approval.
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
npm install --save-dev https://github.com/zaka559/ds-factory/raw/main/release/ds-factory-0.6.0.tgz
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
2. **Who runs the agents**: you, in your own chat (default), or ds-factory.
3. **Models**: only asked when ds-factory runs the agents. Free, Low cost, Premium, or pick each one. Prices and image support come from the model catalogue ([models.dev](https://models.dev)).
4. **Design tool**: Penpot (default), Pencil, Figma or another MCP design tool. Init shows which ones are connected. If Penpot is not connected and another one is, that one is recommended.
5. **Project**: setup, check and dev commands, and a few facts for `docs/rules.md`.
6. **Delivery**: local or GitHub, and the base branch.

Nothing is written until you choose "Write files". Init then runs `doctor` and lists what is left to fix. It never overwrites existing files.

**One chat of yours leads the job by default** (`--mode session`). It starts a helper with an empty memory for each role, and the model selected in that chat does the work. The model ids in the config are not used. With "ds-factory runs them" (`--mode cli`), agents run unattended: they work without asking for each permission, act as your user account, and may use paid models.

### New project with base branch `dev`

```sh
mkdir my-app && cd my-app
npm init -y
npm install --save-dev https://github.com/zaka559/ds-factory/raw/main/release/ds-factory-0.6.0.tgz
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
| `--mode` | `session` (default: your chat), `cli` (ds-factory runs the agents) |
| `--model-fast`, `--model-smart`, `--model-vision` | model ids, used only with `--mode cli` |
| `--design-tool` | for example `penpot`, `pencil`, `figma` |
| `--delivery` | `local`, `github`, `auto` |
| `--base` | branch name or `auto` |

## Change the settings

```sh
npx ds-factory init --reconfigure
npx ds-factory init --reconfigure --yes --mode cli --model-smart opencode/some-model
```

You see the changed lines before they are written (with `--yes`, they are printed after). Comments and your own keys are kept. Only comments inside a list that you change are lost. Existing jobs keep the config they were created with.

You can also edit `.ds-factory/config.yaml` yourself. Agents cannot change it.

```yaml
base_branch: "dev" # auto | dev | main | ...
default_harness: opencode
harnesses:
  opencode:
    command: opencode
    mode: session # session | cli; configs without this line use session
    models: # only used with mode: cli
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

For Claude Code with `mode: cli`, init also writes `extra_args: [ "--permission-mode", "auto" ]`. Without a permission mode, `claude -p` cannot edit files.

Add mood-board files to `docs/references/` (user-managed, read-only for agents), then check the setup at any time with `npx ds-factory doctor`.

## Chat mode

With `mode: session` (the default), one chat leads the whole job. Open a chat of OpenCode or Claude Code in your project, also in a desktop app, and paste one line:

```text
Run "npx ds-factory next" and do what it prints.
```

1. The chat asks ds-factory which role is next and starts a helper (a subagent) with an empty memory for it. The helper does the work, saves the file and reports in a few lines. Then the chat goes on with the next role by itself.
2. It stops when you are needed: to approve the plan, pick a direction, approve a design or answer a question. Answer in the chat or in the dashboard. After the dashboard, write "go on" in the chat.
3. When the chat is full, it gives you the same line for a new chat. Nothing is lost: `docs/handoff-current.md` says where the job stands.

You can also start with `npx ds-factory run` in a terminal or with **Run** in the dashboard. Then ds-factory opens the chat window for you, or shows the line to paste.

**The model selected in the chat does the work.** Helpers use the model of the chat. The models in the config count only for `mode: cli`, and in chat mode you can leave them out. This is the same for OpenCode and Claude Code. To give a role another model, change the model of the chat before that role starts, for example when you approve the plan.

The designer and the design reviewer need a model that can see images.

The mode decides this, not where you type the command. With `mode: cli`, a run that you start from inside a chat still uses the models of the config. `run` prints the model of each role. To switch, use `npx ds-factory init --reconfigure --yes --mode session`. Existing jobs keep the mode they were created with.

Helpers keep the chat small, and no helper reviews its own work. The two reviews of a design job run at the same time.

- **A chat is full at 100,000 tokens.** ds-factory reads the size from the files of Claude Code or from the OpenCode server, before each role. A chat starts with the instructions and tools of its harness, sometimes 80,000 tokens. So it must also have grown by 30% of the limit, because otherwise a new chat would not be smaller. Change it with `session: { limit: 150000 }` under the harness in the config.
- **A long design**: after about 30 steps a helper writes down where it stands, and a new helper goes on from there. The token limit for design tasks works only with OpenCode in `cli` mode.
- A helper has 60 minutes, and a role waits two hours for a chat. After that the job stops, and `retry` goes on.
- To never get a chat window, set `session: { open: false }`. Without a screen (SSH, CI) this is automatic.
- `session: { command: "..." }` gives each role a window of its own with this command, instead of a helper. Placeholders: `{prompt}` `{output}` `{role}` `{model}` `{cwd}`.
- A role with another `harness` in the config cannot be a helper of this chat. You get a line to paste into that harness.
- Helpers get no edit rules, because a chat cannot give them any. The checks after each run still apply: changes outside the job of a role are taken back.

## Dashboard

`npx ds-factory dashboard` opens on this computer only. The header says which agent is working. **Board** shows the jobs by step, **List** puts the jobs that need you first, and **Finished** shows what was delivered.

- A job opens in a panel over the right side of the page: the plan or the screens, the files as readable pages, and what the agents and you did. Your text box and the buttons are together at the bottom. Click a screen to open it in full size.
- **Labels** come from intake: Design or Develop, New look, Same style or Redesign, UI, Security, and High risk.
- **Run**, **Approve and run**, **Send and run** and **Try again** start the agents, which may use paid models. **Approve only** and **Send only** do not.
- One job runs at a time. Closing the dashboard does not stop a run. Its output is in `.ds-factory/jobs/<job>/logs/run-*.log`.
- Actions need the private link that the command prints.
- The cost is what the harness reported and can be lower than your bill.

## Design quality

These things keep a design from looking generated:

- **Real pictures.** The plan lists the illustrations and photos that the design needs. Add yours in the dashboard or with `npx ds-factory artwork <job> <name> <file>` (PNG, JPG or WebP, best under 2 MB). **Copy prompt** gives you a description for an image generator. When a picture is missing, the designer generates it if its model has a working image tool. Otherwise it leaves a marked placeholder. For Penpot, ds-factory serves the pictures on this computer while the designer works, so they cost almost no tokens.
- **Real icons.** All icons come from one free set, and no agent draws them. ds-factory finds the set that your project uses. Without one, the plan picks Lucide, Phosphor, Tabler, Heroicons or Material Symbols. The designer places them as editable shapes, and the builder uses the same ones. ds-factory loads them from `api.iconify.design` and sends only the names of the icons.
- **At most one moving effect**, such as a slow light behind the headline. The plan describes it only when the request asks for it or the idea needs it. A design tool cannot show it, so the design has a still version and the builder makes the effect in code. People who turned motion off, and slow devices, see the still version.
- **Three directions.** For a new look or a redesign, the designer first makes three rough versions of the first screen. You pick one, and only that one is finished: `npx ds-factory approve <job> --pick A`, or ask for others with `request-changes`.
- **A critic.** Before you see a design, the model of `reviewer-design` compares it with the plan, the direction and your references. It can send the design back twice. The dashboard says what it found. It needs a model that can see pictures.
- **Notes about your references.** For each picture in `docs/references/` the plan says what to take from it. Correct these notes at plan-review if you meant something else.

Directions and critic use extra tokens. To change them for new jobs, set this in `.ds-factory/config.yaml`:

```yaml
design:
  directions: false   # design at once
  critic_rounds: 0    # 0 = no critic, default 2
```

The corrections count toward the token limit of the design task. The critic itself does not.

## Token use

ds-factory sends each role what it needs, and nothing twice:

- **Skills** are sent as a short version. The full skill is a file in the job folder that the agent opens when it needs a detail.
- **Project notes** (pages, components, styles, packages, folders) are made from git for each run, without a model. The planner adds the places that matter for the job to `plan.md`.
- **A file in the wrong format** is corrected in the same session with a short prompt (`cli` mode).
- **From round 2 on**, the builder gets only the findings, and each reviewer checks its earlier findings and the changes since its last review. After `feedback` or `redesign`, everything is reviewed again.

- **The designer** gets only its own task from the plan, a short Penpot guide instead of Penpot's long manual, and never draws illustrations or photos from shapes, which used a third of the tokens in one real run.

No check is skipped to save tokens.

### Design tasks

Every step of an agent sends the whole conversation again, so one long design conversation is by far the most expensive part of a job. With OpenCode in `cli` mode:

- **After 20 steps** the designer writes a summary, and a new conversation goes on from it. The design itself stays in the design tool.
- **Exported Penpot pictures** are saved by ds-factory. The designer only names them in `notes.md`. This also works in `session` mode, with OpenCode and with Claude Code.
- **A limit for each design task**, 3 million tokens by default. It is checked after every conversation, so a task can go a little over it. Then the job stops, and `retry` goes on with the same limit again. Change it with `max_tokens` under `design:` in `.ds-factory/config.yaml`. A job keeps the value it started with.
- **After a stop** (time, usage limit of your provider, or a closed terminal) `retry` or `run` goes on from the saved progress in `.ds-factory/jobs/<job>/logs/progress-<task>.md`.

Tokens are counted with the part that the provider reads from its cache, which most providers charge at a lower price.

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
  PR -->|approve plan, new look| W[three directions] --> WR[direction-review]
  WR -->|request changes| W
  WR -->|pick one| D
  PR -->|approve plan, same style| D[design T1..Tn] --> C[critic]
  C -->|CHANGES, at most twice| D
  C --> DR[design-review]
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
npx ds-factory run                  # new look: -> direction-review
npx ds-factory approve <job> --pick B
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
| `npx ds-factory next [job]` | For the chat that leads a job: says what to do now |
| `npx ds-factory status [job] [--json]` | Show status |
| `npx ds-factory approve <job> [--pick A\|B\|C] [--note "..."]` | Approve plan/design task, or pick a direction |
| `npx ds-factory artwork <job> [<name> <file>]` | List the pictures that the plan needs, or add one |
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
- To use your own agent or settings for all roles, put `--agent` (OpenCode) or `--settings` (Claude Code) in `extra_args`. ds-factory then leaves out its edit rules and the step limit of the designer, but still checks.
- Setup, checks and the dev server run inside `project.root`. The gate fails if a check rewrites tracked files (for example `lint --fix`): commit the result instead.
- Only the commit that passed gate and review is delivered. If the job branch moves later it is gated and reviewed again; if the base branch moved, it is merged into the job branch and re-gated first.
- Agents and project commands run with `DS_FACTORY_AGENT=1`; the CLI refuses human decisions there. This is a guard rail, not a sandbox: agents run as your user.
- `approval-invalid` => `redesign`. `max-rounds` / approver escalate => `feedback` or `redesign` (`feedback` needs a signed-off design, or an approved plan in a `develop` job). Delivery/resume issue => fix cause, then `retry`. `token-limit` => `retry` to go on. `usage-limit` => wait or change your plan, then `retry`.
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

