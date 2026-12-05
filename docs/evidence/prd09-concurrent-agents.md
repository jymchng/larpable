# PRD 09 — implementation evidence

What was built, what was verified, and what remains unproven. Written 2026-02-13. Commits are on `main`;
`git log --oneline 4e56006..` is the authoritative list.

The acceptance criterion being aimed at, quoted from the PRD:

> one foreground agent must be able to delegate multiple independent coding tasks, execute them
> concurrently in isolated Git worktrees within one shared Unkernel workspace, and reliably integrate
> their results.

## The starting position, measured

Before this work, `src/agent/` held six PRD 09 modules totalling **2759 lines with 189 passing tests**
(`orchestration`, `task-registry`, `worker-protocol`, `cancellation`, `subagent-result`, `integration`).
Importers in `src/` outside that set: **none** — `orchestration.ts` was imported only by its own test,
`task-registry.ts` only by its own, `integration.ts` only by its own. Nothing constructed an orchestrator,
created a task, or ran `git worktree add`.

That is the failure this document exists to correct: *a module plus its tests is not a capability; a call
path is.* Accepting the green suite as evidence of PRD 09 would have been the mistake.

Checked specifically because the goal asked for a revival: `.claude/worktrees/prd-09` is **107 commits
behind `origin/main` with 0 unique commits** (its only artifacts, untracked `src/agents/{types,settings}.ts`,
are superseded by `src/agent/orchestration.ts`), and the seven `agent-*` worktrees contain PRD 07 gateway
and sidebar work — **no agent code**. There was nothing to revive.

## What was built

| Module | PRD | What it is |
| --- | --- | --- |
| `src/agent/worktree.ts` | §8 | Worktree allocation, path validation, cleanup that cannot delete unmerged work |
| `src/agent/subagent-host.ts` | §4, §6, §7, §9, §10, §13 | The production call path: starts work, enforces the limit and the gate, classifies results |
| `src/agent/tools/subagents.ts` | §4 | `spawn_subagent`, `list_subagents`, gated on a port |
| `src/agent/tools/integration.ts` | §11 | `review_integration` — a review, with no merge path at all |
| `src/ui/subagent-view.ts` | §14 | The pane's pure view model |
| `src/ui/subagents-panel.tsx` | §14 | The pane |
| `docs/prd09-implementation-plan.md` | §22 | The plan the PRD requires before architecture changes |

## Verification: what each claim rests on

### Tests, and how they were checked

Every phase was **mutation-checked**: revert the guard, observe the named test fail, restore, observe it
pass. A guard whose removal no test notices is not guarded, and this repository's evidence document records
that mistake repeatedly, so the mutation is the unit of proof here, not the green suite.

Counts (`vitest run`, per file):

| Suite | Tests | Mutations run | Caught |
| --- | --- | --- | --- |
| `worktree.test.ts` | 26 | 9 | 9 |
| `subagent-host.test.ts` | 24 | 12 | 11 (+1 defended elsewhere, below) |
| `subagent-tools.test.ts` | 16 | — | — |
| `integration-review.test.ts` | 9 | 5 | 5 |
| `subagent-view.test.ts` | 19 | 8 | 8 |
| `subagents-panel.test.tsx` | 17 | 8 | 8 |
| `prd09-end-to-end.test.ts` | 5 | — | (integration of the above) |

**306 tests pass** across the 13 PRD 09 and runtime suites; `tsc -p tsconfig.json --noEmit` exits 0.

**And the whole repository is green with all eight phases landed**, which is the check that PRD 09 did not
subtly break anything else: on the landing branch at `43f0f0d`,

```
Test Files  261 passed | 7 skipped (268)
     Tests  4439 passed | 8 skipped (4447)   exit 0   4m37s
```

For comparison, the same suite on `main` before this work was 4323 passed / 8 skipped — so PRD 09 adds 116
tests and removes none.

### The one mutation that survives, and why it is not a hole

Deleting the host's own `controller.signal.aborted` check still reports a cancelled task as `cancelled`,
because `task-registry.ts` independently refuses to move a terminal task to `completed` (§5.1). Two layers;
the test pins the observable requirement and would fail if *either* regressed. Recorded rather than quietly
counted as caught.

### Mistakes in my own tests, found by the sweep

