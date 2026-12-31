# Job types, role lock and honest init: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Only the builder can put code into a job, `init` never decides silently, and each job is marked `design` or `develop`.

**Architecture:** `runRole.ts` compares the job worktree and the main folder by content around each agent run, and restores the worktree after a violation. `roleLock.ts` gives the harness edit rules per role. The engine picks its steps and reviewers from `job.type`.

**Tech Stack:** Node 24, TypeScript, git, `node:test` with `tsx`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-31-job-types-and-role-lock-design.md`

**Execution:** Inline, in the order below. The user approved building all four steps after the plan. Nothing is committed until the user asks.

## Global constraints

- ds-factory never changes or deletes files in the main project folder during a run.
- The worktree is restored only after the patch was saved.
- A plan may contain at most 15 lines of fenced code. `json`, `text` and `mermaid` blocks do not count.
- A job without a type is a `design` job.
- Tests use the fake harness. No test calls a real model.

## Review focus

1. A person commits their own work in the main folder during a run: the job must not stop. (Task 1)
2. ds-factory is killed while the planner runs, and code stays in the worktree: the next run must start clean. (Task 1)
3. The project has its own `.opencode/agents` files: they must survive. (Task 2)
4. The person passes their own `--agent` or `--settings` in `extra_args`: theirs must win. (Task 2)
5. A design made with Pencil is saved as `.pen` in the task folder, as the config notes ask: that must not count as a violation. (Task 1)

---

### Task 1: Role checks, clean-up and second attempt

**Files:** `src/core/git.ts`, `src/core/runRole.ts`, `src/core/engine.ts`, `src/core/contracts.ts`, `src/prompts.ts`; tests in new `test/roles.test.ts`; update `e2e worktree violation` in `test/e2e.test.ts`.

**Produces:**

```ts
// git.ts (replaces worktreeSnapshot)
interface TreeState { head: string; branch: string; files: Record<string, string> } // changed path -> content hash
function treeState(cwd: string): TreeState;
function sameTree(a: TreeState, b: TreeState): boolean;
function restoreWorktree(cwd: string, to: { head: string; branch: string }, patchFile: string): void; // refuses the main checkout
// runRole.ts
interface RoleSpec { refused?: string }                       // reason shown to the second attempt
interface GuardedBatch { violation?: string; restored?: boolean; notes: string[]; outcomes: GuardOutcome[] }
// contracts.ts
const MAX_PLAN_CODE_LINES = 15;
function planCodeLines(markdown: string): number;
```

- [ ] Failing tests:
  - planner writes code into the worktree once: ends at `plan-review`, two planner runs, no stray file, one `logs/stray-planner-*.patch` that contains the code, second prompt contains `worktree-modified`
  - planner does it twice: `needs-human`, `agent-violation`, `resumeStage` is `plan`, worktree clean; `retry` with a good planner reaches `plan-review`
  - planner commits its code: branch is back at `baseSha`
  - second edit of an already changed file: `sameTree` is false
  - planner, and builder, write into the main folder: `needs-human`, error starts with `main-modified` and names the file, file still there
  - planner throws away an uncommitted edit in the main folder: `needs-human`
  - person commits in the main folder during a run: job continues, log says the branch moved
  - stray code in the worktree before the planner starts: gone, patch saved
  - `restoreWorktree` on the main checkout throws and changes nothing
  - plan with 16 code lines is refused and planned again; 15 lines, and long `text`/`mermaid`/`json` blocks, are accepted
  - designer saves `design/T1/home.pen`: reaches `design-review`
- [ ] Run `npx tsx --test test/roles.test.ts`. Expected: these fail.
- [ ] Implement. The worktree is restored before any other violation is returned, so `retry` always starts clean. Only `restored` violations get a second attempt.
- [ ] Run `test/roles.test.ts`, `test/e2e.test.ts` and `test/loopholes.test.ts`. Expected: pass.

### Task 2: Harness rules

**Files:** new `src/core/roleLock.ts`; `src/core/runRole.ts`; tests in `test/roles.test.ts`.

**Produces:**

```ts
interface RoleLock { args: string[]; release(): void }
function lockRole(p: { harness: string; role: Role; worktree: string; jobId: string; logDir: string; allowed: string[]; extraArgs: string[] }): RoleLock | undefined;
function removeLeftoverLocks(worktree: string): void;
```

- OpenCode: `.opencode/agents/ds-factory-<role>.md`, marker in its `description`, rules `edit * deny`, then `edit *jobs/<jobId>/<allowed> allow`. Args: `--agent ds-factory-<role>`.
- Claude Code: `logs/lock-<role>.json` with `permissions.deny` = `Edit(./**)`, `NotebookEdit`. Args: `--settings <file>`.
- [ ] Failing tests: args reach planner and reviewers but not intake and builder; the rule file exists during the run and is gone after success, failure and timeout; a person's own agent file survives, also with the same name; own `--agent`/`--settings` wins; a marked leftover is removed before a builder run; session mode writes nothing.
- [ ] Implement, then run `test/roles.test.ts` and `test/adapters.test.ts`. Expected: pass.

### Task 3: Init

**Files:** `src/commands/setup.ts`, `src/setup/answers.ts`, `src/setup/wizard.ts`; tests in `test/setup.test.ts`.

**Produces:** `openQuestions(detection: Detection, flags: SetupFlags, answers: SetupAnswers): string[]` in `answers.ts`.

- [ ] Failing tests: no terminal and no `--yes` gives exit code 1, an empty folder, and output naming `penpot (connected)`, `pencil (connected)` and each open flag; a flag closes its question; all flags write the files; `--yes` with two connected tools prints `Penpot is also connected. To use it, pass --design-tool penpot.`; the wizard lists connected tools first. Replace `init without a terminal: same result as --yes`.
- [ ] Implement, then run `test/setup.test.ts` and `test/project.test.ts`. Expected: pass.

### Task 4: Job types

**Files:** `src/core/types.ts`, `contracts.ts`, `approvals.ts`, `jobs.ts`, `engine.ts`, `skills.ts`; `src/prompts.ts`; `src/commands/brief.ts`, `actions.ts`; `src/cli.ts`; `src/dashboard/server.ts`, `page.ts`; `test/fixtures/fake-harness.mjs`; new `test/types.test.ts`.

**Produces:**

```ts
type JobType = 'design' | 'develop';
interface Job { type?: JobType; typeBy?: 'you' | 'intake'; typeReason?: string }
interface IntakeResult { type?: JobType; type_reason?: string }
function jobType(job: Pick<Job, 'type'>): JobType;               // missing = design
function parseJobType(value: string): JobType;                   // throws "type must be design or develop"
function createBriefJob(cwd: string, file: string, title?: string, type?: JobType): Job;
function requestChanges(cwd: string, query: string, message: string, type?: JobType): Promise<ActionResult>;
function redesignJob(cwd: string, query: string, message: string, type?: JobType): Promise<ActionResult>;
```

`verifyDesignApprovals` checks only the plan for a `develop` job. The spec of a `develop` job must contain `Plan hash: <planHash>`.

- [ ] Failing tests: `develop` job runs from plan approval to `done` without a designer; its spec without the plan hash is refused; design review runs only when the gate made screenshots; `brief --type` wins over intake; missing type means `design`; unknown type is refused by intake, `brief` and `request-changes`; changing the type at `plan-review` replans and clears `planHash`; `--type` at `design-review` is refused; `redesign --type` works; `feedback` works on a stopped `develop` job; `plan.md` edited after approval stops a `develop` job; `status` and the dashboard show type, chooser and reason; dashboard can change it.
- [ ] Implement, then run `test/types.test.ts`, `test/e2e.test.ts` and `test/dashboard.test.ts`. Expected: pass.

### Task 5: README and full check

- [ ] README: job types, `--type`, flow chart, `--yes` for CI, no edits in the main folder during a run, what happens to stray code.
- [ ] Run `npm run typecheck` and all test files. Expected: no failure.
- [ ] Run the three reproduction probes again. Expected: none reaches `plan-review` with stray code.
- [ ] Ask the user before a run with real models.
