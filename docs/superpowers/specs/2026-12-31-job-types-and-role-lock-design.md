# Job types, role lock and honest init

Status: draft, waiting for approval
Date: 2026-12-31

## Intent

The first real test of ds-factory showed three problems:

1. `init` chose Pencil without asking, although Penpot was connected too. The same happened with every other question.
2. The planner wrote the whole code of a landing page redesign during planning. Separate roles have no purpose if one role can do the work of all of them.
3. Every job must go through design, even when there is nothing to design.

After this change, `init` never decides silently, only the builder can put code into a job, and each job is marked `design` or `develop`.

## What was found

| Finding | Evidence |
|---|---|
| Without a terminal, `init` accepts every recommendation. | `interactivePrompter` in `src/commands/setup.ts`. Reproduced: Penpot and Pencil connected, no question, Pencil written. |
| Of several connected design tools, the first in a fixed list wins. | `recommendedDesignTool` in `src/setup/answers.ts`. Pencil is first. |
| Roles are limited only by a sentence in the prompt. Every agent can write everywhere. | `src/adapters/opencode.ts` always passes `--auto` and no role rules. |
| Code that a planner writes into the main project folder is not noticed. | Reproduced: the job continued to `plan-review`. |
| Code that a planner writes into `plan.md` is not noticed. | Reproduced: the job continued to `plan-review`. |
| Code in the job worktree stops the job, but `retry` then accepts it. | Reproduced: after `retry` the job reached `plan-review` with the code still there. |

It is not known which of the three code leaks happened in the first test, because that project was not available. The design closes all three. It is also not known how `init` was started there. In a normal terminal it does ask.

## Goals

1. `init` writes nothing until each question was answered by a person, a flag or an explicit `--yes`.
2. Code written by any role except the builder never gets into a job.
3. A role that breaks this gets one clean second attempt before a person has to step in.
4. Each job has a type. Intake suggests it, the person's choice wins, and the person sees it before approving the plan.
5. A `develop` job skips the design steps but keeps plan approval, gate, code review and final approval.

## Non-goals

- A sandbox. Agents still run as the person's user account.
- Types for single tasks. A `design` job already covers its code work in the spec, so task types would add complexity for little gain.
- A `design` job that ends after sign-off without building.
- Setting the type with a GitHub label. Issues get the suggestion of intake, and the person can change it at `plan-review`.
- Noticing changes to files that git ignores, such as `.env`, or proving who made a commit on the main branch.

Failure would be: a job skips design and nobody was told, or ds-factory deletes the person's own work while cleaning up.

## Approaches

### Job type

| Approach | Trade-off |
|---|---|
| **A. Intake suggests, the person confirms (chosen by the user)** | Little work, and a wrong suggestion is visible at `plan-review`. A wrong suggestion costs one planner run. |
| B. The person tags every job | No wrong suggestions, but one more thing to remember for each brief. |
| C. The agent decides alone | Least work, but a wrong decision skips design unnoticed. |

### Role lock

| Approach | Trade-off |
|---|---|
| **A. Harness rules plus checks after each run (chosen)** | The rules stop most mistakes early. The checks catch the rest, including shell commands and chat mode. |
| B. Stricter prompt only | Cheap, but this is what failed. |
| C. Checks only | Reliable, but the job stops or repeats each time a model writes code, which wastes time and tokens. |

The choice of A for the role lock is the author's call.

## Part 1: init

| Command | Behaviour |
|---|---|
| `init` in a terminal | The wizard, as today. Connected design tools are listed first. |
| `init` without a terminal | Asks nothing and writes nothing. Prints each open question with its choices and its flag, then exits with code 1. |
| `init` without a terminal, with a flag for every question | Writes the files. |
| `init --yes` | Uses flags, then recommendations, as today. |

Example without a terminal:

```text
Found:
  - OpenCode 2.2.6, 173 models, pencil, penpot connected

There is no terminal to ask questions in, so nothing was written. Still open:
  --mode          session (recommended), cli (ds-factory runs the agents, with the --model-... flags)
  --design-tool   penpot (connected), pencil (connected), figma (not connected)
  --delivery      local (recommended), github
  --base          auto (recommended) or a branch name

Pass these flags, or add --yes to accept the recommendation for the rest.
In Git Bash, run this command in PowerShell or Windows Terminal to get the questions.
```

