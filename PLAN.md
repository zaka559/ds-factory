# Tiny Front-end Factory — Design & Audit Plan

Status: frozen design, audited. Implementation not started.

## Intent

One local, installable runtime that turns UI/UX requests into reviewed front-end changes. Works for new projects and existing apps. Every accepted job passes a human-approved design plan and human-approved design tasks before code is written.

Harnesses and models are configuration, not architecture. MCP-first design tools. One active job at a time. Tiny, typed, cross-platform.

## Goals

- Sources: GitHub issues labeled `factory`, or local brief files. Same pipeline and state.
- Mandatory human checkpoints: approve design plan, approve each design task. Last task approval = design sign-off.
- New projects: `factory init --new` with Vite + React + TypeScript preset; design defines system and pages, builder scaffolds after approval.
- Existing projects: `factory init` detects stack, frontend root, package manager, commands, dev server, tokens, components, routes. Planner audits affected system and screens.
- MCP-first design: editable design stays in pen.dev / Figma / OpenDesign via harness MCP. Factory stores exported raster previews, notes, source link/path.
- Predefined mood-board directory `factory/references/`, user-managed, read-only for agents, hashed before/after every agent run.
- Harness adapters v1: OpenCode + Claude Code.
- Deterministic gate: hashes, protected paths, clean tree/commits, repo checks, Playwright smoke at desktop and mobile.
- Pinned existing skills made mandatory per role (no custom skills).
- Single README documentation a new person can follow.
- Resumable file-based state. Windows primary, macOS/Linux supported.

## Non-goals (v1)

Direct provider APIs, Figma/image-generation APIs, GitLab/Linear/Jira, remote multi-user clients, deployment, native mobile, full interactive E2E generation, pixel-diff against mockups, axe baseline, authenticated browser flows, cost tracking via transcript scraping, concurrency, daemon/watch mode.

## Stack and footprint

- Node 24, TypeScript, npm, one package. CLI binary `factory`. Tiny built-in dashboard server.
- Target repo gets only:
  - `factory/config.yaml`
  - `factory/references/README.md`
  - `.gitignore` additions: `/factory/jobs/`, `/.worktrees/`
- Engine, role prompts, pinned skills, dashboard live in npm package. State stays gitignored.
- No `.claude/`, no Python, no bash requirement, no transcript scraping.

## Pipeline and states

```
issue / brief
     |
     v
  intake ---NEEDS-INFO---> needs-info (waiting on author)
     |                         | trusted reply / `factory reply`
     | REJECT                  v
     |                    back to intake
     v
  rejected (terminal, cleaned up)
     | ACCEPT (risk, surfaces, scope, design_kind)
     v
   plan <---- request changes ---- plan-review
     |                                | approve -> plan hash frozen
     +------> plan-review ------------+
     v
  design T1..Tn <-- request changes -- design-review
     |                                  | approve task -> task hash saved
     +--------> design-review ----------+
                                        | all tasks approved = design sign-off
                                        v
                                      spec
                                        v
                                      build <--------------+
                                        v                  |
                                      gate --- fail -------+
                                        | pass             |
                                        v                  |
                                      review --- CHANGES --+
                                        | all PASS
                                        v
                                     approve
                                    /       \
                              APPROVE       ESCALATE
                                 |              |
                                 v              v
                             delivering    needs-human
                              /      \          ^
                           fail      ok         |
                             +-------> done     |
```

States: `intake`, `needs-info`, `plan`, `plan-review`, `design`, `design-review`, `spec`, `build`, `gate`, `review`, `approve`, `delivering`, `needs-human`, `rejected`, `done`.

- Only runtime writes `job.json`; atomic writes, cross-platform per-job lock, illegal transitions refused.
- One active job at a time. Waiting jobs (needs-info, plan-review, design-review, needs-human) do not block runnable jobs.
- `factory run` advances runnable jobs until each waits or finishes; rerun to resume.
- `review` runs code and design reviewers in parallel within the job.

### New-project flow (SaaS example)

