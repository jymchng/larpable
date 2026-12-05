# PRD 09 — implementation plan

Required by `prds/09-concurrent-agents-prd.md` §22 ("Produce an implementation plan before modifying the
architecture"). Written 2026-02-13, after the investigations §22 items 1–10 asked for.

## The acceptance criterion, quoted

> The fundamental acceptance criterion: **one foreground agent must be able to delegate multiple independent
> coding tasks, execute them concurrently in isolated Git worktrees within one shared Unkernel workspace, and
> reliably integrate their results.**

Everything below is ordered by which clause of that sentence it makes true.

## What §22 asked me to inspect, and what I found

| §22 item | Finding |
| --- | --- |
| 1–4. Existing runtime, tool registry, foreground runs, streaming | `runAgentLoop` (`src/agent/loop.ts`) is one async `while` over awaited provider turns, driven by `LLMProvider.generate` (`src/llm/types.ts`). Tools are declared with `defineTool` and collected by `toolsFor(context)` (`src/agent/tools/index.ts`), gated on capability ports. The foreground run is `createAgentSession(...).send()`, which appends to a closure-held `history` and holds one in-flight turn (`session.ts:251` throws on a concurrent `send`). Events are *output* of the loop (`AgentEvent`), never input. |
| 5. Unkernel workspace and filesystem | One `ExecutionEnvironment` per app (`src/env/execution.ts`), with `workspacePath`, `execute`, `executeArgv`, `readFile`, `writeFile`, `listFiles`. All shell work goes through it. There is **no** mechanism to create a second workspace, and §22 forbids wanting one. |
| 6. Existing git operations and worktrees | **None.** Before this work, `grep -rn worktree src/` returned an ignore-list entry, prose in `orchestration.ts` saying worktrees need a real browser, and `cancellation.ts` comments about *preserving* one. Nothing ran `git worktree add`. This was the single largest real gap behind the acceptance criterion. |
| 7. State management and persistence | `localStorage` for preferences (`larpable.preferences.v1`, `src/ui/preferences.ts`), IndexedDB for project files (`src/projects/store.ts`). Agent conversation and the task tree are **not** persisted; §6.3 says a browser tab is not durable execution, and the registry's own header says a reload loses the tree. That is accepted, not a gap. |
| 8. How Web Workers can execute the runtime | They can, but not usefully yet — see the deviation below. |
| 9. Which state belongs where | Browser: preferences, provider settings, the transcript. Orchestrator: the task tree, the concurrency gate, task→branch mapping. Unkernel: files, processes, git. Recorded below. |
| 10. Produce a plan | This document. |

## The pre-existing state, stated exactly

`orchestration.ts`, `task-registry.ts`, `worker-protocol.ts`, `cancellation.ts`, `subagent-result.ts` and
`integration.ts` totalled **2759 lines** with **189 passing tests** and, on `main`, **zero importers outside
tests**. Every one of them plans against a tree the test builds itself. That is why PRD 09 had no capability
despite a green suite: *a module plus its tests is not a call path.* Phase 1 exists to fix precisely that, and
the ordering below reflects it.

Also relevant: `.claude/worktrees/` contains ten stale worktrees (`prd-07`, `prd-08`, `prd-09`, seven
`agent-*`). `prd-09` is **107 commits behind `origin/main` with no unique commits**; its only artifacts are two
untracked files superseded by `src/agent/orchestration.ts`. The seven `agent-*` worktrees contain PRD 07
gateway and sidebar work, **no agent code at all**. So "reviving the agents in `.claude/worktrees/`" has no
content to revive: PRD 09 is built forward from `main`. This is recorded because the goal asked for a revival
and the honest answer is that there is nothing there.

## Deviations from the PRD, each stated rather than buried

### Worker hosting (§6): an injected runner, not a Web Worker

§6 wants orchestration kept off the UI thread. I run each subagent in a **`SubagentRunner`** — an injected
interface implemented by an ordinary async function that calls `runAgentLoop` — rather than inside a `Worker`.

Reasoning:
- `runAgentLoop` is already asynchronous and spends its time awaiting the provider and the guest. It does not
  block the UI thread; a Worker would add a serialisation boundary without removing an existing block.
- A Worker cannot hold the live ports `ToolContext` needs (`ExecutionEnvironment`, `BuildPort`,
  `PreviewPort`, `BrowserPort` — objects with methods and subscriptions). §6.2's own advice is to "use
  references to workspace resources", and the only practical reference across a Worker boundary is a proxy
  layer that does not exist.
- §6.3 says a Worker "does not provide durable execution", so correctness does not live there regardless.
- The runner is the *only* thing a real Worker host would have to implement (post `START`, stream `PROGRESS`,
  return a result). So this is a deferred implementation detail, not a design change, and swapping it in later
  touches one factory.

What is **not** deferred: the concurrency limit, the dependency gate, the lifecycle, cancellation
propagation, failure isolation, worktree isolation and evidence-based classification are all enforced in the
host, unchanged, whatever runs the work.

### §13.1's action list is executed two ways, and one of them is not `planCancellation`

`planCancellation` returns the §13.1 actions (`stop-agent-loop`, `cancel-tool-calls`, `terminate-processes`,
`stop-worker`, `mark-task-cancelled`) and **the host does not walk that list**; it aborts the task's
`AbortController` and closes its inbox, and the actions happen as consequences. That is not a gap, but it is not
obvious either, so the chain is recorded here:

- *stop the agent execution* — `controllers.get(id)?.abort()`; the runner sees `signal.aborted` between turns.
- *terminate processes* — each subagent gets its own `ProcessRegistry` and a `ToolContext` carrying the run's
  `signal` (`subagent-runner.ts`), and `shell.ts` passes `context.signal` into `processes.start`, whose abort
  handler runs on the same signal. So aborting the run kills the commands it started.
- *cancel tool calls* — the same signal reaches the tools that accept one (`browser_*`, `snapshot`); a tool that
  ignores it finishes its own call, which is §13.1's "where supported".
- *stop worker / mark cancelled* — `gate.finish(id, false)` and the registry's `cancelled` transition.

So `plan.actions` is a description of what the host does, used by the UI to explain a cancel, not a to-do list
the host iterates. Judging §13.1 by whether anything loops over `actions` would give the wrong answer.

### §13.4's reconciliation: what a one-task-per-invocation host owes, and what it was not doing

§13.4 asks a crashed worker's execution state to be reconciled. `recordWorkerFailure` implements this for a
*worker* that had claimed a set of tasks, and that shape does not fit here: §6 makes the host an injected
in-process runner that executes **one task per invocation**, so `assignedTaskIds` would always be a single id
and the helper's loop has nothing to iterate. That much is a genuine, documented non-fit.

What that argument quietly excused: a **dependant** of a failed task. `OrchestrationGate.finish` only finishes
*running* tasks (right — a task that never ran neither succeeded nor failed), so a task whose prerequisite failed
stayed `pending` for ever, and `settled` counts `pending` as unsettled. Measured consequence: `spawn_subagent`
awaited `settled()` for its full 120 s bound and then reported "Still running: b" about a task that had never
started. The "redundant, not broken" verdict was true of the helper and false of the behaviour.

Now: `registry.isolate` (the §13.3 seam, written and previously uncalled) names `blockedByFailure`, and
`gate.abandon(id)` marks each one failed, refusing anything that is not `pending` so a running task must still go
through the host's cancellation path. The recorded reason is "Never started: its prerequisite "a" failed, so this
task cannot run" rather than a bare failure, because the dependant did nothing wrong.

### §14.3's example line "Executed 24 tests" cannot be produced, so it is not faked

§14.3's example compression shows four lines, the last being "Executed 24 tests" — a count of *individual*
tests. Nothing in this system knows that number: the runner reports tool calls and assistant messages, and its
default test report counts **commands** (`passed`/`failed` stay 0 unless a caller parses a reporter's output).

`compressActivity` therefore prints "Read N files", "Modified N files", "Ran N commands" and, when a test
report exists, "Executed N test commands" — with the count word matching what it counts. §14.3's compression
requirement is met (grouped lines, individual events still inspectable); its *example wording* is not, because
producing it would mean inventing a test count, which is the §17.2 honesty failure in one line.

### §14.5's "approve integration" has no user control, on purpose

§14.5 lists "Approve integration" among the controls a *user* must have. The panel offers seven of the eight
(details, diffs, cancel, instructions, worktrees, branch names, results) and deliberately offers no approve
button; `tests/subagents-panel.test.tsx` asserts its absence.

The two clauses pull in opposite directions and the PRD does not say which wins. §11 says "The foreground agent
owns integration", lists a seven-step workflow (inspect → review the diff → run the tests → merge → resolve →
verify), and adds "A subagent's completion does not imply its changes are integrated". §14.5 says the user must
be able to approve integration. A panel button can satisfy §14.5 literally but not sensibly: it would have no
access to the review verdict, the test run or the conflict report that §11.1 makes it depend on, so it would
merge on the strength of a click — which is impossible to reconcile with §11's "do not automatically merge every
completed subagent".

**What is implemented instead:** the foreground agent reviews with `review_integration` (§11.1's five conflict
kinds, evidence-based) and merges with its own git tools, and the panel shows each task's branch, worktree and
integration advice so the user can see and ask for the step. The user's control over integration is therefore
the conversation, not a button — which is a real difference from what §14.5 asks for, and the reason it is
written here rather than left as an implicit reading of §11.

### Blocking `spawn_subagent`

`spawn_subagent` waits for its tasks to settle (bounded, default 120 s). §4 says the foreground agent "must
remain active while its subagents execute" and "should not unnecessarily block". The conversation is not
blocked — the foreground is inside one tool call, as it is for `build_project` — and the subagents run
concurrently with each other. What genuinely is not done: handing control back to the model mid-task so it can
do its own work in parallel. `list_subagents` exists so a bounded wait is honest rather than silently lossy.
This is the largest remaining deviation and it is stated in the module header too.

## Order of work, by acceptance-criterion clause

| # | Work | Makes true | State |
| --- | --- | --- | --- |
| 1 | `src/agent/subagent-host.ts` — the production call path | "one foreground agent must be able to delegate" | **done**, 24 tests |
| 2 | `src/agent/tools/subagents.ts` — `spawn_subagent`, `list_subagents`, gated on a port | "delegate multiple independent coding tasks" | **done**, 16 tests |
| 3 | `src/agent/worktree.ts` — allocate/validate/cleanup per §8 | "in isolated Git worktrees" | **done**, 26 tests |
| 4 | Real `SubagentRunner` calling `runAgentLoop` against the worktree root, wired in `session.ts` | "execute them concurrently" | **done**, 17 tests + session tests |
| 5 | Concurrency + delegation settings, validated on read (§7, §15) | "multiple … concurrently" under a user limit | **done**, 35 tests |
| 6 | Subagent activity panel (§14): tree, status, counts, cancel, worktree path, §14.2 detail view, §14.3 compression, §14.5 instruct | observability for all of the above | **done**, including §14.5's "inspect diffs" (fetched on demand, rendered with line numbers) |
| 7 | Integration review (§11): surface candidates, conflicts, staleness; never auto-merge | "reliably integrate their results" | **done and reachable** — the session builds the facts probe, so the tool is offered |
| 8 | Instruction delivery (§12): `SubagentHost.instruct` → a live inbox → `runAgentLoop`'s next provider turn | "the foreground agent must be able to send instructions to a running subagent" | **done**: the delivery path (host refuses when there is no live channel; one drain per turn) and the detail view's instruct field, which is wired to `host.instruct` via `App.tsx`. Subagent-initiated clarification requests are **implemented** (`ask_foreground`, answered through the same channel) — see below. |

Rows 4–7 were "in progress"/"pending" in this table for several commits after they landed; corrected
2026-12-05. Row 8 was added 2026-12-05: the previous state of this row's work was worse than "not supported"
— `instruct` returned `ok: true` while delivering nothing, because the command it built was never handed to
any runner.

The state column was reconciled again after those landings, and then once more when §14.5's diff inspection
landed. It had drifted in both directions: rows claiming work was pending that was already on `main`, and row
6 naming a branch as the home of feature work that had since been merged. **This file had also been committed
with an unresolved merge conflict in it** — two `<<<<<<<`/`>>>>>>>` blocks with different, partly true
accounts of the same state. Both sides are merged below and the markers are gone; a conflict marker in a
document that *records* state is worse than a stale sentence, because it means nobody read the file.

### §12: what the delivery path does and does not cover

Implemented: foreground → **running** subagent. The host buffers, the runner drains once per loop turn, so
an instruction is visible to the model in the next provider request and to exactly one request. The UI
control exists too: `SubagentsPanel`'s detail view sends instructions through `host.instruct`
(`src/ui/App.tsx`), and shows the host's refusal rather than reporting a delivery that did not happen.

Not implemented, stated plainly rather than implied:

- **Subagent-initiated clarification requests** are implemented, and here is how, because the mechanism is
  less obvious than the words: `ask_foreground` (offered to a subagent only when its run has an inbox that can
  answer) announces the question through the inbox, which the host records in `pendingQuestions()` and emits
  as a `question` event, and then **awaits the next instruction for that task**. The foreground sees the
  question in `list_subagents`, answers with `send_subagent_instruction`, and the answer arrives as the tool's
  result. Cancellation and shutdown end the wait with `null`, because a run parked on a question nobody will
  answer would make teardown hang. `cancellation.ts`'s `clarification-request` / `instruction-request` events
  remain *unused* by this path — the run uses the host's `question` event — so that union is a second,
  unimplemented description of the same idea rather than the thing that runs.
- **No Worker-host path.** A real Worker pool would post the `INSTRUCTION` command `instruct` already
  returns; `worker-protocol.ts` validates it. That translation is unbuilt because no Worker host exists
  (§6's deviation).
- **Five exported helpers in `cancellation.ts` have no caller anywhere in `src/`**: `recordWorkerFailure`,
  `reviewEvents`, `sendInstruction`, `requiresForegroundDecision`, `summariseEvent`. They are well-documented,
  well-argued decisions — and nothing consumes them, because the host implements the same policies directly on
  its own types.

  **Why each specifically cannot be wired without inventing a consumer** (checked one at a time, not as a
  class): `recordWorkerFailure` reconciles *a fleet* of tasks one crashed worker had claimed, and §6 makes this
  host an injected in-process runner that executes exactly one task per invocation — the argument
  (`assignedTaskIds`) has no source. `sendInstruction` is the only caller-facing half of §12 and the host's
  `instruct` already enforces the same rules on its own vocabulary, minus the sender check, because `instruct`
  has no sender parameter: a subagent cannot reach `send_subagent_instruction` at all (`subagentTools` is gated
  on `context.subagents`, which `subagent-runner.ts` sets to `null`), so the peer-to-peer refusal has no input
  to refuse. `reviewEvents`/`requiresForegroundDecision`/`summariseEvent` all take **`cancellation.ts`'s** `AgentEvent`
  (the §12 event union of `progress`/`completion`/`failure`/`blocker`/`clarification-request`/
  `instruction-request`), and **nothing in `src/` constructs one** — the run path reports `SubagentProgress`
  and the host's own `question` event instead. Beware the name: `src/agent/loop.ts` exports a *different*
  `AgentEvent` (turn/text/tool streaming, `type` not `kind`) which is used everywhere, so a grep for the
  identifier finds plenty and proves nothing. The check has to be for its member kinds, and there are zero. The precedent for the opposite outcome exists: `planCancellation` and
  `planFailureIsolation` *are* wired, through an adapter (`snapshot().map(toTaskNode)` in `task-registry.ts`),
  which is exactly the refactor the remaining five need and it changes no behaviour.

  **`decideRetry` used to be on this list and no longer is.** The host's crash path now calls it and passes the
  decision through to the `worktree-preserved` reason, which used to assert "this run must not be retried
  automatically" as prose with nothing computing it. That sentence is now produced by the module that owns the
  rule, so §13.4's retry clause holds by policy instead of by inaction.

  **They are redundant, not a hidden bug.** Measured rather than assumed: for an ordinary crash the planner
  (`decideRetry`, now called directly by the host) refuses to retry with code `non-idempotent`, and the
  host's crash path settles the task as failed. The two agree on the case that matters. The two agree
  on the case that matters, and §13.4's "do not automatically rerun potentially non-idempotent operations" is
  satisfied by both — by the planner's refusal and by the host's inaction. What is missing is not a decision
  but a single implementation: `cancellation.ts` was written before the host existed and its types (`TaskNode`,
  the `AgentEvent` union) are compatible with, but not the same as, the host's (`RegistryTask`,
  `SubagentProgress`). Wiring it would mean translating between two descriptions of one thing, which is a
  refactor with no behaviour change and a real risk of introducing one. Recorded here so it is a known state
  rather than an oversight.

Phases are ordered so that **concurrency and worktree isolation are validated before the UI**, as §22
requires.

## State ownership (§22 item 9)

- **Browser**: preferences (concurrency limit, delegation on/off), provider/model/key, the rendered
  transcript. Losing it loses convenience, not work.
- **Orchestrator (the host)**: the task tree, the gate's running set, which branch belongs to which task, the
  abort controllers. Authoritative for "what is running", never for "what the files say".
- **Unkernel guest**: files, processes, git refs and worktrees. Authoritative for "what actually happened" —
  which is why §10 derives status from commits and changed files rather than from a subagent's summary.
- **Not persisted anywhere**: the task tree. A reload loses it (§6.3). `reconcile` exists instead of a resume.

## Boundaries I will not cross (§22's prohibitions)

- No second agent runtime: subagents call the same `runAgentLoop` with the same `toolsFor`.
- No separate Unkernel workspaces: one guest, many git worktrees (§8).
- No separate clones: worktrees, which share the object database (§8.1).
- No shared working tree: `validateWorktreePath` refuses anything that would let two tasks share one.
- No Worker memory as source of truth: the registry is, in the browser's own memory.
- No automatic merge: `planCleanup` has no override, and `integration.ts` returns candidates and blockers for
  the foreground to act on.

## How each phase is verified

Every phase: unit tests **plus a mutation check** (revert the guard, observe the failure, restore, observe the
pass), because a green suite over an untested guard is the specific mistake this repo's evidence doc records
repeatedly. Any mutation that survives is reported in the commit message rather than glossed.

The end-to-end criterion is verified last and for real: one foreground agent, a scripted provider, three
independent tasks, three distinct worktrees inside one guest, results classified and surfaced for
integration. If that cannot be run in this environment, it will be said plainly rather than implied.
