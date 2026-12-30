# ds-factory

Small local runtime for UI/UX design + front-end delivery. Agents do the work; the runtime enforces state, approvals, hashes, gate, and delivery.

- Human checkpoints are mandatory: approve the plan, then approve each design task (last approval = design sign-off).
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
npm install --save-dev https://github.com/zaka559/skills/raw/main/ds-factory/release/ds-factory-0.2.0.tgz
npx playwright install chromium
npx ds-factory --version
```

Then set up the project as shown below and run `npx ds-factory doctor`.

- The package is not on the npm registry, so `npm install ds-factory` does not work.
- `npm install github:zaka559/skills` does not work either: npm cannot install from a subfolder of a repository.
- To update, run the same command with the newer file name from [`release/`](https://github.com/zaka559/skills/tree/main/ds-factory/release).

## Setup

### New project (local, base branch `dev`)

```sh
mkdir my-app && cd my-app
npm init -y
npm install --save-dev https://github.com/zaka559/skills/raw/main/ds-factory/release/ds-factory-0.2.0.tgz
npx playwright install chromium
npx ds-factory init --new --base dev
```

Delivery is `local` by default: finished work is merged into your base branch on this machine. If git has no `user.name` / `user.email`, init sets a placeholder commit author ("ds-factory") for this project only. Add `--delivery github` to deliver through pull requests; init then requires your own git author.

`init --new` creates `main`, makes the initial commit, then creates/checks out `dev`. It writes `.ds-factory/config.yaml`, `docs/references/` + `docs/briefs/` + `docs/designs/` scaffolding, and ignores `/.ds-factory/jobs/`, `/.ds-factory/worktrees/`, `/node_modules/`.

### Existing project

```sh
npm install --save-dev https://github.com/zaka559/skills/raw/main/ds-factory/release/ds-factory-0.2.0.tgz
npx playwright install chromium
npx ds-factory init --base dev   # base branch must already exist locally
```

Init detects package manager/scripts and never overwrites existing ds-factory files.

## Configure

Edit `.ds-factory/config.yaml` (protected; agents cannot change it). Set real model IDs and base branch. Default mode is `session`: you produce role artifacts in your active OpenCode chat. Set `mode: cli` if you want ds-factory to spawn the harness CLI.

```yaml
base_branch: dev                  # auto | dev | main | ...
default_harness: opencode
harnesses:
  opencode:
    command: opencode
    mode: session
    models:
      fast: "opencode/deepseek-v4.1-flash-free"
      smart: "opencode/deepseek-v4.1-flash-free"
      vision: "opencode/nemotron-3.5-super-vl-free"   # designer/reviewer-design need vision
roles:
  intake: { model: fast }
  planner: { model: smart }
  designer: { model: vision }
  spec-writer: { model: smart }
  builder: { model: smart }
  reviewer-code: { model: smart }
  reviewer-design: { model: vision }
  approver: { model: smart }
delivery: local                   # local (default) | github | auto (github when it is ready, else local)
```

Add mood-board files to `docs/references/` (user-managed, read-only for agents), then:

```sh
npx ds-factory doctor
```

## Flow

```mermaid
flowchart TD
  A[brief/issue] --> I[intake]
  I -->|NEEDS-INFO| NI[needs-info] -->|reply| I
  I -->|REJECT| R[rejected]
  I -->|ACCEPT| P[plan] --> PR[plan-review]
  PR -->|request changes| P
  PR -->|approve plan| D[design T1..Tn] --> DR[design-review]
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
| `npx ds-factory init [--new] [--delivery local\|github\|auto] [--base <branch>]` | Setup project/config |
| `npx ds-factory doctor` | Check env/config/harness/skills |
| `npx ds-factory brief <file> [--title "..."]` | Create local job |
| `npx ds-factory run [job]` | Advance runnable jobs |
| `npx ds-factory status [job] [--json]` | Show status |
| `npx ds-factory approve <job> [--note "..."]` | Approve plan/design task |
| `npx ds-factory request-changes <job> -m "..."` | Send plan/design back |
| `npx ds-factory feedback <job> -m "..."` | needs-human -> rebuild (fresh round) |
| `npx ds-factory retry <job>` | Resume saved needs-human stage |
| `npx ds-factory redesign <job> -m "..."` | Archive design/plan/spec and replan |
| `npx ds-factory reject <job> -m "..."` | Terminal cleanup |
| `npx ds-factory reply <job> -m "..."` | Answer local needs-info |
| `npx ds-factory dashboard [--port 4317]` | Local UI (tokenized, no agent runs) |

## Notes

- Run `doctor` first; fix every ERROR.
- Approvals are CLI/dashboard only (never GitHub comments).
- `docs/references/`, `docs/rules.md`, `AGENTS.md`, `CLAUDE.md` and `.ds-factory/config.yaml` are read-only for agents; changes during a run => `needs-human`. Do not edit them yourself while a run is active.
- Setup, checks and the dev server run inside `project.root`. The gate fails if a check rewrites tracked files (for example `lint --fix`): commit the result instead.
- Only the commit that passed gate and review is delivered. If the job branch moves later it is gated and reviewed again; if the base branch moved, it is merged into the job branch and re-gated first.
- Agents and project commands run with `DS_FACTORY_AGENT=1`; the CLI refuses human decisions there. This is a guard rail, not a sandbox: agents run as your user.
- `approval-invalid` => `redesign`. `max-rounds` / approver escalate => `feedback` or `redesign` (`feedback` needs a signed-off design). Delivery/resume issue => fix cause, then `retry`.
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