Three tests were green for the wrong reason. Each is now fixed, and each is worth recording because the
same shape will recur:

1. **A negative assertion that could not fail.** `expect(runner.runs).toEqual([])` passed even with the
   host's early `return` deleted, because the check ran before the run body resumed — "no runs yet" and
   "never runs" were indistinguishable. Replaced with the per-run invariant *if it ran, it had a worktree*.
2. **A probe that threw inside the code path it measured.** Reading `event.worktree.path` threw when the
   worktree was absent; the host's own catch swallowed it; the probe recorded nothing and the assertion
   passed on exactly the state it was meant to reject. Probes must record, never mutate or throw.
3. **A mutation that silently failed to apply.** Several `python3` replacements used a pattern that did not
   exist, so the suite ran unmutated and printed "no tests" or a green result. Every mutation now asserts
   its pattern was found before running.

### The end-to-end test earned its keep

`tests/prd09-end-to-end.test.ts` drives a real `createSubagentHost` and the real `spawn_subagent` tool,
faking only the model and the guest. It found two real bugs that every unit test had missed:

1. **Branch names embedded the whole instruction text** — `agent/auth-add-authentication-implement-a-login-form-with-tests`.
   §8.2 wants a readable `agent/<id>-<slug>`. Fixed with an optional `slug` on `TaskSpec`, which
   `spawn_subagent` takes from the task title.
2. **Failed tasks vanished from the integration review.** `review_integration` filtered the tree to tasks
   *with* a result, so a task that failed before producing one disappeared from the one place it should be
   reported — §16's silently lost work. Such tasks are now listed as "ended without a result".

That is the argument for an end-to-end test in one sentence: two defects, both invisible to 134 green unit
tests, both in the join.

## What is proven, and what is not

**Proven** (by the tests above): the orchestration. Delegation through the tool, the workspace-wide limit,
the dependency gate and its blocking, concurrent execution, one distinct worktree per task with a
deterministic branch, cancellation propagating to children without stopping siblings, failure isolation,
evidence-based classification (a run with no commits and no changed files is `failed` however its summary
reads), worktree preservation over deletion, and an integration review that reports branches, conflicts and
held results without merging anything.

**Not proven, stated plainly:**

- **No browser, no Unkernel guest, no real model.** The git port answers like a repository; no file is
  actually written. This proves the orchestration is correct and joined together. It does **not** prove a
  guest can host it. That needs a browser run against the built app, which is the next verification step
  and is not claimed here.
- ~~**`review_integration` is not offered.**~~ **Fixed since this section was written.** The session now
  builds an integration port (`environmentIntegrationProbe`), so the tool is in a real session's tool set —
  pinned by `tests/review-integration-offered.test.ts`. Its probe is still exercised only through a fake
  `GitPort`, never against a real repository.
- **Concurrency is not measured under real I/O.** The tests overlap runs with a 5 ms delay. A real
  subagent's overlap depends on the provider and the guest, which nothing here exercises.
- **§6 worker hosting is deferred.** Work runs in an injected `SubagentRunner`, not a Web Worker; the
  reasoning is in `docs/prd09-implementation-plan.md` and in the host's header. A real Worker host would
  implement the same interface, so it is a drop-in — but it is not done.
- **`spawn_subagent` blocks.** The conversation is not blocked and the subagents run concurrently with each
  other, but control is not handed back to the model mid-task. `list_subagents` exists so a bounded wait is
  honest rather than silently lossy.
- ~~**The pane is not wired into the app shell.**~~ **Fixed since this section was written.** The panel is
  the **Agents** inspector tab, fed by `useAgentChat` from the host the session built (`subagentTree`,
  `subagentWorktrees`, `subagentCounts`), and it re-reads on each change the host reports. What is still true:
  the panel's behaviour is proved by tests, not by a browser run.

## The honest summary

Eight of PRD 09's phases are implemented, tested, mutation-checked and on `main`. The remaining work is the
last mile of the acceptance criterion — running it in a real browser against a real guest — plus the three
deviations listed above. The orchestration is no longer a library with green tests and no caller: there is
a tool the model can call, a host that starts work, worktrees for isolation, and a review that refuses to
merge. Whether that survives contact with a real guest is the question this document does not answer, and
answering it is the next step rather than a claim.

## Full-suite run after the pane and the integration port landed (2026-12-05)

