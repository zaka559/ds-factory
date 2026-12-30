# Tiny Front-end Factory Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the tiny TypeScript front-end factory runtime described in `PLAN.md`.

**Architecture:** One Node 24 TypeScript package exposing the `factory` CLI. Deterministic runtime owns job state, git worktrees, approvals, gate, rounds and delivery. Harness adapters spawn headless OpenCode/Claude Code for 8 roles. Skills are vendored Markdown injected into role prompts. A tiny loopback dashboard mutates job state only.

**Tech Stack:** TypeScript, Node 24, npm, `yaml`, `playwright`, Node built-in test runner + `tsx`.

**Spec:** `D:\OpenCode\software-factory\PLAN.md`

## Global Constraints

- Node 24+, TypeScript, npm. No Python, bash, `.claude/` or transcript scraping.
- Target repo footprint: `factory/config.yaml`, `factory/references/README.md`, gitignore entries `/factory/jobs/` and `/.worktrees/`.
- Protected paths fixed: `factory/config.yaml`, `factory/references/**`.
- One active job at a time; waiting jobs do not block runnable jobs.
- Rounds consumed only on gate fail or review CHANGES. `max_rounds` default 3. Agent errors retry once, free.
- Previews raster only: png/jpg/jpeg/webp. No SVG/HTML previews.
- Approvals only via local CLI/dashboard. GitHub comments only answer needs-info.
- Every agent artifact starts with `## Summary`; required machine contracts: intake JSON, plan JSON block, `VERDICT: PASS|CHANGES`, `DECISION: APPROVE|ESCALATE`.
- Docs: single package `README.md` with TOC. No `docs/` shipped in package docs (this plan file is dev-only).

## Review Focus

- Prompt-injected issue text trying to change role behavior: treated as quoted data, write scope + gate still hold.
- Windows paths with spaces/non-ASCII in worktrees, temp prompt files and process kill.
- Approval invalidation when approved notes/previews change after approval.
- Process crash or retry mid-review: completed verdicts kept, missing reviewer reruns, no extra round spent.
- Dirty/diverged main checkout during local delivery: no partial merge, job pauses in needs-human.

---

### Task 1: Package scaffolding, types, config

**Files:** `package.json`, `tsconfig.json`, `.gitignore`, `src/core/types.ts`, `src/core/config.ts`, `test/config.test.ts`

**Interfaces (Produces):**
- `Role`, `Stage`, `Job`, `ProjectConfig`, `HarnessConfig`, `IntakeResult`, `PlanTask`, `ReviewVerdict`, `ApproverDecision`
- `loadConfig(repoRoot): ProjectConfig`; `validateConfig(raw): ProjectConfig`
- `resolveRole(config, role, worktreeRoot): {harnessName, command, modelId, skills[]}`

- [ ] Failing test: missing config throws; role model alias resolved per harness; unknown role model rejected; `{port}` placeholder accepted.
- [ ] Implement zod-free manual validation for the frozen schema in `PLAN.md`.
- [ ] Run `npm test`, `npm run typecheck`.

### Task 2: Hashing, artifact parsing, approval integrity

**Files:** `src/core/hash.ts`, `src/core/contracts.ts`, `test/contracts.test.ts`

**Interfaces (Produces):**
- `sha256Text`, `hashFiles(root, relPaths)`, `hashTaskDir(taskDir)`, `computeDesignHash(planHash, taskApprovals)`
- `parseIntake(md)`, `parsePlan(md)`, `parseVerdict(md)`, `parseDecision(md)`
- `validateTaskOutput(taskDir): {ok, errors}`

- [ ] Failing tests: canonical hash stable across order; change in file changes hash; plan JSON block parsed/validated; bad/missing block throws; verdict/decision tokens parsed; preview without raster file fails; SVG-only preview fails.
- [ ] Implement with `node:crypto`.
- [ ] Run tests.

### Task 3: Job store, locks, slug/ids, atomic writes

**Files:** `src/core/fs.ts`, `src/core/lock.ts`, `src/core/jobs.ts`, `test/jobs.test.ts`

**Interfaces (Produces):**
- `writeFileAtomic`, `readJson`, `writeJsonAtomic`
- `acquireRunLock(repoRoot)`, `releaseRunLock`, `withJobLock(jobDir, fn)`
- `createJob`, `loadJob`, `saveJob`, `listJobs`, `nextJobId`, `resolveJob`, `slugify`, `safeJobPath`

- [ ] Failing tests: atomic write replaces content; dead-PID stale lock recovered; active lock refused; concurrent job lock serialized; job path traversal rejected; resolve by prefix/issue.
- [ ] Implement sync cross-platform primitives, Windows retry on rename.
- [ ] Run tests.

### Task 4: Git and worktrees

**Files:** `src/core/git.ts`, `test/git.test.ts`

**Interfaces (Produces):**
- `git(cwd, args)`, `isGitRepo`, `detectBaseBranch`, `createWorktree(repo, job)`, `removeWorktree(repo, job)`, `worktreeSnapshot(cwd)`, `worktreeClean(cwd)`, `hasNewCommits(cwd, baseSha)`, `changedFiles(cwd, baseSha)`

- [ ] Failing tests in temp git repo: worktree from base, snapshot detects dirty/HEAD change, branch diff lists protected path, remove cleans worktree + branch.
- [ ] Implement + commit identity check helper.
- [ ] Run tests.