- `--harness` is an open question only when more than one harness is installed, or none.
- Project commands have no flag. They are detected and printed, as today.
- With `--yes` and more than one connected design tool, the output names the others: `Pencil (pen.dev) is also connected. To use it, pass --design-tool pencil.`
- Penpot is the default: it is recommended when it is connected, and when no design tool is.
- An existing config is still left alone, and `--reconfigure` does not change.

This changes documented behaviour: scripts and CI that run plain `init` must add `--yes`.

## Part 2: role lock

### Rules in the harness

For each run in `cli` mode, except for the builder and intake, ds-factory gives the harness rules that refuse file edits outside the files of that role. Design tools (MCP) stay available to the designer. Intake gets no rules, because it runs in the main project folder before a worktree exists. The checks cover it.

- **OpenCode:** an agent definition with ordered permission rules: refuse all edits, then allow the role's own files. It is written to `.opencode/agents/` in the job worktree, selected with `--agent`, and removed after the run. It is written before the first snapshot and removed after the last one, so it is never reported or committed. The file carries a ds-factory marker: a marked file left by a crash is removed before the next run of any role, and a file without the marker is never touched. Rules passed through `OPENCODE_CONFIG_CONTENT` did not show up in OpenCode 2.2.6, so that route is not used.
- **Claude Code:** a settings file in the job's `logs` folder, passed with `--settings`, that refuses edits in the worktree. In Claude Code a refusal cannot have exceptions, so the main project folder is covered by the checks only.
- **Chat mode:** Claude Code gets the same settings file. An interactive OpenCode chat has no option to choose an agent, so there only the checks below apply.

Shell commands can get around these rules. That is why the checks decide, not the rules.

### Each role does only its own job

Added on 2026-12-31 at the user's request: the planner may neither design nor develop.

- Every prompt starts with the limits of its role. The planner says what a task must achieve and how to check it, but chooses no colors, fonts, sizes, spacing or layout.
- The `ui-research` skill moves from the planner to the designer, in all jobs. It asks for exact values that can be built, which is design work.
- The harness rules also refuse design tools (Pencil, Penpot, Figma and the configured one) to every role except the designer and the builder. The builder may read a design there. Claude Code refuses all MCP tools to those roles.
- A role that writes design files into the job folder stops the job, as today.
- Limit: a design that a role makes only inside a cloud tool, in chat mode, is not noticed.

### Checks after each run

1. **Job worktree** (every role except the builder). Compare the commit and the content of each changed file before and after. Today only file names and states are compared, so a second edit to the same file is missed.
2. **Main project folder** (every role, including the builder). Report files that are new or have different content since the start of the run. Also report changed files that went back to their committed state while the branch did not move, because that means uncommitted work was thrown away. When the branch did move, files that became clean are ignored, so a commit by the person does not stop the job. The run log then says that the main branch moved during the run, because an agent could also have made that commit.
3. **`plan.md`**. Refuse a plan with more than 15 lines of fenced code in total. The task list (`json`), `text` and `mermaid` blocks do not count. Code outside a fence is left to the person who reviews the plan.

### What happens on a violation

| Where | First time | Second time in the same step |
|---|---|---|
| Job worktree | Save the changes as `logs/stray-<role>-<time>.patch`, restore the worktree, run the role again. | Save, restore, then `needs-human`. `retry` starts clean. |
| `plan.md` | Run the planner again. | `needs-human` |
| Main project folder | `needs-human` at once, with the list of files. | Same |

- The second attempt is told why the first one was refused. Today a repeated run gets the same prompt without the reason.
- When both reviewers run at the same time, a worktree violation cannot be assigned to one of them. Both reviews are repeated.
- Writes to other files in the job folder stop the job at once, as today.
- Restoring means going back to the commit from before the run and removing new files that git does not ignore. It happens only inside the job worktree, and only after the patch was saved. If saving fails, or the worktree is on another branch, nothing is restored and the job stops.
- ds-factory never changes or deletes files in the main project folder. The message lists the files and says: "If these are your own edits, run retry." `retry` accepts the files as they are then. Local delivery still needs a clean main folder, as today.

**Cost:** saving a file in the main project folder during a run stops that job until `retry`. ds-factory cannot tell a person's edit from an agent's edit. The README must say this.

## Part 3: job types

| | `design` | `develop` |
|---|---|---|
| For | The look or layout has to be decided: new screen, redesign, new visual component | The look is already decided or not affected: bug fix, data, refactoring, performance, text change |
| Steps | intake, plan, design, spec, build, gate, review, approve, deliver | intake, plan, spec, build, gate, review, approve, deliver |
| Person approves | The plan and each design task | The plan |

A landing page redesign is a `design` job. A job with both kinds of work is a `design` job, and so is a job where intake is unsure.