1. `factory init --new` creates config, references dir, git init + initial commit if needed.
2. User drops mood-board files in `factory/references/`, creates brief.
3. `factory brief brief.md` creates job.
4. `factory run`: intake ACCEPT -> planner writes `plan.md` (e.g. T1 foundations, T2 landing page, T3 app flows, T4 dashboard + settings) -> stops at `plan-review`.
5. User approves plan or requests changes -> approve freezes plan hash.
6. `factory run`: designer works through configured MCP tool per task, exports previews, writes notes -> stops at `design-review`.
7. User approves task or requests changes. Approve last task = design sign-off.
8. `factory run`: spec -> build -> gate -> review -> approve -> deliver -> done.

### Existing-project flow (issue or new feature)

- `factory init` detects stack/commands/design artifacts; user commits config.
- GitHub issue labeled `factory` or `factory brief`.
- Intake ACCEPT / NEEDS-INFO / REJECT.
- Planner audits affected screens, tokens, components; writes smaller task list. `design_kind` = `extend` or `redesign` (or `new` for new project).
- Same plan approval, per-task design approval, spec, build, gate, review, delivery.
- Non-visual change: minimal design task notes still approved by human.

## Roles and skills

Eight roles, eight pinned skills (7 core + 1 conditional React). Skills vendored into package `skills/<name>/` with referenced files, pinned by `skills.lock.json` (source repo, exact commit, license, content hash). Harness adapter injects required skill text into role prompt. Role prompt rules win over skill text. `factory doctor` verifies pinned files/hashes. No `npx skills add` at runtime.

| Role              | Writes                                       | Skills                                                                                                                     | Notes                                                                                                                  |
| ----------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `intake`          | `intake.md`                                  | none                                                                                                                       | ACCEPT / NEEDS-INFO / REJECT, risk, surfaces, scope, design_kind                                                       |
| `planner`         | `plan.md`                                    | `nextlevelbuilder/ui-ux-pro-max-skill@ui-ux-pro-max`                                                                       | Audits existing system; writes task list                                                                               |
| `designer`        | `design/Tn/notes.md`, `design/Tn/previews/*` | `anthropics/skills@frontend-design`, `ui-ux-pro-max`                                                                       | Works via harness MCP; uses `factory/references/`; needs vision-capable model                                          |
| `spec-writer`     | `spec.md`                                    | `mattpocock/skills@to-spec`                                                                                                | Wrapper overrides: local `spec.md` only, no tracker, no user questions; carries design hash                            |
| `builder`         | app source, commits, `build.md`, draft PR    | `addyosmani/agent-skills@frontend-ui-engineering`; + `vercel-labs/agent-skills@vercel-react-best-practices` if React stack | Only role allowed to touch app source; runs project checks before finishing                                            |
| `reviewer-code`   | `review-code.md`                             | `addyosmani/agent-skills@code-review-and-quality`                                                                          | Always runs. If intake flags `security` or `risk: high`, prompt adds security checklist. Flags weakened/skipped tests. |
| `reviewer-design` | `review-design.md`                           | `vercel-labs/agent-skills@web-design-guidelines`, `addyosmani/web-quality-skills@accessibility`                            | Runs when `surfaces` includes `ui`. Needs vision-capable model.                                                        |
| `approver`        | `decision.md`                                | none                                                                                                                       | APPROVE -> delivery; ESCALATE with concrete question -> needs-human                                                    |

Not adopted: `pbakaus/impeccable@impeccable` (warnings + binary download), `mattpocock/skills@code-review` (parallel subagents/tracker), `arvindrk/extract-design-system` (public URL only), `leonxlnx/taste-skill@design-taste-frontend` (overlap), Matt's `to-tickets`/`implement`/`implement-spec`/`triage`/`pr`/`tdd`/`prototype` (conflict with sequential factory orchestration). Figma tool conditional: `figma/mcp-server-guide@figma-use` + `figma-generate-design` only when `design.tool: figma`.

## Design package and approvals

```
factory/jobs/<job-id>/
  job.json
  brief.md or issue.md
  intake.md
  plan.md
  plan-approval.json
  design/T1/
    notes.md
    previews/*.png|jpg|jpeg|webp
    feedback-1.md
    approval.json
  spec.md
  build.md
  round-N/
    gate.md
    shots/
    review-code.md
    review-design.md
  decision.md
  logs/
  archive/<n>/
```