On `main` at `6a22ef0`, in the `.sxh-worktrees/prd09-land` worktree with `NODE_OPTIONS="--localstorage-file=…"`:

```
 Test Files  267 passed | 7 skipped (274)
      Tests  4524 passed | 8 skipped (4532)
   Duration  429.51s
exit code 0
```

Before this PRD's work the same suite reported 4323 passed / 8 skipped. The delta is +201 tests, none
removed. The 8 skips and the 7 skipped files are pre-existing and unrelated (they need a real provider or a
browser).

The one piece of stderr in that run is a CodeMirror `getClientRects is not a function` trace from
`tests/explorer/explorer-editor-reconfigure.test.tsx`. That test **passes**: jsdom has no layout, so
CodeMirror throws while measuring and the component recovers. It is noise from a pre-existing test, not a
failure, and not this PRD's.

### What this run does and does not mean

It means the 200 new tests and everything they touch pass together, in one process, with no ordering
surprises. It does **not** mean PRD 09 works in a real guest: every one of those tests uses a fake git port,
a `FakeEnvironment`, or a scripted runner. The gap this document opens with — "no browser, no Unkernel
guest, no real model" — is unchanged by a green suite.

## Two §14 gaps and one §12 lie, found by auditing the PRD against the code (2026-12-05)

Reading `prds/09-concurrent-agents-prd.md` clause by clause against what is actually implemented — rather
than against the phase table, which said "done" — turned up three things. Recorded because the phase table
was the reason they were invisible.

> **Superseded 2026-12-05** by the section further down ("§14.2, §14.3 and §14.5's instruct control,
> closed 2026-12-05"). The two §14 paragraphs below describe the state *before* that change, and the §12
> paragraph's finding is still true — `instruct` builds a command nothing delivers.

**§14.2 Agent Details is partially implemented.** _(before the 2026-12-05 change)_ The requirement lists ten fields per subagent: task
description, status, progress, tool calls, current activity, working directory, branch, changed files, test
results, final result. The panel shows status, branch, worktree path, a progress *count*, changed files,
the summary and the reasons. Missing: the task description (the registry has it in `prompt`, the view model
drops it), the individual progress messages (only a count and the last message are kept), tool calls, and
the test report (`SubagentResult.tests` has `executed`/`passed`/`failed` and the view model discards it).

**§14.3 Activity Compression is not implemented at all.** No grouping exists; `steps` is a number.

**§12's instruction delivery is a lie in the API.** `host.instruct()` returns `{ ok: true, command }` after
checking the task is running — and **nothing delivers the command**. `runAgentLoop` has no inbound seam, and
`SubagentRunner.run` never receives one. So `instruct` reports success while the instruction is dropped.
That is worse than an unimplemented feature, because a caller cannot tell the difference. Two things are
being done about it: `instruct` must not claim success it cannot deliver, and the loop needs a real seam
before the claim can be restored.

Also in the audit: `InstruseOutcome` — a typo in an exported type of the host's public API (`instruct`'s
return type), misspelled in both the definition and the single use. Fixed.

## §8.5/§8.6: a fresh worktree cannot run tests, so no subagent can report test evidence

`src/agent/worktree.ts` creates a worktree with `git worktree add -b <branch> <path> <baseRef>` and nothing
else. Git copies tracked files and nothing else, so the new worktree has **no `node_modules`** — and this
repo cannot run its tests without one. (Every manual worktree in this repository symlinks `node_modules`
before anything works; that is not a convenience, it is the difference between running and not running.)

The consequence is structural rather than incidental:

- `testsFrom` in `subagent-runner.ts` derives counts from `execute_command` calls the subagent actually made.
  In a fresh worktree those calls fail with a missing module, so the report is `passed: 0, failed: 0` plus a
  finding, and `classifyResult` returns `partial`.
- `partial` is honest — it does not claim a pass — but it means **every delegated task is incapable of
  producing test evidence**. §8.6 requires "Report tests executed"; §11 wants to decide what to integrate
  partly on that evidence. Without it, "reliably integrate their results" rests on the subagent's own summary.

Two failure modes §8.5 names are also live and unhandled: subagents have `execute_command`, so several of
them can run an install concurrently, and only §8.5's "use repository-specific locking or isolated dependency
directories" prevents the corruption it warns about. Nothing in the worktree code does either.