### Setting the type

1. `ds-factory brief ./brief.md --type design|develop` sets it. Intake then cannot change it.
2. Without the flag, intake adds `type` and a one-line `type_reason` to its answer. If `type` is missing, the job is a `design` job. An unknown value is an invalid answer, as for the other fields.
3. At `plan-review`, `status` and the dashboard show the type, who chose it and the reason:

```text
0007-fix-price-toggle
  stage: plan-review (round 1)
  type: develop (suggested by intake: the toggle exists, only its state is wrong)
        No design step. To change: ds-factory request-changes 0007 --type design
```

4. `request-changes <job> --type <type>` at `plan-review` changes the type and sends the job back to planning, because the two plans differ. `-m` is optional with `--type`. At `design-review`, `--type` is refused.
5. `redesign <job> --type <type> -m "..."` changes it for a stopped job, which is planned again anyway.
6. In the dashboard, the type is a label on the card. At `plan-review` it can be changed next to "Request changes".

### What changes in a `develop` job

- **Planner:** plans code tasks. `tool` is not needed.
- **Approving the plan** moves the job to `spec`.
- **Approval checks** in spec, build, gate and delivery check the plan hash. There are no design hashes. The spec must contain `Plan hash: <hash>` where a design job has `Design hash: <hash>`.
- **`feedback`** needs an approved plan where a design job needs a signed-off design.
- **Spec writer and builder** are told that there is no design, that the current look must stay, and that any visual decision they had to make must be named in their file.
- **Reviews:** the code review always runs. The design review runs when the gate made screenshots in that round. It checks for unwanted visual changes and basic accessibility, because there are no approved previews to compare with.
- **Final approval** gets only the files that exist for that type.

Jobs without a type, which were created by older versions, are `design` jobs and work as before.

## Part 4: chat mode

Added on 2026-12-31 at the user's request. In chat mode one chat played all roles. It filled up, reviewed its own code, and nothing wrote a handoff unless the job stopped. The role prompts alone are about 30,000 tokens in a small job.

| Approach | Trade-off |
|---|---|
| **A. A new chat window for each role, opened by ds-factory (chosen by the user)** | Small chats and independent reviews. Up to eight windows for a design job. |
| B. A new chat for each role, opened by the person | Works everywhere, but the person pastes a line for each role. Kept as the fallback. |
| C. A new chat only at a size limit | Fewest chats, but ds-factory cannot see how full a chat is, and a chat could still review its own code. |

- Before each role, ds-factory writes `docs/handoff-current.md` with the finished files and the role that starts now. It writes it again after each step, so that it also names a waiting approval.
- The new window runs `opencode --prompt "..."` or `claude "..."` in the worktree. The prompt only points to the instruction file of the role.
- The chat is told to stop after its file is saved. The chat that started `run` is told not to do the work itself.
- A role that takes too long stops the job. It is not started a second time, because the first chat may still be working.
- `session.open: false` turns the windows off. SSH, CI and Linux without a display use the fallback by themselves.
- Not verified yet: that OpenCode sends the text of `--prompt` without a key press.

**Default and models (decided 2026-12-31).** `session` is the default mode for OpenCode and Claude Code. The model that is selected in a chat does the work of that role. The models in the config count only for `mode: cli`, so chat mode does not ask for them, does not check them and accepts a config without them. `run` prints which model each role uses. The step and token limits of Part 7 do not work in chat mode, because ds-factory cannot count or stop a chat.

## Part 5: token use

Added on 2026-12-31 at the user's request, who chose the savings that keep every check. About 70% of all prompt text was skill text.

| Change | Limit that keeps the quality |
|---|---|
| Short skills in `src/core/skillBriefs.ts`, full text as a file | The vendored skills stay pinned and unchanged. A new skill version needs a new brief. |
| Project notes from git, at most 4,000 characters | Made for each run, so never out of date. Only for roles that would search the project. |
| Format mistakes corrected in the same session | Only when the file was invalid. After stray code, the role still starts again. A file that is not corrected is refused again. |
| Builder follow-up prompt with only the findings | Only while its session exists. If resuming fails, the next attempt is a new session with the full prompt. |
| Reviews of the changes since the last review of that kind | Only if that review is unchanged and its commit is still on the branch. Earlier findings are checked again. After feedback or redesign the review is complete. |
| Gate report without repeated evidence and without the output of passed commands | Failures stay complete, and the path of the full report is given. |

Not part of this: correct cost counting for OpenCode, a budget for each job, and fewer agent calls for small jobs. The savings have not been measured in a real run.