- Every agent-written artifact opens with `## Summary` (3-5 bullets).
- Mockups/previews require at least one raster image per design task. SVG/HTML previews not allowed (script risk).
- `notes.md` includes decisions, source link/path in design tool, and references used (or `none`).
- Design task validation: previews exist, raster only, notes non-empty with source and references.
- Hash = sha256 over canonical JSON `{files:{relpath:sha256}}`, sorted keys.
  - Plan approval hashes all of `plan.md`.
  - Task approval hashes `notes.md` + `previews/**`.
  - Design hash = canonical hash over plan hash + each task hash, stored by runtime in `job.json` and referenced by `spec.md`.
- `approval.json` stores kind, task, hash, approver, time, note. Runtime owns approval state.
- Runtime verifies plan hash before design; each task hash before next task/spec; full design hash before build and again at gate.
- Covered file changed -> `needs-human`, `reason: approval-invalid`. `redesign` reopens plan.
- Screenshots, feedback, archive, approval files are not part of approval hashes.
- Approvals only via local CLI or dashboard. GitHub comments never approve.

## Gate and QA

- Run protected-path check: `factory/config.yaml`, `factory/references/**` unchanged on branch.
- Recheck approval hashes.
- Clean worktree and at least one commit from builder.
- Run project `setup` + `checks` commands in worktree (commands from protected config).
- If `project.dev` configured: allocate free port, start dev server with `{port}`, wait ready timeout, kill process tree in `finally`.
- Playwright Chromium visits approved plan `app_routes` at 1440x900 and 390x844; saves shots under `round-N/shots/`.
- Fail on page errors, console errors, mobile horizontal overflow. No axe. No auth flows; public routes only.
- Write `round-N/gate.md` with Summary + pass/fail + logs/evidence.
- Gate fail -> builder next round; no reviewers. Limit -> needs-human.

## Review, rounds, failures

- Gate pass -> reviewers in parallel. Verdicts `PASS` or `CHANGES`. Any CHANGES -> builder next round. All PASS -> approver.
- A round = one builder attempt + its gate/review. Round consumed only on gate fail or review CHANGES.
- At `round >= max_rounds` -> needs-human with last evidence.
- Agent process error, timeout, or invalid output: one automatic retry; not a round. Persistent -> needs-human with `resume_stage`. Completed parallel verdicts retained.
- `factory retry` resumes saved stage without spending a round; reruns only missing review verdicts.
- `approver` APPROVE -> `delivering`. ESCALATE -> needs-human with question in `decision.md`.

### needs-human actions

| Command                           | Effect                                                                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `factory feedback <job> -m "..."` | Back to build with fresh round budget (round 1). Used for escalation and delivery failures.                                                                                 |
| `factory retry <job>`             | Agent/infra failure or references restored. Resume saved stage, no round spent.                                                                                             |
| `factory redesign <job> -m "..."` | Archive current `design/` and `spec.md` under `archive/<n>/`; clear design approvals; reset rounds; back to `plan` with note; fresh plan and all design approvals required. |
| `factory reject <job> -m "..."`   | Terminal cleanup: close open PR, delete job branch + worktree, keep job folder. Works while waiting at plan-review, design-review, needs-info, needs-human.                 |

### needs-info

- GitHub: comment questions with HTML marker, add `factory:needs-info`. Trusted replies = issue author or authenticated operator; poll only after question marker. Reply -> back to intake. No round spent.
- Local: question saved, status `needs-info`; `factory reply <job> -m "..."` answers and returns to intake.

### Rejection

- Intake REJECT: reason posted/saved, remove `factory` label on GitHub, job -> `rejected`, no branch/worktree; folder kept.
- Operator `reject`: terminal cleanup as above.
- Request changes at plan/design review is not rejection; returns to same stage with feedback note.

## Design tools and references (MCP-first)

- MCP servers configured in harness (OpenCode / Claude Code) by user. Factory does not manage MCP servers or auth.
- `config.yaml` design: `tool`, `notes`. Example: pen.dev, pencil MCP, export PNG previews.
- Editable design stays in tool. Factory stores previews, notes, source link/path.
- `factory/references/` created by init with README. Allowed: images (png/jpg/webp/gif/svg), PDFs, md/txt notes/links; subfolders allowed.
- Agents read references; read-only. Runtime hashes references dir before/after every agent run; any change fails step -> needs-human. Revert and `retry`.
- Planner and designer record/use references (designer lists used references in notes).
- `factory init --new` initializes git and initial commit if needed.