So §8.5 is not implemented and §8.6's test-report clause cannot be satisfied in a real repository. Being
fixed by provisioning shareable dependency directories into a new worktree with an explicit, argued safety
story — and by reporting, not hiding, the case where linking fails.

## The unwired-module count, measured (2026-12-05)

PRD 09's original failure was six modules with 189 passing tests and zero importers. This audit asks the same
question of what is on `main` now, export by export, with a positive control so "zero callers" is not just a
broken grep:

```
$ for f in <export>; do grep -rn "$f" src/ | grep -v cancellation.ts | wc -l; done
recordWorkerFailure:         0
decideRetry:                 0
reviewEvents:                0
sendInstruction:             0
requiresForegroundDecision:  0
summariseEvent:              0
planFailureIsolation:        2
positive control — planCancellation: 5
```

`planCancellation`'s 5 callers are the control: the command finds callers when there are callers. So those
six really are unreachable from `src/`.

What that means clause by clause:

- **§13.4 (worker failure) is not implemented in the call path.** `recordWorkerFailure` exists, is tested, and
  nothing calls it. The host's own behaviour when a runner throws is to settle the task failed — it does not
  mark a worker state, and it does not reconcile. Worse, the throw path `return`s *before* the worktree block,
  so a crashed run's worktree is not preserved through `planCleanup` and no `worktree-preserved` event is
  emitted. Git leaves the directory on disk, so nothing is destroyed — but the reason is never recorded, which
  is exactly what `planCleanup`'s own comment says it exists to avoid.
- **§13.4's retry policy is not implemented, in the safe direction.** `decideRetry` has no caller, and nothing
  retries automatically. "Retries must be explicit or governed by a safe retry policy" is satisfied by *not
  retrying*, so this is a feature gap rather than a violation — but it is unwired code, and should either be
  used or removed rather than kept as a second source of truth for a decision nobody makes.
- **§12's instruction delivery has two implementations and neither worked.** `sendInstruction` in
  `cancellation.ts` (unwired) and `host.instruct` (wired, but drops the instruction — see above).
- **§12's "requests for clarification" is partly covered by accident.** `requiresForegroundDecision` and
  `reviewEvents` are unwired, but `classifyResult` does produce a `needs-intervention` status, so a subagent's
  blockers do reach the parent's result. What is missing is the UI/foreground path that *notices* a
  clarification is being asked for rather than merely reading blockers as text.

This is the same shape of bug the PRD's own diagnosis recorded: correct, tested, unreachable. Recorded here
rather than fixed in one pass because each item needs its own decision about whether the module or the call
path is wrong.

<<<<<<< HEAD
## §12 instruction delivery: fixed 2026-12-05, with what is still missing

The paragraph above recorded that `host.instruct` "is wired, but drops the instruction". That was measured
by reading the code; the fix is measured by running it. What changed:

- `SubagentHost.instruct` no longer returns `ok: true` on the strength of the task being running. It
  returns `ok: true` only after queueing the text into a **live** inbox, and the inbox is live only once
  the runner itself called `openInstructions()`. A runner that never opens one (an older double, a Worker
  host without an `INSTRUCTION` handler) makes `instruct` refuse with
  `Task "…" is running, but its runner has not opened an instruction channel, so the instruction was not
  delivered.`
- `runAgentLoop` gained one optional seam, `drainInstructions`, called once at the top of every iteration.
  Omitted (the default, and every caller in `src/` except the subagent runner), the loop is unchanged —
  `tests/agent-loop.test.ts` asserts the transcript and every provider request are equal with the option
  absent and with an empty drain.
- `createLoopSubagentRunner` opens the channel before its first `await`, forwards what it drains to
  `report` as `Instruction from the foreground agent: …` (bounded to `MAX_EVENT_TEXT` so the registry does
  not refuse an over-long note about a delivery that worked), and hands the text to the loop.

What is *not* fixed and is not implied by the above:

- **No UI caller of `instruct`.** `grep -rn '\.instruct(' src/` finds only the host's own definition. §14.5's
  instruct control in the detail view is still unbuilt, so a user cannot send an instruction yet.
