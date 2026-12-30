# ds-factory

Small local runtime for UI/UX design + front-end delivery. Agents do the work; the runtime enforces state, approvals, hashes, gate, and delivery.

- Human checkpoints are mandatory: approve the plan, then approve each design task (last approval = design sign-off).
- Design stays in your MCP design tool; ds-factory stores previews, notes, and source link/path.
- Per-project install (no global link). File-based state, git worktrees, one active run.
- Clean project layout: `docs/` for human inputs, `.ds-factory/` for runtime state.
- Local-first; GitHub delivery is optional.

## Requirements

- Node.js 24+
- git with `user.name` / `user.email`
- A harness CLI (`opencode` or `claude`) + configured MCP design tool
- Playwright Chromium (installed in step 1 below)
- `gh` auth only for GitHub delivery

## Install in a project

ds-factory is not published on npm. Get it from GitHub once, then install it in each project from that folder.

1. Clone and build (needs access to the repository):

   ```sh
   git clone https://github.com/zaka559/skills.git
   cd skills/ds-factory
   npm ci
   npx playwright install chromium
   ```

   `npm ci` also builds the CLI. Install Chromium from this folder so its version matches.

2. In your project folder, install it by path:

   ```sh
   npm install --no-save /path/to/skills/ds-factory
   npx ds-factory --version
   ```

   On Windows the path looks like `E:\Projects\skills\ds-factory`. `--no-save` keeps this machine's path out of your `package.json`. A later `npm install` in the project can remove the link; run the command again if `npx ds-factory` stops working.

3. Set up the project as shown below, then run `npx ds-factory doctor`.

To update: run `git pull` and `npm ci` in `skills/ds-factory`. Projects link to that folder, so they use the new version right away.

## Setup

### New project (local, base branch `dev`)

```sh
mkdir my-app && cd my-app
npm init -y
npm install --no-save /path/to/skills/ds-factory
npx ds-factory init --new --delivery local --base dev
```

`init --new` creates `main`, makes the initial commit, then creates/checks out `dev`. It writes `.ds-factory/config.yaml`, `docs/references/` + `docs/briefs/` + `docs/designs/` scaffolding, and ignores `/.ds-factory/jobs/`, `/.ds-factory/worktrees/`, `/node_modules/`.

### Existing project

```sh
npm install --no-save /path/to/skills/ds-factory
npx ds-factory init --delivery local --base dev   # base branch must already exist locally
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
delivery: local                   # local | github | auto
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
| `npx ds-factory init [--new] [--delivery auto\|github\|local] [--base <branch>]` | Setup project/config |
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
- `docs/references/` is read-only for agents; changes during a run => `needs-human`.
- `approval-invalid` => `redesign`. `max-rounds` / approver escalate => `feedback` or `redesign`. Delivery/resume issue => fix cause, then `retry`.
- Local delivery needs a clean checkout on `base_branch`. GitHub delivery needs `origin` + `gh auth login`.

## Dev

```sh
npm install
npm run build
npm test
```

Bundled skills keep their authors' `LICENSE` files in `skills/<name>/`; sources and pinned commits are in `skills.lock.json`.