## Sources, GitHub, delivery

- GitHub via `gh`: queue = open issues labeled `factory`. Labels: `factory`, `factory:needs-info`, `factory:needs-design` (waiting on human plan/design approval), `factory:needs-human`.
- Issue body copied as quoted data into `issue.md`; never instructions. Comments only from issue author or authenticated operator. Intake has no shell.
- Intake posts ACCEPT / NEEDS-INFO / REJECT comment on GitHub. Reject removes `factory` label.
- Local brief: `factory brief <file> [--title]` copies to `brief.md`.
- Job IDs `0001-slug`; resolve by id/prefix; issue number resolves for GitHub jobs.
- Delivery `auto`: GitHub when repo has GitHub remote + `gh` ready; else local.
- GitHub: draft PR on first build, body includes `Closes #<n>`. Approver APPROVE -> sync base, re-gate (fail -> needs-human, no round change), push, mark ready, `gh pr merge` (merge method configurable, default squash).
- Local: merge job branch into base in main checkout only if on base and clean; else needs-human. Branch/patch kept.
- Never deploy. Push only `factory/*` branches.

## Harness adapters

- OpenCode: `run --format json`, model flag, auto-approval flag. Claude Code: print mode + JSON output + session resume.
- Common contract: role prompt + job context, cwd, model, optional session resume, captured logs, session id, final text, usage/time if reported, error/timeout state.
- Prompt delivered via temp file/stdin (Windows arg limit). Timeout kills process tree.
- Exact CLI flags pinned against installed versions during implementation; fake executable tests cover argv/JSON/error/timeout/resume.
- Builder resumes session when supported, else fresh run with files on disk.
- Role prompt requires: read project docs, follow role contract, write only allowed artifacts.
- Runtime enforces write scope independently: non-builder agents run with worktree snapshot check (HEAD + status unchanged); builder must commit and leave clean tree before gate.
- Worktree created on intake ACCEPT: `.worktrees/<job-id>` on branch `factory/<job-id>` from base commit; base SHA stored. Artifacts live in main repo `factory/jobs/<job-id>/` outside worktree.
- Harness headless auto-approval configured by user (or documented flags). Runtime cannot verify MCP availability; missing MCP -> designer fails -> needs-human.

## Config

```yaml
project:
  root: .
  setup: [npm ci]
  checks: [npm run lint, npm run typecheck, npm test -- --run, npm run build]
  dev:
    command: npm run dev -- --port {port}
    url: http://127.0.0.1:{port}

design:
  tool: pen.dev
  notes: "Use pencil MCP. Export PNG previews; put source link in notes."

default_harness: opencode
harnesses:
  opencode:
    command: opencode
    models: { fast: provider/model-a, smart: provider/model-b }
  claude-code:
    command: claude
    models: { fast: haiku, smart: opus }

roles:
  intake: { model: fast }
  planner: { model: smart }
  designer: { model: smart }
  spec-writer: { model: smart }
  builder: { model: smart }
  reviewer-code: { model: smart }
  reviewer-design: { model: smart }
  approver: { model: smart }

delivery: auto # auto | github | local
merge_method: squash # github delivery
max_rounds: 3
```

- Protected paths fixed: `factory/config.yaml`, `factory/references/**`. References path fixed `factory/references`.
- Vision-capable models needed for designer and reviewer-design (documented, not runtime-checked).
- Config reference lives as comments in `config.yaml` + README.
- `factory doctor`: Node version, git repo + identity, config valid, CLI presence, model ids set, Playwright Chromium installed, gh auth/remote for GitHub delivery, dev/check commands, references dir, pinned skills hashes.
- `factory init`: detect existing project stack/commands/tokens/components/routes (root package; monorepo detection out of scope, user edits `project.root`); never overwrite existing files; gitignore additions idempotent; create labels when gh delivery ready. Non-interactive. `--new` creates initial commit.

## Agent output contracts