- **Subagent-initiated clarification requests are still unimplemented.** The vocabulary exists in
  `cancellation.ts` (`instruction-request`) and nothing emits it. A subagent that needs a decision must put
  its question in its final summary and end the run; it cannot ask mid-run and wait. This is a real gap in
  §12, not a design choice: §12's ban on peer-to-peer messaging removes the alternative, and the missing
  piece is a channel *into* a running loop's turn, which is a larger change than this one (the loop's turn
  is a provider request, and "waiting for a human" has to be a stop reason the host understands).
- **Nothing has been verified in a browser or against the Unkernel guest.** Every claim above is from
  vitest over an injected provider and `FakeEnvironment`.

### Mutation table (each mutation applied alone, suite re-run, file restored and hash-checked)

| # | Guard removed / broken | Tests | Result |
| --- | --- | --- | --- |
| M1 | the loop never calls `drainInstructions` | `agent-loop` | killed (4 fail) |
| M2 | drained text is discarded instead of appended | `agent-loop` | killed (4) |
| M3 | an extra copy of the instruction is appended | `agent-loop` | killed (1) |
| M4 | a blank instruction is appended | `agent-loop` | killed (1) |
| M5 | the drain runs *after* the turn instead of before | `agent-loop` | killed (4) |
| M6 | no merge into a trailing user message (two user turns) | `agent-loop` | killed (1) |
| M7 | the instruction is not scrubbed of secrets | `agent-loop` | killed (1) |
| M8 | a non-string instruction is accepted | `agent-loop` | killed (1) |
| M9 | only the first turn pulls | `agent-loop` | killed (2) |
| M10 | `instruct` succeeds with no live channel | `subagent-host` | killed (1) |
| M11 | the inbox reports live before the runner opens it | `subagent-host` | killed (1) |
| M12 | `drain` returns without clearing the queue | `subagent-host` | killed (1) |
| M13 | an empty instruction is queued | `subagent-host` | killed (1) |
| M14 | a cancelled-but-unwound task is instructable | `subagent-host` | killed (1) |
| M15 | the unknown-task reason changes | `subagent-host` | killed (1) |
| M16 | the host reports success but does not queue | `subagent-host` | killed (1) |
| M17 | the runner never opens the channel | `subagent-runner` | killed (3) |
| M18 | the runner discards what it drains | `subagent-runner` | killed (2) |
| M19 | no progress note when an instruction arrives | `subagent-runner` | killed (2) |
| M20 | the progress note is not bounded | `subagent-runner` | killed (1) |

Two notes on honesty here:

1. **One guard was deleted because it could not be shown to matter.** An `Inbox.close()` (so that a drain
   after the task settled yielded nothing) survived every mutation — the host deletes the inbox in the run's
   `finally`, and by then the runner has returned, so no reachable path drains a closed inbox. Rather than
   leave a guard whose test cannot fail, it was removed and the reason is in the code.
2. **M14 survived the first sweep.** `instruct` originally checked only for a controller; a task cancelled
   while its runner is still unwinding keeps its controller, so that check alone let an instruction be
   queued into a dead run — the same silent-drop defect one state further on. The test that kills it
   (`refuses a cancelled task whose run has not yet unwound`) was written *because* the mutation survived.
=======
## §14.2, §14.3 and §14.5's instruct control, closed 2026-12-05

Branch `feat/prd09-details-instruct`, off `origin/main` at `783a37f`. It changes five source files and five
test files, adds 39 tests, and is **one requirement short of §14.5** — the rest is listed below, measured.

### The gap that had to be closed first: nothing recorded the events

`task-registry.ts` uses `PROGRESS`/`TOOL_CALL` events to set a status and then **drops them**. `task.result`
holds the outcome; it holds no history. So "Read 8 files" could not be derived by any later reader from the
tree, and the previous panel's `progress` prop had no producer in `src/` at all — `use-agent-chat` never
passed it, so `steps` was always 0 in the app. That is why the fix starts at the host:

- `SubagentHost.activity(): ReadonlyMap<string, SubagentActivityRecord>` — every entry the runner reported,
  per task, in arrival order. Copy-on-read (map **and** per-task array), following `branches()`/`worktrees()`.
- Capped at `MAX_ACTIVITY_PER_TASK` (500) with the number discarded reported as `dropped`, never silently
  lost, because a count that is quietly a floor is the understatement this pane exists to avoid.
- It is **not** cleared at settle: the detail view is opened *after* a task finishes, and a history cleared
  at settle would be empty exactly when asked for.