## Part 6: dashboard

Added on 2026-12-31. The user chose the look from drawings.

- **Look:** the user chose an Asana-like design from three drawings: colored labels, a colored icon for each agent, and compact cards. A ring before the title shows how far a job is, and its color who has to act. Status is colored text, so that it does not look like a label. Cards show only labels that set a job apart. It is plain CSS without a library. Earlier versions with a side menu, a full-page review, a grey shadcn look, a floating panel and a docked panel were not kept.
- **Header** in one line: project, who is working, how many jobs need the person, Board / List / Finished, search. Who is working is left out when nobody is. No side menu.
- **Board** has the columns Plan, Design, Build and Done. A stopped job stays in the column where it stopped. **List** groups jobs by who has to act: needs you, working, waiting, finished.
- **Real status:** a job is "working" only while a run holds its lock. Otherwise it is ready, or it waits for the running job.
- **Panel:** over the page, attached to the top, right and bottom edges, with the page blurred behind it. It shows status, labels, the plan or the screens, files and activity. The text box and all buttons are together at the bottom. While the person writes, only sending or cancelling is offered, so an approval cannot swallow the text.
- **Files** open as pages inside the panel, with tabs between them, the agent who wrote them, and the result at the top. Intake starts with what will be done. Data blocks are shown as lists. There is nothing to approve while a file is open. The text comes from agents, so it is always escaped, and only web links (http and https) are kept. It has one size; a click on a screen opens it in a new tab.
- **Labels** are set by ds-factory from what intake decided (type, kind of design, UI, security, high risk). Own labels are not included.
- **Runs** can be started from the dashboard. This replaces the earlier rule that it never starts agents. It needs the same token as an approval, starts `ds-factory run <job>` as its own process, and refuses a second run. "Approve and run" checks this before it saves the approval.
- Feedback is offered only when a design, or the plan of a `develop` job, is approved, because there is nothing to build before that.
- Not included: creating jobs, answering questions and notifications.

## Part 7: tokens of the designer

Added on 2026-12-31, after a study of one real run that used 7.27 million tokens in 79 steps and delivered nothing. The user approved all six parts.

- **Pictures:** Penpot's `export_shape` only shows the picture to the agent, which cannot save it. The picture is in the events of OpenCode, so ds-factory saves the last one of each board, and copies those that `notes.md` names (`- 01-desktop.png = <board id>`) into `previews/`. A picture that cannot be matched to one board is left out. In chat mode ds-factory reads the exported chat instead.
- **Penpot guide:** 3,500 characters from Penpot's manual and from the errors of the real run. It replaces the manual, which is about 11,000 tokens.
- **Short conversations:** OpenCode has a `steps` option for an agent. At 20 steps it blocks all tools and asks for a summary, which becomes the progress note. Reaching the limit is not a failed attempt. Only changed notes count as finished, because a revision starts with the old ones.
- **Illustrations** are not drawn from shapes. The planner names a file or a placeholder, and the designer puts a named rectangle there.
- **Plan:** the designer gets the shared sections and its own task. Other tasks are one line each.
- **Limit:** `design.max_tokens`, 3 million by default, checked between conversations so that no work is cut off. Then the person decides. Correcting a file is allowed above the limit.
- **After a stop** the progress is kept. The log is written while the agent works, so it is there even when ds-factory itself was stopped. A usage limit of the provider stops the job at once instead of using up the second attempt.
- **Expected:** 1.2 to 1.9 million tokens for the same task, calculated from that one run. The step limit and the saving were not tried in a real run yet.
- **Not included:** Claude Code. Its output has no pictures and no steps, and its own step limit ends without a summary.

## Part 8: design quality

Added on 2026-12-31. The first real designs looked generated. The run showed why: the figure was drawn from shapes, the first idea was the only one, nobody criticized it before the person, and two of six references were opened. The user approved all four parts.