- `intake.md`: Summary + fenced JSON `{decision: ACCEPT|NEEDS-INFO|REJECT, risk, surfaces:[ui,security], scope, design_kind:new|extend|redesign, questions?, reason?}`.
- `plan.md`: Summary + human task sections + one fenced JSON `{"tasks":[{id,title,goal,deliverable,tool,done_when,app_routes[]}]}`. Runtime validates.
- Review files: Summary + `VERDICT: PASS|CHANGES` + findings.
- `decision.md`: Summary + `DECISION: APPROVE|ESCALATE` (+ question when escalate).
- Gate report: runtime-written Summary + result + JSON evidence.
- Missing/invalid required block/token -> validation failure -> retry once -> needs-human.

## CLI and dashboard

```
factory init [--new] [--stack vite-react-ts] [--delivery auto|github|local]
factory doctor
factory brief <file> [--title <title>]
factory run [job|issue]
factory status [job]
factory approve <job>
factory request-changes <job> -m "..."
factory feedback <job> -m "..."
factory redesign <job> -m "..."
factory retry <job>
factory reject <job> -m "..."
factory reply <job> -m "..."
factory dashboard [--port 4317]
```

- Repo-level lock: one `factory run` at a time; stale dead-PID lock detected. Per-job lock for CLI/dashboard mutations. Atomic temp-file + rename writes with Windows retry.
- `factory run` exits 0 with summary when nothing runnable.
- Dashboard: loopback only, no CORS, same-origin + session token for mutations. Job list + detail: plan, preview gallery, source links, approve / request-changes, gate/review summary, escalation feedback box. Dashboard never executes jobs. `retry`, `redesign`, `reject` stay CLI. Serves only files inside job folder; path traversal blocked.

## Documentation

Single package `README.md` with TOC, covering: what factory is, requirements/install, quick start new + existing, flow intake to done with diagram, SaaS walkthrough, failure/rejection branches + needs-human table, roles and skills, job folder, config reference, design tools/MCP + references, CLI and dashboard, troubleshooting, glossary. Same terms as CLI help and dashboard labels.
Also: comments in `config.yaml`, target repo `factory/references/README.md`, `THIRD_PARTY_NOTICES.md` + `skills.lock.json` for skill sources/licenses. No `docs/` folder.

## Verification

- Unit: config, plan JSON parsing, verdict parsing, hashes, transitions, path safety, locking, round accounting.
- Fake executables for OpenCode, Claude Code, `gh`.
- Playwright fixture app for gate (pass, console error, page error, mobile overflow).
- Full fake-adapter E2E in temp git repo: new project + existing issue; plan/design request changes; approve; reject; needs-info/reply; gate fail; review changes; max rounds; agent error retry; invalid approval; redesign; local + fake-GitHub delivery; dashboard mutation.
- `npm test`, `npm run typecheck`, `npm run build`.

## Audit resolutions

1. Machine-checkable agent contracts (plan JSON block, intake JSON, verdict tokens, decision token).
2. Worktree at intake ACCEPT; artifacts outside; write scope enforced by git snapshot checks.
3. Approval verified at every boundary + canonical file-hash format.
4. `redesign` archives design + spec, resets approvals/rounds, returns to plan.
5. Round consumed only on gate fail/review CHANGES; agent failures retry once free.
6. Harness adapter headless flags, prompt via file/stdin, JSON parsing, timeouts, resume.
7. Config cleaned of stale fields (concurrency, protected_paths, qa storage_state/a11y, capability registry, references path).
8. Git/Windows edges: initial commit, git identity check, process-tree kill, local merge preconditions.
9. Locks: repo run lock + per-job locks + atomic writes.
10. Dashboard security + raster-only previews + path traversal guard.
11. GitHub delivery: sync + re-gate + merge method + labels/comments/trust.
12. Designer MCP limits documented; notes require source link + references used.
13. Single README documentation.
14. Complete unit/fake/E2E verification plan.

## Accepted risks / implementation checks

- Skill licenses must allow redistribution before vendoring; if not, drop/replace at packaging step.
- `ui-ux-pro-max` helper scripts: if Python is required, vendor reference data only or drop.
- Browser smoke covers public routes only; console errors strict, no allowlist.
- No pixel diff; design reviewer is model-based.
- Original v2 is GPLv3; ideas only, no copied code.