### What the real progress messages are — and therefore what §14.3 can honestly count

`createLoopSubagentRunner`'s `forward` reports exactly two things:

| Report | When | Payload |
| --- | --- | --- |
| `{ kind: "message" }` | once per **assistant turn** (not per streamed delta — `forward` listens to `assistant`, not `text`) | the turn's text |
| `{ kind: "tool" }` | once per **tool call** | the tool's `name` + `summariseToolCall`'s identifying argument |

There is no per-file event, no per-test event, and no typed read/write vocabulary. **The tool name is the
only reliable classification signal**, so `compressActivity` groups on it. Subagent tools are
`SUBAGENT_TOOL_NAMES` in `subagent-runner.ts` (an allow-list of 12), so the mapping is exhaustive rather
than guessed:

| Tool(s) | Group | §14.3 line |
| --- | --- | --- |
| `read_file` | read | `Read 8 files` |
| `write_file`, `edit_file`, `delete_file` | modified | `Modified 4 files` |
| `execute_command` | commands | `Ran 3 commands` |
| any name the map does not know | its own group | `fetch_url ×1` |

A tool added to the allow-list later is therefore **counted and named**, never dropped and never folded into
"other".

**§14.3's "Executed 24 tests" is not shown, and this is deliberate.** That number does not exist here: the
runner reports test *commands* (`testsFrom` matches a command string), and its default
`SubagentTestReport` has `passed: 0, failed: 0` because it parses no reporter — `describeTestEvidence` says
so in as many words. So the summary says `Executed 1 test command`, from `tests.executed`, and no line ever
ends in "N tests". A test asserts the forbidden shape directly (`/Executed \d+ tests?$/` must not match, with
a positive control proving the regex is not dead).

**Every count is a count of calls, not of distinct things.** `Read 2 files` for two `read_file` calls on the
same path is correct and is what the detail list disambiguates; this is stated in the code and has its own
test rather than being left for a reader to trip over.

### §14.2 fields

| Field | Status |
| --- | --- |
| Task description | **now** — `row.description` = `task.prompt`, whole (the row title is the bounded first line) |
| Status | already |
| Progress | **now** — every entry in `row.activity`; the compressed counts above it |
| Tool calls | **now** — `row.toolCalls` counted from real entries, listed one per line |
| Current activity | **now** — `row.currentActivity`, **null for a settled task** (history is not "now") |
| Working directory | **now** — `row.worktree.path`, and an explicit "no worktree" sentence when there is none |
| Branch | already in the row; now also in the details |
| Changed files | **now** whole list in the details (the row keeps the first three) |
| Test results | **now** — `row.tests` = `{executed, passed, failed}`, or null before a result; "No test command was run." is kept distinct from "0 passed" |
| Final result | already (`summary`, `reasons`) |

### §14.5 controls

| Control | Status |
| --- | --- |
| Inspect subagents | yes (the panel) |
| Inspect diffs | **NO** — see below |
| Cancel | already |
| Send instructions | **now** — optional `onInstruct`, wired in `App` beside `onCancel` |
| View worktrees | yes (path per task) |
| View branch names | yes |
| Inspect results | yes |
| Approve integration | **deliberately absent** — no merge/approve button; a test asserts `/merge\|approve\|integrate/i` appears nowhere in the rendered panel |

**Inspect diffs is still missing, and it is a separate item from changed files.** Nothing in `src/` renders a
diff for a task's branch: the host records `changedFiles` and `branches()`, and `review_integration` gets
`facts` through an injected probe, but there is no UI that shows a hunk. Adding one means a git-diff read per
branch through the guest (`git diff <base>..<branch>` after `git worktree add`), which is a second git path
this change did not take.

### The instruct control does not claim delivery, because there is still no delivery

`host.instruct()` checks the task is running and returns `{ ok: true, command: instructionCommand(...) }`. No
consumer exists: `grep` finds `instructionCommand` called only from `instruct`, `runAgentLoop` has no inbound
message seam, and `SubagentRunner.run` receives no channel. This is the §12 gap recorded earlier in this
document ("§12's instruction delivery is a lie in the API") and **it is not fixed here** — fixing it needs a
queue in the runner and a seam in the loop, not a panel.