- **Pictures:** the plan has an optional list `artwork` with name, content, size and a prompt for an image generator. A file in `artwork/` of the job wins over a reference file. The person adds pictures, or the designer generates the missing ones in its first run. Generated pictures are approved together with the direction or the design. A redesign keeps them.
- **Into Penpot:** the plugin runs in a browser and reads only text. ds-factory therefore serves the pictures as base64 on 127.0.0.1 with a random address, only during the run. This was tried in Penpot by hand: 300 KB took about 4 seconds, and a call that waits for a large picture times out, so the prompt starts the upload and checks later.
- **Directions:** only for `design_kind` new or redesign, before T1. New stage `direction-review`. The directions are not a design task and are not part of the approval hashes. The picked one is in `job.json` and in the prompts of designer and critic.
- **Critic:** a run of the role `reviewer-design` without code rules. It writes `design/<task>/critique-<n>.md`. At most two corrections, which count toward the token limit of the task. A critic that fails never holds up a finished design. The last corrections are not checked again, and the person is told so.
- **References:** `## References` in `plan.md` needs a line for each picture (above 12 pictures: only the section). ds-factory checks that the picture is named, not that the note is good.
- **Icons:** `icons` in the plan names one set, or "project". Without it, the set of the project counts, else Lucide. Penpot cannot reach the icon service, so ds-factory loads the SVG files and serves them like the pictures. Tried in Penpot by hand: it ignores the size in an SVG and keeps the line weight in `resize`, so the helper sets both.
- **Effect:** `effect` in the plan is one object or null. The design shows a still version. The builder gets fixed rules for motion settings, missing WebGL, speed and readable text, and the code review checks them. ds-factory does not measure the speed itself.
- **Not tried yet:** a real run with a model. The gain in quality is expected and not measured.

## Structure

| Unit | Change |
|---|---|
| `src/commands/setup.ts`, `src/setup/answers.ts`, `src/setup/wizard.ts` | Open questions without a terminal, note about other connected tools, connected tools first |
| `src/core/roleLock.ts` (new) | Builds, writes and removes the harness rules of a role |
| `src/core/git.ts` | Snapshot by content, save as patch, restore the job worktree |
| `src/core/runRole.ts` | Uses the lock, checks the main folder, returns which kind of violation it was |
| `src/core/engine.ts` | Second attempt with the reason, steps by type, reviewers by type |
| `src/core/contracts.ts`, `src/core/approvals.ts`, `src/core/types.ts` | `type` in intake and job, code check for plans, approval check by type |
| `src/prompts.ts`, `src/core/skills.ts` | Prompts and skills by type, reason of a refused attempt |
| `src/cli.ts`, `src/commands/brief.ts`, `src/commands/actions.ts`, `src/dashboard/*` | `--type`, type in status, cards and actions |
| `src/adapters/runReport.ts`, `src/core/progress.ts`, `src/core/penpotGuide.ts` (new) | Steps, tokens and pictures of a run; progress between conversations; the Penpot guide |
| `src/core/artwork.ts`, `src/core/pictureServer.ts`, `src/core/directions.ts` (new) | Pictures of a job, how Penpot gets them, the three directions and the words about the critic |
| `README.md` | Job types, `--yes` for CI, no edits in the main folder during a run |

## Tests

Each reproduced problem becomes a test that fails first:

- `init` without a terminal writes nothing, exits with 1 and lists both connected design tools. With all flags, or with `--yes`, it writes.
- A planner that writes into the worktree gets a second attempt in a clean worktree, and the patch exists. If it does so twice, the job stops. After `retry`, no stray code is left.
- A second edit to a file that was already changed is noticed.
- A role that writes into the main folder stops the job, the file is still there, and a commit by the person during the run does not stop it.
- A plan with source code is refused. A plan with only its task list and a short snippet is accepted.
- The harness rules are removed after success, failure and timeout, and never appear in a commit.
- A `develop` job goes from plan approval to delivery without a designer run. The type from `brief --type` wins over intake. A missing type means `design`.
- Changing the type at `plan-review` plans again and clears the plan approval.
- A job file without a type still runs as a `design` job.

Two existing tests describe the old behaviour and change with it: `init without a terminal: same result as --yes` and `e2e worktree violation: ... retry resumes`.

All of these use the fake harness, so they cost nothing. After them comes one real run with OpenCode, for one `design` and one `develop` brief. It uses real models, so the user is asked first.

## Left to the builder

- Exact wording, within the rules above.
- How OpenCode writes paths outside the worktree in edit rules. The job's files are there, so a wrong pattern would refuse the role's own output. It was confirmed that OpenCode 2.2.6 loads an agent with these rules from the project folder, but not that the rules hold during a run with `--auto`. Check this in the real run. If the rules do not work, leave them out for OpenCode and rely on the checks.
- The Claude Code rules cannot be tried on the author's machine, because `claude` is not installed there. They follow its documentation.

## Order of work

1. Role checks, clean-up and second attempt. This closes the biggest problem and does not depend on the rest.
2. Harness rules.
3. Init.
4. Job types.

Each step ends with passing tests, so the work can stop after any of them.