### Task 5: Skills loader and role prompts

**Files:** `src/core/skills.ts`, `src/prompts.ts`, `skills.lock.json`, `skills/*/SKILL.md`, `THIRD_PARTY_NOTICES.md`

**Interfaces (Produces):**
- `loadSkills(role, opts): {name, text}[]`, `verifySkillPins(packageRoot)`
- `buildPrompt(ctx): {role, prompt, outputHint}` with markers `FACTORY_ROLE=`, `FACTORY_JOB_DIR=`, `FACTORY_TASK=`, `FACTORY_ROUND=`, `FACTORY_OUTPUT=`, `FACTORY_REFERENCES=`

- [ ] Vendor pinned skill files and lock hashes; test pin verification fails on edited file.
- [ ] Prompt tests: every role includes skill text injection, contract, write scope, summary rule; designer includes task id/notes path/previews path/references list.
- [ ] Run tests.

### Task 6: Harness adapters and process control

**Files:** `src/adapters/types.ts`, `src/adapters/process.ts`, `src/adapters/opencode.ts`, `src/adapters/claude.ts`, `test/adapters.test.ts`

**Interfaces (Produces):**
- `runAgent(req): Promise<AgentResult>`, `AgentProcessError`, `AgentTimeoutError`
- `runShell(command, cwd, opts)`, `killTree(child)`

- [ ] Fake executables test OpenCode argv (run, --format json, --model, --file prompt), Claude argv (-p, --output-format json, --model, stdin prompt, --resume), JSON session/usage parsing, nonzero exit, timeout kills process.
- [ ] Implement spawn helper with Windows shell quoting, process-tree kill.
- [ ] Run tests.

### Task 7: Init, doctor, local brief, GitHub source

**Files:** `src/commands/init.ts`, `src/commands/doctor.ts`, `src/commands/brief.ts`, `src/sources/github.ts`, `test/init-github.test.ts`

**Interfaces (Produces):**
- `initProject(cwd, opts)`, `runDoctor(cwd)`, `createBriefJob(cwd, file, title?)`
- `discoverGithubJobs(cwd, config)`, `postIssueComment`, `setIssueLabel`, `pollNeedsInfo`

- [ ] Tests: init --new creates config/references/gitignore + initial commit; existing project detection commands; never overwrite; brief job id/brief.md; fake `gh` issue discovery creates one job per issue; trusted reply filtering uses marker/author/operator.
- [ ] Implement.
- [ ] Run tests.

### Task 8: Gate and browser QA

**Files:** `src/quality/port.ts`, `src/quality/checks.ts`, `src/quality/browser.ts`, `src/quality/gate.ts`, `test/gate.test.ts`

**Interfaces (Produces):**
- `runGate(ctx): Promise<GateReport>`; `findFreePort`; `runChecks`; `startDevServer`; `runBrowserSmoke(ctx)` (injectable `browserRunner` for tests).

- [ ] Tests: protected path fail; hash fail; dirty tree fail; check command fail/pass; dev server port substitution + tree kill; fake browser runner fails on console/page error/mobile overflow and saves shots; routes aggregated from plan.
- [ ] Implement real Playwright runner with dynamic import.
- [ ] Run tests.

### Task 9: Engine — stages, rounds, approvals, human actions, delivery

**Files:** `src/core/engine.ts`, `src/core/runRole.ts`, `src/core/design.ts`, `src/core/review.ts`, `src/delivery/deliver.ts`, `src/commands/actions.ts`, `test/engine-e2e.test.ts`

**Interfaces (Produces):**
- `runFactory(cwd, opts)`, `advanceJob(repo, job, deps)`
- `approveJob`, `requestChanges`, `feedbackJob`, `retryJob`, `redesignJob`, `rejectJob`, `replyJob`

- [ ] Fake-adapter E2E temp repo: init --new → brief → run stops plan-review → approve → run stops design-review → request changes → approve all → spec → build → gate → review → approve → local merge → done.
- [ ] Tests: gate fail → next round; review CHANGES → next round; max rounds → needs-human; agent failure retries once then needs-human/resume; invalid approval → needs-human; intake REJECT cleanup; needs-info/reply; redesign archives + resets; reject cleans branch/worktree; GitHub delivery with fake gh draft PR/merge.
- [ ] Implement stage handlers + write-scope enforcement + reference hashing + logs/metrics.
- [ ] Run tests.

### Task 10: Dashboard and CLI

**Files:** `src/dashboard/server.ts`, `src/cli.ts`, `test/dashboard-cli.test.ts`

**Interfaces (Produces):**
- `startDashboard(cwd, port)` returns `{url, token, close}`; endpoints list/detail/file/approve/request-changes/feedback.
- `runCli(argv, io?): Promise<number>`; bin `factory` in package.json.

- [ ] Tests: path traversal blocked; mutation requires token + same-origin; approve/request-changes/feedback work through shared actions; CLI help/status/run wiring.
- [ ] Implement built-in HTML/CSS/JS page.
- [ ] Run tests.

### Task 11: README, notices, final verification

**Files:** `README.md`, `THIRD_PARTY_NOTICES.md`, `package.json` scripts/files

- [ ] Single README with TOC covering PLAN.md documentation layout; accurate to runtime (runtime opens draft PR).
- [ ] Run `npm test`, `npm run typecheck`, `npm run build`.
- [ ] Smoke `node dist/cli.js --help` and `factory init --new` in temp dir.