So the panel does what it can and no more: the control is offered only when a host exists, the host's refusal
is displayed verbatim (`Task "a" is not running (status: completed).`) with the text kept so the user can act,
and an *acceptance* shows the caller's notice instead of "sent". `App.tsx` supplies
`"Accepted into the task's channel. Nothing delivers it to a running loop yet (§12)."` A mutation that
replaces that notice with "Instruction sent to the subagent." is killed by the wiring test.

### Mutation table

37 mutations in the first pass and 7 in a second pass after the feedback shape changed. A mutation counts as
killed only when the pattern matched **exactly once** (the harness refused and reported PATTERN-MISS when it
did not, rather than calling that a survivor) and the named test failed with a real assertion message. Every
file was restored and byte-compared afterwards.

| Mutation | Killed by |
| --- | --- |
| `description` falls back to the bounded title | whole task description |
| `activity` emptied | keeps every activity entry |
| `toolCalls` counts messages too | counts tool calls from real entries |
| `currentActivity` shown for a settled task | names the current activity only while running |
| `tests` field dropped | exposes the test report's own numbers |
| `activityDropped` forced to 0 | reports how many earlier entries |
| `edit_file` not a modification | counts write_file/edit_file/delete_file |
| unknown tool folded into `other` | names a tool it does not know |
| group order = arrival order | orders the known groups as §14.3 |
| zero counts rendered as lines | returns no groups for no activity |
| per-test count invented | never claims a per-test count |
| test line inferred from a command with no report | omits the test line when no result |
| `compressed.dropped` forced to 0 | reports how many earlier entries |
| singular noun always plural | uses the singular |
| details always rendered | starts collapsed / toggle opens and closes |
| `aria-expanded` always true | same |
| toggle never closes | same |
| activity block never rendered | shows the grouped counts |
| dropped notice hidden | says how many earlier events |
| refusal swallowed after a send | shows the host's refusal reason |
| blank instruction sent | does not send a blank instruction |
| throwing caller swallowed | reports a throwing caller |
| instruct offered with no caller | offers the control only when the caller can send |
| "none ran" collapsed into "none failed" | distinguishes no test command ran |
| current activity rendered from `activity.length` | shows the current activity while running |
| worktree absence left blank | says a task has no worktree |
| **merge button added** | offers no approve or merge control |
| tool events not recorded | host keeps every entry |
| message events not recorded | host keeps every entry |
| activity cap off by one | caps a task's list |
| dropped counter never incremented | caps a task's list |
| `activity()` hands out the live map | hands out a copy |
| `activity()` copies the map but not the list | hands out a copy |
| `App` drops the `activity` prop | builds an agents body |
| `App` inverts the `onInstruct` guard | wires onInstruct |
| `App` swallows the refusal | wires onInstruct |
| hook returns an always-empty activity map | exposes the host the session built |
| acceptance notice dropped by the panel | caller's notice on success |
| notice shown on a refusal too | refusal, not a notice |
| `App` reports a refusal as ok | wires onInstruct |
| `App` drops the delivery notice | wires onInstruct |
| `App` claims delivery ("Instruction sent…") | wires onInstruct |

**Survivors, and what they cost:**

1. **`current activity shown for any status`** survived the first pass. The test's settled case had *no*
   activity, so "hidden because it finished" and "hidden because there was nothing" were indistinguishable.
   Fixed by supplying activity to the settled task and asserting both that the events are present and that
   no current-activity line is. Now killed.
2. **`test report dropped`** first reported PATTERN-MISS (the pattern occurred twice — once inside the
   compression options, once as the row field). The harness refused rather than mislabelling it; the mutation
   was re-pointed with more context and killed.
3. **`refusal shown as an acceptance`** (second pass) "survived" against a `-t` filter that selected only the
   notice test. Re-run against the whole file by hand, it fails **two** tests. Recorded as killed, and the
   harness's `-t` narrowing is the reason it looked alive.

### Not verified

- No browser, no Unkernel guest, no real model: every claim here is through a scripted runner, a fake git
  port or jsdom. Unchanged from the rest of this document.
- The panel's own render is tested in jsdom; the layout (an expanded row in a narrow inspector column) is
  not measured.
>>>>>>> 19a92ef (feat(agents): the §14.2 detail view, §14.3 compression and §14.5 instruct (PRD 09))
