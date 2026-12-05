/**
 * The subagent host: the call path that turns PRD 09's decision modules into a capability (§4, §5, §6, §9, §10).
 *
 * ## The gap this closes
 *
 * `task-registry.ts` says it outright: *"There is no worker host here … a task can be created, queued,
 * cancelled and reported on, but the registry cannot make one run."* `worker-protocol.ts` says the same of
 * itself: *"Constructing an actual `Worker` and running an agent loop inside it is the caller's job."*
 * Nothing was that caller. Between them, `orchestration.ts`, `task-registry.ts` and `worker-protocol.ts`
 * had **zero importers in `src/`** — 2759 lines of validated planning behind a gap that no test could see,
 * because every unit test plans against a tree it constructs itself.
 *
 * So this module is deliberately small and deliberately impure: it owns the one thing the planners cannot,
 * which is *starting work*. It assembles them in the order the PRD requires and does nothing else.
 *
 * ## What actually runs the work
 *
 * Not a Web Worker — a *runner* supplied by the caller. That is a considered deviation from §6, and it is
 * stated here rather than buried:
 *
 * - §6 exists so that "orchestration and streaming logic" do not block the UI thread. A `runAgentLoop` call
 *   is already asynchronous and spends its time awaiting the provider and the guest, so the UI thread is
 *   not blocked by it; a Worker would add a serialisation boundary and a second copy of the tool context
 *   (which holds live ports: the environment, the preview controller, the build manager) for no gain.
 * - A Worker cannot hold those ports. §6.2 itself warns to "use references to workspace resources", and the
 *   only practical reference is the caller's own object — which is what `SubagentRunner` is.
 * - §6.3 is explicit that a Worker "does not provide durable execution", so it is not where correctness
 *   lives. The registry is the source of truth either way.
 *
 * The runner is injected, so a genuine Worker host can be dropped in later without touching this module:
 * `run` is the only thing a Worker would have to implement (post `START`, stream `PROGRESS`, return a
 * result). What is *not* deferred is the concurrency limit, the dependency gate, the lifecycle, cancellation
 * propagation, failure isolation and result classification — all of which are enforced here, unchanged,
 * whatever runs the work.
 *
 * ## The rules it enforces, in the order it enforces them
 *
 * 1. **Dependencies are validated before anything is added** (§9). An unsound graph adds nothing — half a
 *    graph is worse than none, because the tasks that landed would run with prerequisites that do not exist.
 * 2. **The workspace-wide limit is never exceeded** (§7). One gate for the whole tree, not one per parent.
 * 3. **A queued task is not a running task.** `fill()` is called after every settle, so a freed slot is
 *    reused in insertion order (§7) rather than by a timer.
 * 4. **A failed prerequisite blocks its dependants** and is reported, never silently skipped (§9).
 * 5. **One failure does not stop the others** (§13.3). `isolate` computes which tasks are affected; the rest
 *    keep running.
 * 6. **Every result is classified from evidence, never from the subagent's prose** (§10). A loop that ends
 *    normally with no commits and no changed files is a `failed` result, because "it said it finished" is not
 *    evidence of anything.
 * 7. **The worktree is allocated before the run and preserved after it** (§8.1, §8.3, §13.1). Allocation
 *    failure fails the *task*, not the orchestration: the other agents must keep working.
 *
 * ## The one deliberate deviation: no git means no isolation, and it is said out loud
 *
 * Rule 7 above is a refusal, and a refusal is right for a *bad* allocation. It is wrong for an *absent
 * environment*: the shipped Unkernel Debian image has no `git` binary and nothing `git init`s `/workspace`
 * (measured in `docs/evidence/prd09-agents-panel.md` §8 defect 2). Under rule 7 as written, every delegated
 * task in that guest settled FAILED and delegation — the whole feature — did not work at all.
 *
 * The user's decision (2026-12-05) was **degrade honestly instead**: when, and only when, the refusal means
 * "there is no git or no repository *here*" (`isMissingRepository`), the task runs anyway with `worktree:
 * null` — the same thing a caller gets by passing `worktrees: null` deliberately — and the result carries a
 * finding that says, in the parent's own reading matter, that the work was **not** isolated, that its changes
 * are inseparable from the parent's, that §8 could not be honoured, and that `review_integration` cannot list
 * it as an integration candidate because there is no branch.
 *
 * Three things are deliberately *not* done:
 *
 * - It never happens for a different reason. `invalid-branch`, `invalid-path` and `git-failed` (git ran and
 *   refused, e.g. the path already exists) still fail the task exactly as before. Degrading on those would
 *   turn a bug — a branch the caller asked for twice, or a real git defect — into a silent loss of isolation,
 *   which is worse than the failure.
 * - It is never silent. The finding is unconditional when degrading, it is emitted as a `HostEvent`, and a
 *   test asserts it appears exactly once.
 * - It is not a retry loop. The condition is measured once per allocation and re-measured for the next task,
 *   because a guest can install git mid-session.
 *
 * The cost is stated rather than hidden: with no repository there are no commits and no `git status`, so the
 * runner cannot report changed files from git, and `classifyResult` sees an empty result. A degraded task
 * therefore tends to be classified `failed` even when the subagent did write files. The finding says so; the
 * parent must inspect the shared tree itself. That is the honest ceiling of this degradation, not a claim
 * that it is as good as an isolated run.
 */

import { OrchestrationGate, describeDependencyProblems, type OrchestrationTask } from "@/agent/orchestration";
import { createTaskRegistry, type RegistryTask, type TaskRegistry, type TaskSpec } from "@/agent/task-registry";
import { classifyResult, describeResult, type SubagentResult, type SubagentTestReport } from "@/agent/subagent-result";
import { decideRetry, type RetryDecision } from "@/agent/cancellation";
import { instructionCommand, startCommand, type WorkerCommand } from "@/agent/worker-protocol";
import { allocateWorktree, isMissingRepository, planCleanup, type GitPort, type ProvisionPort, type WorktreePlan } from "@/agent/worktree";

/**
 * The receiving end of §12's foreground → running-subagent channel.
 *
 * A **pull**, not a callback: the host buffers, the runner takes. `drain()` returns everything queued since
 * the last call and *removes* it, which is the only property that matters here — an instruction delivered
 * twice is worse than one delivered late, because a model that reads "also add tests" on every turn will
 * keep redoing the tests. A push callback would put the "have I already acted on this?" bookkeeping in every
 * runner; a drain makes the correct implementation the obvious one.
 */
export interface InstructionInbox {
  /** Take every instruction queued since the last drain. What is returned is no longer queued. */
  drain(): readonly string[];
  /**
   * Announce a question to the host (§12), so it reaches `pendingQuestion()` and the foreground's next
   * `list_subagents`. Returns a function to call when the question is answered or abandoned.
   *
   * The host installs this; a runner calls it from the tool that asks. Optional on the type for the same
   * reason as `ask` — a host that only implements `drain` simply has no question surface.
   */
  announceQuestion?: (question: string) => () => void;
  /**
   * Ask the foreground a question and **wait** for its answer (§12 "Requests for clarification").
   *
   * The answer is the next instruction sent to this task. There is no separate answer channel on purpose: §12
   * makes the orchestrator the authoritative channel, and a second path for "answers" would be a second thing
   * to get wrong — the foreground already sends instructions, and an answer is one.
   *
   * Resolves with `null` when the question cannot be answered and waiting would be a deadlock: the run was
   * cancelled, the host shut down, or `timeoutMs` passed. **A `null` is not "no answer yet"** — it is "nobody
   * is going to answer", and a caller must carry on or fail rather than wait again. The alternative (resolving
   * only on an answer) is how a subagent hangs for ever while the UI says "waiting".
   *
   * Optional on the type because a Worker host or a test double may implement `drain` alone; a runner then
   * falls back to ending its run with the question in its summary, which is what it did before this existed.
   */
  ask?: (question: string, options?: { signal?: AbortSignal; timeoutMs?: number }) => Promise<string | null>;
}

/**
 * What a runner must do: execute one subagent task and return its result.
 *
 * `report` is the only way progress reaches the parent (§12: the orchestrator is the authoritative
 * channel). A runner that reports nothing still works — it simply produces a task that goes from running to
 * settled with no visible steps, which is honest.
 */
export interface SubagentRunner {
  run(input: {
    /**
     * The task, including its worktree.
     *
     * `worktree` is on the task as well as on the input, and that duplication is deliberate: the task is
     * what a Worker host would serialise for `START`, so it is the value a runner should read when it needs
     * to know where to work. The separate `worktree` field is the same value, kept for callers that only
     * care about isolation.
     */
    task: SubagentTask;
    /** Where to work. Null when the caller chose not to isolate (a test, or a non-git workspace). */
    worktree: WorktreePlan | null;
    signal: AbortSignal;
    report: (event: SubagentProgress) => void;
    /**
     * Claim this run's instruction inbox (§12). Call it once, synchronously, before the first `await`.
     *
     * A handshake rather than a field, so that "can this run be instructed?" is a fact the host observes and
     * not a claim it assumes. If the runner never calls it — an older runner, a test double, a Worker host
     * that has not implemented `INSTRUCTION` — the host has no live channel for the task and `instruct`
     * **refuses** instead of buffering text nobody will ever read. That is the whole defect this seam
     * exists to remove: reporting success for an instruction that was silently dropped.
     *
     * Optional so that a runner written before §12 compiles unchanged: its `instruct` calls are refused,
     * which is the truth, rather than being reported as delivered.
     *
     * The inbox belongs to the run. The host drops it when the task settles, after which `instruct` finds no
     * channel at all and refuses.
     */
    openInstructions?: () => InstructionInbox;
  }): Promise<RunnerOutcome>;
}

/** Progress a runner may report. Mapped onto `worker-protocol.ts`'s `WorkerEvent` by the host. */
export type SubagentProgress =
  | { kind: "started" }
  | { kind: "message"; text: string }
  | { kind: "tool"; name: string; summary: string };

/**
 * What a run produced, before classification.
 *
 * The fields mirror `SubagentResultInput` minus `taskId`/`cancelled`, which the host owns: a runner must not
 * be able to claim it was cancelled, because cancellation is the caller's decision (§13.1).
 */
export interface RunnerOutcome {
  summary: string;
  changedFiles: readonly string[];
  commits: readonly string[];
  tests: SubagentTestReport;
  findings: readonly string[];
  blockers: readonly string[];
  suggestedIntegration: string;
}

/**
 * One thing a subagent did, as the parent can see it (§14.2's "tool calls", §14.3's raw material).
 *
 * A `message` is the subagent's own prose — one entry per assistant turn, never one per streamed delta
 * (`subagent-runner.ts`'s `forward` reports `assistant`, not `text`, for exactly this reason). A `tool` is one
 * call, with the identifying argument the runner extracted. There is no third kind: the runner reports nothing
 * else, and inventing a category here would produce a count of something that does not exist.
 *
 * Mirrors `SubagentProgress` minus `started`, which carries no information once a task is running.
 */
export type SubagentActivityEntry =
  | { kind: "message"; text: string }
  | { kind: "tool"; name: string; summary: string };

/**
 * A task's recorded activity, and how much of the *start* was discarded to keep it bounded.
 *
 * The cap exists because a long run's entry list would otherwise grow without limit in a browser tab, and
 * §6.2 already asks for bounded payloads. `dropped` is reported rather than swallowed: the panel says how
 * many earlier events are no longer available, so a count of "12 tool calls" is never quietly short.
 */
export interface SubagentActivityRecord {
  entries: readonly SubagentActivityEntry[];
  dropped: number;
}

/** How many entries per task the host keeps. The most recent win; older ones are counted in `dropped`. */
export const MAX_ACTIVITY_PER_TASK = 500;

/** Why a task could not start, or why it ended as it did. */
export type HostEvent =
  | { type: "started"; taskId: string; worktree: WorktreePlan | null }
  | { type: "progress"; taskId: string; text: string }
  /** An instruction was queued into a running task's inbox (§12). Emitted when `instruct` succeeds. */
  | { type: "instruction"; taskId: string; text: string }
  /**
   * A running task asked the foreground a question and is now waiting for the answer (§12).
   *
   * Distinct from `progress`, and that is the point: "still working" and "stopped until someone answers" look
   * the same in a stream of progress text, and only one of them needs the user. Emitted before the wait begins.
   */
  | { type: "question"; taskId: string; question: string }
  | { type: "settled"; taskId: string; result: SubagentResult; description: string }
  | { type: "refused"; taskId: string; reason: string }
  /** §8 could not be honoured here and the task is running unisolated in the parent's tree. Never silent. */
  | { type: "worktree-degraded"; taskId: string; reason: string; finding: string }
  | { type: "worktree-preserved"; taskId: string; path: string; reason: string }
  | { type: "queue"; running: number; queued: number; max: number };

export interface SubagentHostOptions {
  runner: SubagentRunner;
  /** §7: configurable, with a sensible default (3) and an enforced ceiling (12). */
  maxConcurrent?: unknown;
  /**
   * §8.1: allocate a worktree per task. Off only where there is no git repository to isolate from.
   *
   * `provision` is §8.5: `git worktree add` copies tracked files only, so a worktree arrives with no
   * `node_modules` and a subagent's test command fails for a reason that has nothing to do with its work.
   * Absent means "nothing was attempted", which the runner reports as a finding instead of implying the
   * subagent's tests ran on its own dependencies.
   */
  worktrees?:
    | { workspaceRoot: string; baseRef: string; git: GitPort; provision?: ProvisionPort | null }
    | null;
  /** Called for every event, so a UI can render without polling (§14). */
  onEvent?: (event: HostEvent) => void;
  /** Called with the whole tree after every change; the registry's own change hook, forwarded. */
  onChange?: (tree: readonly RegistryTask[]) => void;
}

/** The command for a task, so a caller (or a Worker host) can see exactly what it would be sent. */
export interface SubagentTask {
  id: string;
  prompt: string;
  /** The short name the branch was built from (§8.2). */
  slug?: string;
  dependsOn?: readonly string[];
  worktree: WorktreePlan | null;
}

export interface SubagentHost {
  /** Add tasks as children of `parentId` and start as many as capacity allows (§4.2, §7, §9). */
  submit(parentId: string | null, specs: readonly TaskSpec[]): SubmitOutcome;
  /** Resolve when nothing is running or queued. Rejects never: settle reports what happened. */
  settled(): Promise<void>;
  /** Cancel one task and everything under it (§13.1, §13.2). */
  cancel(taskId: string): CancelOutcome;
  /** Send an instruction to a running subagent (§12). */
  instruct(taskId: string, instruction: string): InstructOutcome;
  /** The tree as the registry holds it. */
  tree(): readonly RegistryTask[];
  /**
   * Every activity entry per task, in the order it arrived (§14.2, §14.3).
   *
   * The registry keeps a task's *status* and its *result*, and nothing else: `PROGRESS` and `TOOL_CALL` events
   * change the status and are then dropped, so "Read 8 files" cannot be recovered from the tree by any later
   * reader. The host is what sees the events, so it keeps them — a copy on read, like `branches()`.
   *
   * Ordering is arrival order and is the only ordering claim made. Nothing here is deduped or summarised: the
   * compression in §14.3 is a view decision (`compressActivity`), and a host that dropped the individual
   * events would leave nothing for the pane's "View details" to reveal. Each task's list is capped at
   * `MAX_ACTIVITY_PER_TASK`; the number discarded is reported in `dropped`, never silently lost.
   */
  activity(): ReadonlyMap<string, SubagentActivityRecord>;
  /**
   * Tasks waiting on a clarification answer (§12), with the question they asked.
   *
   * The foreground agent is the only thing that can answer, and it learns about a question the same way it
   * learns anything else: by calling a tool. `list_subagents` reads this, so a parked subagent shows up as a
   * question in the foreground's own turn rather than as a task that has silently stopped making progress.
   */
  pendingQuestions(): ReadonlyMap<string, string>;
  /** Active and queued counts for the UI (§7, §14.1). */
  counts(): { running: number; queued: number; max: number };
  /**
   * Which worktree belongs to which task (§14.2, §11).
   *
   * The host is the only thing that knows this: the registry holds the task, and git holds the worktree,
   * but the mapping between them is created during allocation and exists nowhere else. Exposing it lets the
   * integration review name a branch without the registry growing a second, drivable copy of the fact.
   */
  branches(): ReadonlyMap<string, string>;
  /** Task id -> branch and worktree path, for the panel's per-task row (§14.2). */
  worktrees(): ReadonlyMap<string, { branch: string; path: string }>;
  /**
   * The commit a task's branch was cut from, or null when git could not resolve it (§11).
   *
   * Null is load bearing: `integration.ts` turns it into an `unknown` staleness verdict, and an unknown base
   * is never reported as up to date.
   */
  baseCommitOf(taskId: string): string | null;
  /**
   * Subscribe to tree changes (§14). Returns the unsubscribe function.
   *
   * The host takes an `onChange` at construction for a single owner; this is the multi-listener form a UI
   * needs, and it follows `CaptureBridge.subscribe` in this codebase: without it a panel must either poll
   * (which is how a pane freezes at its first render) or re-read during render (which `App.tsx` records as
   * the bug that left the console blank for minutes).
   */
  subscribe(listener: (tree: readonly RegistryTask[]) => void): () => void;
  /** Cancels every running task and waits for them to settle (a page teardown, §13.2). */
  shutdown(): Promise<void>;
}

export type SubmitOutcome =
  | { ok: true; added: readonly string[]; started: readonly string[] }
  | { ok: false; reason: string };

export type CancelOutcome = { ok: true; cancelled: readonly string[] } | { ok: false; reason: string };

/**
 * The result of `instruct` (§12).
 *
 * `ok: true` means the text is now in the running subagent's inbox, which its loop drains between turns.
 * It is **not** a claim that the model has read it: that cannot be known synchronously, and `command` is
 * kept so a Worker host can see exactly what it would have posted over the boundary (the same
 * `INSTRUCTION` message `worker-protocol.ts` validates).
 *
 * `ok: false` means nothing was queued, and `reason` says why — a task that is unknown, settled, or whose
 * runner never opened a channel. Those are distinguished so a caller does not retry an instruction into a
 * channel that will never exist.
 */
export type InstructOutcome =
  | { ok: true; command: WorkerCommand }
  | { ok: false; reason: string };

/**
 * Create a host.
 *
 * `onEvent` is called synchronously for start and refusal, and asynchronously for settles, because a run is
 * asynchronous. A caller that wants a single ordering should render from `tree()`/`onChange`, which is the
 * registry's own consistent snapshot.
 */
export function createSubagentHost(options: SubagentHostOptions): SubagentHost {
  const gate = new OrchestrationGate(options.maxConcurrent);
  const worktrees = options.worktrees ?? null;
  /** Per-task abort controllers. Removed when the task settles, so a long session does not leak them. */
  const controllers = new Map<string, AbortController>();
  /** In-flight runs, so `settled()` and `shutdown()` have something to await. */
  const inFlight = new Set<Promise<void>>();
  let settleListeners: (() => void)[] = [];

  const emit = (event: HostEvent): void => {
    options.onEvent?.(event);
  };

  /** Task id -> branch, recorded when a worktree is allocated. Never cleared: a finished task's branch is
   *  exactly what the integration review needs to name. */
  const branchByTask = new Map<string, string>();
  /**
   * Task id -> worktree, for the panel (§14.2).
   *
   * The registry holds the task; git holds the directory. Neither knows the pairing, and the panel needs both
   * halves together, so it is recorded here at allocation. Never cleared, for the same reason as the branch:
   * a finished task's worktree stays on disk (§8.3), so the panel must still be able to name it.
   */
  const worktreeByTask = new Map<string, { branch: string; path: string }>();
  /**
   * Task id -> the commit its branch was cut from, as git resolved it at allocation time (§11).
   *
   * `planWorktree` names a `baseRef` — usually `HEAD` — which is a *moving* pointer: by the time the
   * foreground reviews the branch, HEAD may have advanced, so re-resolving it later would report a base the
   * work was never actually cut from and staleness detection would be wrong. Resolved once, here, and kept.
   * Absent for a task whose base could not be resolved: §11 wants "unknown", never a guess.
   */
  const baseCommitByTask = new Map<string, string>();
  /** Task id -> the question it is parked on (§12). See `pendingQuestions()`. */
  const pendingQuestions = new Map<string, string>();
  /** Task id -> the events its runner reported (§14.2, §14.3). Never cleared: a finished task's activity is
   *  what the pane's detail view shows, and cleared at settle it would be empty exactly when asked for. */
  const activityByTask = new Map<string, { entries: SubagentActivityEntry[]; dropped: number }>();

  /**
   * Append one entry, keeping the list bounded.
   *
   * `shift()` off the front when over the cap, and count it: the most recent activity is what a person
   * watching a live run needs, and the count is what stops the panel from claiming a total it no longer holds.
   */
  const recordActivity = (taskId: string, entry: SubagentActivityEntry): void => {
    const record = activityByTask.get(taskId);
    if (record === undefined) {
      activityByTask.set(taskId, { entries: [entry], dropped: 0 });
      return;
    }
    record.entries.push(entry);
    while (record.entries.length > MAX_ACTIVITY_PER_TASK) {
      record.entries.shift();
      record.dropped += 1;
    }
  };

  /** Listeners for `subscribe`. Kept beside the registry's own hook rather than replacing it. */
  const listeners = new Set<(tree: readonly RegistryTask[]) => void>();

  /**
   * Task id -> the inbox this run's runner is reading (§12). Present for as long as a run is in flight.
   *
   * Separate from `controllers` because the two answer different questions: a controller exists as soon as
   * the task starts, while an inbox is only *live* once the runner has taken it. `instruct` needs both.
   */
  const inboxes = new Map<string, Inbox>();

  const registry: TaskRegistry = createTaskRegistry({
    onChange: (tree) => {
      // Each delivery is isolated. A subscriber is caller-supplied code — the panel's render trigger — and
      // one that throws must not stop the other subscribers, nor propagate into the registry. A throw escaping
      // here would surface *inside a task transition*, so a task whose work succeeded would be reported as a
      // failure. The error is swallowed rather than reported because there is no honest channel from inside a
      // lifecycle callback, and a subscriber that throws is a bug in the subscriber.
      deliver(() => options.onChange?.(tree));
      for (const listener of listeners) deliver(() => listener(tree));
    },
  });

  const publishCounts = (): void => {
    emit({ type: "queue", running: gate.running, queued: gate.queued, max: gate.maxConcurrent });
  };

  /**
   * Record what became of a task's worktree. **The single place** any terminal path reports it.
   *
   * It used to be one block at the bottom of the success path, and the early `return`s on the crash and
   * cancellation paths skipped it: the directory was left on disk by git (so no data was lost) but no
   * `worktree-preserved` event was emitted, so nothing recorded *why* it was still there — which is the
   * whole point of calling `planCleanup` at all (§8.3, §13.1, §13.4). Every terminal path now funnels
   * through here, so a future branch cannot forget it: there is nothing to copy.
   *
   * `planCleanup` is still consulted on every path rather than the answer being assumed: it is the module
   * that says "preserve unless merged and clean", and keeping the call in one place means the host cannot
   * drift from that rule. `merged: false` is correct on all paths — nothing has been integrated (§11), and a
   * crashed or cancelled run certainly has not been.
   */
  const recordWorktreeEnding = (taskId: string, worktree: WorktreePlan | null, ending: WorktreeEnding): void => {
    if (worktrees === null || worktree === null) return;
    const cleanup = planCleanup({
      path: worktree.path,
      branch: worktree.branch,
      merged: false,
      // Only the normal path knows whether anything was written. A crash or a cancellation leaves the tree
      // in a state nobody inspected, so it is counted as dirty: the conservative answer, and the one that
      // cannot lead to a delete.
      hasUncommittedChanges: ending.kind === "completed" ? ending.changedFiles > 0 : true,
    });
    if (cleanup.action !== "preserve") return;
    emit({
      type: "worktree-preserved",
      taskId,
      path: worktree.path,
      reason: ending.kind === "completed" ? cleanup.reason : preserveReasonFor(worktree, ending),
    });
  };

  /**
   * Apply a worker-protocol event to the registry.
   *
   * The registry validates it. A refusal is surfaced rather than swallowed: a message path that ignores a
   * rejected message is indistinguishable from one where the message never arrived, and those two have
   * different causes (§10's honesty rule, applied to plumbing).
   */
  const apply = (taskId: string, event: unknown): void => {
    const outcome = registry.applyEvent(event);
    if (!outcome.ok) emit({ type: "refused", taskId, reason: outcome.refusal.reason });
  };

  /** Start one task, without deciding whether it may start. `fill` is the only caller. */
  const start = (task: RegistryTask): void => {
    const controller = new AbortController();
    controllers.set(task.id, controller);
    const taskSpec: SubagentTask = {
      id: task.id,
      prompt: task.prompt,
      ...(task.slug === undefined ? {} : { slug: task.slug }),
      ...(task.dependsOn === undefined ? {} : { dependsOn: task.dependsOn }),
      worktree: null,
    };

    /**
     * The one place this run records the worktree's fate, and it fires at most once.
     *
     * Every terminal path calls it — success, runner throw, cancellation, and the host's own last-resort
     * `.catch` — so no path can leave a worktree on disk with nothing saying why. The latch is what makes it
     * safe to call from the `.catch` after a path that already recorded: a throwing `onEvent` subscriber
     * must not turn one ending into two events. It lives outside the async body only so the `.catch` chain
     * can reach it.
     */
    let worktreeRecorded = false;
    const record = (ending: WorktreeEnding): void => {
      if (worktreeRecorded) return;
      worktreeRecorded = true;
      recordWorktreeEnding(task.id, taskSpec.worktree, ending);
    };

    /**
     * This run's instruction buffer (§12), created up front but *not* opened until the runner asks for it.
     *
     * `live` is the distinction `instruct` needs: the queue alone cannot tell "the runner will read this"
     * from "nobody will ever look". Only `openInstructions()` — called by the runner itself — flips it, so
     * an instruction can never be accepted on the strength of the host having created an object.
     */
    const inbox = createInbox();
    inboxes.set(task.id, inbox);
    // §12: the runner announces a question through the inbox it was given; the host is what records it, so
    // `pendingQuestions()` and `list_subagents` see it. Installed here because the host is the one place that
    // knows the task id — the runner has a channel, not an identity.
    inbox.onAnnounce = (question: string) => {
      pendingQuestions.set(task.id, question);
      emit({ type: "question", taskId: task.id, question });
      return () => {
        pendingQuestions.delete(task.id);
      };
    };
    const run = (async (): Promise<void> => {
      apply(task.id, { type: "STARTED", taskId: task.id } satisfies WorkerEventForStart);

      // §8.1: allocate the worktree before the run, so the subagent never starts in the parent's tree.
      let worktree: WorktreePlan | null = null;
      /**
       * The §8 deviation, when it happens: one finding, added to whatever the runner reports.
       *
       * A local here rather than a field on the host, because it belongs to *this* task: a guest that gains
       * git between two tasks must not carry the first task's degradation into the second.
       */
      let degraded: string | null = null;
      if (worktrees !== null) {
        const allocated = await allocateWorktree(
          {
            workspaceRoot: worktrees.workspaceRoot,
            taskId: task.id,
            slug: slugFor(task.slug ?? task.prompt),
            baseRef: worktrees.baseRef,
            signal: controller.signal,
            // §8.5: share the repository's ignored dependency directories into the new worktree. Passing the
            // port here is what makes those 500-odd lines reachable at all — they existed with zero callers
            // in `src/` before, so every worktree still had no `node_modules`.
            dependencies: { port: worktrees.provision ?? null },
          },
          worktrees.git,
        );
        if (!allocated.ok && isMissingRepository(allocated.refusal)) {
          // THE DELIBERATE DEVIATION. See the module header: no git (or no repository) is an absent
          // environment, not a bad allocation, and the user chose "degrade honestly" over "fail every task".
          // A *different* refusal (invalid branch or path, git failed mid-allocation) falls through to the
          // hard failure below, so a real defect is never laundered into a silent loss of isolation.
          degraded = describeDegradedIsolation({
            taskId: task.id,
            workspaceRoot: worktrees.workspaceRoot,
            refusal: allocated.refusal.reason,
          });
          emit({ type: "worktree-degraded", taskId: task.id, reason: allocated.refusal.reason, finding: degraded });
        } else if (!allocated.ok) {
          // A worktree failure fails this task and nothing else (§13.3). Starting the subagent in the
          // shared tree instead would be worse than not starting it.
          settle(task.id, false, allocated.refusal.reason);
          return;
        } else {
          worktree = allocated.worktree;
        }
      }
      taskSpec.worktree = worktree;
      if (worktree !== null) {
        branchByTask.set(task.id, worktree.branch);
        worktreeByTask.set(task.id, { branch: worktree.branch, path: worktree.path });
        const resolved = await resolveCommit(worktrees!.git, worktree.baseRef, worktrees!.workspaceRoot);
        // Only recorded when git answered. A failed read leaves the task with no base commit, and §11 then
        // reports its staleness as `unknown` rather than assuming the branch is up to date.
        if (resolved !== null) baseCommitByTask.set(task.id, resolved);
      }
      emit({ type: "started", taskId: task.id, worktree });

      const report = (progress: SubagentProgress): void => {
        if (progress.kind === "started") return;
        if (progress.kind === "message") {
          recordActivity(task.id, { kind: "message", text: progress.text });
          apply(task.id, { type: "PROGRESS", taskId: task.id, message: progress.text });
          emit({ type: "progress", taskId: task.id, text: progress.text });
          return;
        }
        recordActivity(task.id, { kind: "tool", name: progress.name, summary: progress.summary });
        apply(task.id, { type: "TOOL_CALL", taskId: task.id, event: { name: progress.name, summary: progress.summary } });
      };

      let outcome: RunnerOutcome;
      try {
        outcome = await options.runner.run({
          task: taskSpec,
          worktree,
          signal: controller.signal,
          report,
          // Offered before the first await in the runner, so the window between "this task is running" and
          // "this task can be instructed" is a single synchronous call rather than a race.
          openInstructions: () => inbox.open(),
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // §13.4: a crashed worker's worktree is preserved, and the record says it crashed rather than reusing
        // the normal path's "not merged" wording. The early `return` here used to skip preservation entirely.
        //
        // A runner that throws *because* its signal was aborted is not a crash. An aborted run commonly
        // surfaces as a rejection (`AbortError`, or a provider's "request aborted"), and recording that as
        // "the subagent crashed (The operation was aborted)" would send a reader hunting a bug that is not
        // there. The task's own settlement is untouched by this choice.
        /**
         * §13.4's retry rule, computed by the module that owns it instead of restated here.
         *
         * The previous version of this line told the reader "this run must not be retried automatically" in
         * prose, which was true but unbacked: nothing computed it, so a change to the rule in
         * `cancellation.ts` would have left this sentence quietly lying. `attemptsMade: 1` because the crash
         * *is* one attempt. `idempotent` is deliberately omitted: the module treats an absent claim as
         * non-idempotent work, which is the conservative direction and the one §13.4 asks for.
         */
        const retry = decideRetry({ taskId: task.id, attemptsMade: 1 });
        record(
          controller.signal.aborted
            ? { kind: "cancelled" }
            : { kind: "crashed", detail: reason, retry },
        );
        settle(task.id, false, reason);
        return;
      }

      if (controller.signal.aborted) {
        // Cancelled while running: the result is not a success to integrate, whatever the runner returned.
        // §13.1 lists "preserve the worktree" among cancellation's obligations, so this path records it too.
        record({ kind: "cancelled" });
        settle(task.id, false, "The task was cancelled while it was running.", true);
        return;
      }

      const result = classifyResult({
        taskId: task.id,
        summary: outcome.summary,
        changedFiles: outcome.changedFiles,
        commits: outcome.commits,
        tests: outcome.tests,
        // The degradation finding is added here, unconditionally, so it cannot be lost by a runner that
        // returns its own findings — and `findings` is the field the result carries to the parent.
        findings: degraded === null ? outcome.findings : withDegradationFinding(outcome.findings, degraded),
        blockers: outcome.blockers,
        /**
         * The runner's own hint, with the warning in front of it when the task was degraded.
         *
         * `findings` is the canonical field and it is where the full sentence lives. But `describeSettlement`
         * (`tools/subagents.ts`) prints `integration:` and *not* `findings`, so a parent that reads only
         * `spawn_subagent`'s output would otherwise see a task that produced nothing and never learn why. This
         * prefix is therefore self-contained — it repeats the load-bearing facts rather than pointing at a
         * field that output does not show. (The right long-term fix is for that tool to print `findings` too;
         * that file belongs to another change, so this one does not rely on it.)
         */
        suggestedIntegration:
          degraded === null
            ? outcome.suggestedIntegration
            : `NOT ISOLATED: this task ran in the shared tree with no worktree and no branch, because this workspace has no git repository or no \`git\` (PRD 09 §8 could not be honoured — this is a recorded deviation). Its changes are not separable from yours, and \`review_integration\` cannot list it as a candidate. See \`findings\` for the full statement. ${outcome.suggestedIntegration}`,
      });
      apply(task.id, { type: "COMPLETED", taskId: task.id, result });
      settle(task.id, result.status !== "failed", describeResult(result), false, result);

      // §8.3: preserve unless merged and clean. Nothing has been merged, so this preserves -- the call is
      // still made so the *reason* is recorded rather than a worktree silently left behind.
      record({ kind: "completed", changedFiles: outcome.changedFiles.length });
    })()
      .catch((error: unknown) => {
        // A bug in this module must not leave the gate holding a slot for ever: that would stall every
        // other queued task, which is exactly what §13.3 forbids. This path can only be reached by a throw
        // *outside* the runner call (a throwing `onEvent` subscriber, say), where the worktree's state is
        // unknown -- so it is preserved, and said to be unknown rather than guessed at.
        record({ kind: "unknown" });
        settle(task.id, false, `The host failed while running this task: ${String(error)}`);
      })
      .finally(() => {
        controllers.delete(task.id);
        // §12: the channel dies with the run. A late `instruct` then finds no inbox at all, which is the
        // honest answer — the instruction really was not delivered.
        inboxes.delete(task.id);
        inFlight.delete(run);
        // §7: a freed slot is filled immediately, in insertion order. `startReady` may add new runs, so the
        // settle check comes after it: a tree that all started and all finished in one tick is settled.
        startReady();
        notifySettled();
      });

    inFlight.add(run);
  };

  /** Wake anyone waiting for a settle, once both the scheduler and every run have finished. */
  const notifySettled = (): void => {
    if (!gate.settled || inFlight.size > 0) return;
    const listeners = settleListeners;
    settleListeners = [];
    for (const listener of listeners) listener();
  };

  /**
   * Record a task's end: in the registry (which owns status) *and* in the gate (which owns the slot).
   *
   * Both are required and they are not the same fact. An earlier version called only `gate.finish`, so a
   * task whose runner threw kept `status: "running"` in the registry for ever — the gate released the slot
   * but the tree lied about the work. That is the "registry is the source of truth" rule (§6.3) broken in
   * the one place it matters.
   */
  const settle = (taskId: string, ok: boolean, reason: string, cancelled = false, result?: SubagentResult): void => {
    if (!ok && !cancelled) {
      // A failure that produced no result is recorded as a FAILED event, so the registry derives the status
      // from evidence like every other transition rather than being written to directly.
      apply(taskId, { type: "FAILED", taskId, error: { message: reason } });
    }
    gate.finish(taskId, ok && !cancelled);
    /**
     * §9 + §13.4: a task whose prerequisite failed can never start, so it must not stay `pending`.
     *
     * `gate.finish` only touches a *running* task, so before this a dependant of a crashed prerequisite sat
     * in `pending` for ever. The visible damage was not cosmetic: `settled` counts `pending` as unsettled, so
     * `spawn_subagent` paid its full 120 s wait and then reported "still running" about a task that had never
     * started and never would. Found by measurement, not by reading.
     *
     * `registry.isolate` is the §13.3 seam that names the affected tasks (`blockedByFailure`); it was written
     * and left uncalled. Each one is then abandoned in the gate, so the tree settles and the report is true.
     * The reason quotes the prerequisite, because "b failed" would imply b did something wrong.
     */
    if (!ok && !cancelled) {
      const isolation = registry.isolate(taskId);
      if (isolation.ok) {
        for (const dependant of isolation.value.blockedByFailure) {
          if (!gate.abandon(dependant)) continue;
          // Recorded through the registry so the tree's status and the panel agree with the gate's.
          apply(dependant, {
            type: "FAILED",
            taskId: dependant,
            error: { message: `Never started: its prerequisite "${taskId}" failed, so this task cannot run.` },
          });
        }
      }
    }
    publishCounts();
    if (result !== undefined) emit({ type: "settled", taskId, result, description: reason });
    else if (!ok) emit({ type: "refused", taskId, reason });
    notifySettled();
  };

  /** Start every task the gate says is ready. The only place work begins. */
  const startReady = (): void => {
    for (const id of gate.fill()) {
      const task = registry.get(id);
      if (task === null) continue;
      start(task);
    }
    publishCounts();
  };

  return {
    submit(parentId, specs) {
      // §9: validate the whole graph before adding any of it.
      const graph: OrchestrationTask[] = specs.map((spec) => ({
        id: spec.id,
        ...(spec.dependsOn === undefined ? {} : { dependsOn: spec.dependsOn }),
      }));
      const added = gate.add(graph);
      if (!added.added) {
        return { ok: false, reason: describeDependencyProblems(added.problems) ?? "The dependency graph is not sound." };
      }

      const ids: string[] = [];
      for (const spec of specs) {
        const outcome = parentId === null ? registry.addRoot(spec) : registry.addChild(parentId, spec);
        if (!outcome.ok) {
          // The gate already accepted the graph, so this is a registry refusal (a duplicate id, or a parent
          // that no longer exists). Report it: a task the caller believes it submitted but which never
          // existed is the "silently lost work" §21 forbids.
          return { ok: false, reason: outcome.refusal.reason };
        }
        ids.push(spec.id);
      }

      const before = gate.running;
      startReady();
      const started = gate.state().filter((t) => t.block.kind === "running").map((t) => t.id);
      void before;
      return { ok: true, added: ids, started };
    },

    settled() {
      if (gate.settled && inFlight.size === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        settleListeners.push(resolve);
      });
    },

    cancel(taskId) {
      const outcome = registry.cancel(taskId);
      if (!outcome.ok) return { ok: false, reason: outcome.refusal.reason };
      const plan = outcome.value;
      if (!plan.known) return { ok: false, reason: `No task "${taskId}" to cancel.` };
      for (const entry of plan.entries) {
        // §13.1: stop the execution. The worktree is preserved by not touching it.
        controllers.get(entry.taskId)?.abort();
        // A run parked on a clarification question is not woken by the abort alone (§12): the answer it is
        // waiting for is never coming, so the wait is ended with `null` here rather than left to a timeout.
        inboxes.get(entry.taskId)?.close();
        if (!entry.wasRunning) gate.finish(entry.taskId, false);
      }
      publishCounts();
      notifySettled();
      return { ok: true, cancelled: plan.cancelled };
    },

    instruct(taskId, instruction) {
      const task = registry.get(taskId);
      if (task === null) return { ok: false, reason: `No task "${taskId}".` };
      if (!controllers.has(taskId) || task.status !== "running") {
        // §12: only a running subagent can be instructed; a settled one would have to be restarted, which
        // §5.1 forbids for a terminal state. The status is in the reason so a caller can tell "too late"
        // from "never existed".
        return { ok: false, reason: `Task "${taskId}" is not running (status: ${task.status}).` };
      }
      const text = instruction.trim();
      if (text.length === 0) {
        // Delivering whitespace would make the API say "instructed" about a turn with nothing in it, and the
        // loop drops it anyway. Refusing here is the only place the caller can find out.
        return {
          ok: false,
          reason: `The instruction to "${taskId}" is empty, so nothing was queued; an empty instruction would read to the subagent as silence.`,
        };
      }
      const inbox = inboxes.get(taskId);
      if (inbox === undefined || !inbox.live) {
        /**
         * The run is alive but nobody is reading instructions for it.
         *
         * That is a runner that never called `openInstructions` — an older runner, a test double, a Worker
         * host with no `INSTRUCTION` handler. Buffering the text would make this method return `ok` while
         * the instruction went nowhere, which is exactly the defect this channel was written to remove, so
         * it is a refusal and it says which of the two it is.
         */
        return {
          ok: false,
          reason: `Task "${taskId}" is running, but its runner has not opened an instruction channel, so the instruction was not delivered.`,
        };
      }
      inbox.queue(text);
      emit({ type: "instruction", taskId, text });
      const command = instructionCommand(taskId, text);
      return { ok: true, command };
    },

    tree() {
      return registry.tree();
    },

    counts() {
      return { running: gate.running, queued: gate.queued, max: gate.maxConcurrent };
    },

    branches() {
      // A copy, not the live map: a caller that mutated the return value (a panel building its own index, for
      // instance) would otherwise rewrite the host's own record of which branch belongs to which task — and
      // the next `review_integration` would plan against a branch that does not exist.
      return new Map(branchByTask);
    },

    worktrees() {
      return new Map(worktreeByTask);
    },

    pendingQuestions() {
      // A copy, like the other accessors: a caller mutating the returned map must not rewrite the host's
      // record of who is waiting on what.
      return new Map(pendingQuestions);
    },

    activity() {
      // Copies on read, for the same reason as `branches()`: an entry list handed out live would let the panel
      // rewrite the host's record of what a subagent did. The arrays are copied too, not just the map.
      const copy = new Map<string, SubagentActivityRecord>();
      for (const [taskId, record] of activityByTask) {
        copy.set(taskId, { entries: [...record.entries], dropped: record.dropped });
      }
      return copy;
    },

    baseCommitOf(taskId) {
      return baseCommitByTask.get(taskId) ?? null;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async shutdown() {
      // Abort *first*, for every task, without waiting for the registry to agree. A shutdown that asked the
      // registry which tasks to cancel would miss a run whose `STARTED` event had not yet been applied, and
      // a runner that ignores its signal would then hold the promise below for ever. Cancellation of the
      // signal is the part this module can guarantee; the registry records the decision after.
      for (const controller of controllers.values()) controller.abort();
      // A run parked on a clarification question is *not* woken by the abort above, and `shutdown` waits on
      // the runs — so a parked run would make teardown hang. It is unblocked by the `cancel` calls here, which
      // close each inbox (see `cancel`). There used to be a second loop closing every inbox at this point as
      // well; it was removed because it was unreachable in the only way that matters — `cancel` runs
      // synchronously, before the first `await` below, for every task that has an inbox. Two mechanisms for one
      // guarantee meant a mutation test could not tell which one was load-bearing.
      for (const task of registry.tree()) {
        if (task.status === "running" || task.status === "queued") this.cancel(task.id);
      }
      /**
       * Do not await the runs' own promises.
       *
       * A runner is third-party code: it may ignore its abort signal, and one that never settles would make
       * `shutdown` hang, which is the single worst thing a teardown can do (the page is going away; a hung
       * promise keeps the session alive). So this yields until the in-flight set is empty *or* a short
       * budget expires, and then returns. The aborts above are the actual guarantee.
       */
      const deadline = Date.now() + 2_000;
      while (inFlight.size > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

/** `STARTED` as `worker-protocol.ts` types it. Named so the `satisfies` above is checkable. */
type WorkerEventForStart = { type: "STARTED"; taskId: string };

/**
 * How a run ended, as far as the worktree is concerned.
 *
 * The distinction exists because §8.3 (normal end), §13.4 (crash) and §13.1 (cancellation) each require the
 * worktree to be kept, but for different reasons, and a parent tearing a session down needs to be told which
 * one happened. `unknown` is for a run that ended in a way this module did not anticipate — a bug in the
 * host rather than in the runner — where the honest statement is "nobody knows what is in there".
 */
type WorktreeEnding =
  | { kind: "completed"; changedFiles: number }
  /**
   * `retry` is carried rather than recomputed because this type is constructed where the crash happens and
   * read where its wording is written, and those are different functions. Passing the decision means the
   * sentence a reader sees is the one the rule produced, not a second opinion written by hand.
   */
  | { kind: "crashed"; detail: string; retry: RetryDecision }
  | { kind: "cancelled" }
  | { kind: "unknown" };

/**
 * The `worktree-preserved` reason for endings `planCleanup` cannot describe.
 *
 * `planCleanup` words its refusal in terms of the branch's merge status, which is true of every ending and
 * therefore tells a reader nothing about a crash. §13.4 asks for the *failure* to be reported, so the crash
 * reason names the crash and quotes the runner's own error; `unknown` says plainly that the host could not
 * tell. The `completed` case is deliberately absent: it keeps `planCleanup`'s wording verbatim.
 */
function preserveReasonFor(worktree: WorktreePlan, ending: Exclude<WorktreeEnding, { kind: "completed" }>): string {
  switch (ending.kind) {
    case "crashed":
      return `The subagent crashed (${ending.detail}). Its worktree "${worktree.path}" on branch "${worktree.branch}" is preserved for inspection rather than deleted (§13.4: a crashed worker's worktree is kept). ${ending.retry.retry ? `It will be retried: ${ending.retry.reason}` : `It is not retried: ${ending.retry.reason}`}`;
    case "cancelled":
      return `The task was cancelled while it was running. Its worktree "${worktree.path}" on branch "${worktree.branch}" is preserved for inspection (§13.1: cancellation preserves the worktree), and nothing in it was integrated.`;
    case "unknown":
      return `The host failed while ending this task, so what is in worktree "${worktree.path}" on branch "${worktree.branch}" is unknown. It is preserved: deleting a tree whose contents nobody inspected would be the one unrecoverable outcome (§8.3).`;
  }
}

/**
 * One run's instruction buffer (§12).
 *
 * Not an `InstructionInbox` itself: the runner gets the narrow `view`, which can only drain. The host keeps
 * the wider object, which can also queue and can report whether anyone has taken it.
 */
interface Inbox {
  /** True once the runner has taken the inbox. Only then will `drain()` ever be called. */
  readonly live: boolean;
  /** Hand this inbox to the runner. Idempotent: the same object is returned on every call. */
  open(): InstructionInbox;
  /** Queue one non-empty instruction. The caller has already trimmed and rejected blanks. */
  queue(text: string): void;
  /**
   * End any question the run is parked on, with "no answer" (§12).
   *
   * Cancellation and shutdown call this. Without it, a run waiting inside `ask` is unblocked only by its own
   * signal, and a runner that passed no signal would keep `shutdown` waiting for ever.
   */
  close(): void;
  /**
   * Install the host's question recorder. Set by the host when it creates the inbox; the view handed to the
   * runner calls it, so the runner cannot forget a bookkeeping step that is the host's to do.
   */
  onAnnounce: ((question: string) => () => void) | null;
}

/**
 * Create an inbox.
 *
 * `drain` hands back a copy and empties the queue in the same synchronous step, so there is no window in
 * which the same instruction is in both the returned array and the buffer — which is what makes
 * "delivered to exactly one turn" true.
 */
function createInbox(): Inbox {
  let queue: string[] = [];
  let live = false;
  /**
   * The run waiting on an answer, if any.
   *
   * One at a time: a run asks one question and waits, so a second waiter would be two answers to one slot.
   * `queue` and `waiter` are mutually exclusive in practice — while a run waits, `queue` is empty except for
   * the answer — and `queue` is drained *first* on an ask, so an instruction that arrived before the question
   * is not mistaken for its answer.
   */
  let waiter: ((answer: string | null) => void) | null = null;
  const settle = (answer: string | null): void => {
    const resolve = waiter;
    waiter = null;
    resolve?.(answer);
  };
  /** The only thing the runner sees: no way to peek, clear or reopen the buffer. */
  const view: InstructionInbox = {
    drain() {
      const taken = queue;
      queue = [];
      return taken;
    },
    /**
     * Record the question with the host, and hand back the clear function.
     *
     * Here rather than in the tool, so the pairing cannot drift: the tool that announces is the tool that must
     * clear, and both go through one call.
     */
    announceQuestion(question: string) {
      return self.onAnnounce?.(question) ?? ((): void => undefined);
    },
    async ask(question: string, options = {}) {
      if (!live) return null;
      // An instruction already sitting in the queue was sent *before* this question, so it cannot be its
      // answer. It stays queued for the caller's next drain rather than being consumed here.
      if (queue.length > 0) return null;
      if (options.signal?.aborted === true) return null;
      return await new Promise<string | null>((resolve) => {
        let done = false;
        const finish = (answer: string | null): void => {
          if (done) return;
          done = true;
          options.signal?.removeEventListener("abort", onAbort);
          if (timer !== null) clearTimeout(timer);
          resolve(answer);
        };
        const onAbort = (): void => {
          if (waiter === finish) waiter = null;
          finish(null);
        };
        const timer =
          options.timeoutMs === undefined || options.timeoutMs === null
            ? null
            : setTimeout(() => {
                if (waiter === finish) waiter = null;
                finish(null);
              }, options.timeoutMs);
        waiter = finish;
        options.signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
  const self: Inbox = {
    get live() {
      return live;
    },
    open() {
      live = true;
      return view;
    },
    queue(text) {
      // A running question takes the text as its answer; otherwise it waits for the run's next drain. This is
      // the whole of §12's "the foreground answers a subagent": the same channel, in the other direction.
      if (waiter !== null) {
        settle(text);
        return;
      }
      queue.push(text);
    },
    /**
     * Nobody is going to answer: a cancellation or a shutdown.
     *
     * Called by the host rather than reached through the run's `AbortSignal` alone, because the signal is
     * *not* enough — a runner that passed no signal to `ask` (or a fake one) would still be parked, and the
     * host would await a run that is waiting for an answer to a question it will never get. `shutdown` then
     * hangs, which is the worst thing a teardown can do.
     */
    close() {
      waiter?.(null);
      waiter = null;
    },
    onAnnounce: null as Inbox["onAnnounce"],
  };
  return self;
}

/**
 * A slug for the branch name, derived from the task's prompt.
 *
 * The first clause is the most descriptive part of a task sentence and the only part that reliably names
 * the work ("Add a login form and tests" -> "add-a-login-form-and-tests"), so the whole prompt is used and
 * `worktreeBranch` truncates. Never empty: an empty prompt still has to produce a usable branch.
 */
export function slugFor(prompt: string): string {
  const trimmed = prompt.trim();
  return trimmed.length === 0 ? "task" : trimmed;
}

/** The command the host would send for a task, exposed for a Worker host and for tests. */
export function startCommandFor(task: SubagentTask): WorkerCommand {
  return startCommand({
    id: task.id,
    prompt: task.prompt,
    ...(task.dependsOn === undefined ? {} : { dependsOn: task.dependsOn }),
  });
}

/**
 * Resolve a ref to a commit, or null when git cannot (§11).
 *
 * Returned as null rather than thrown or empty: callers must be able to tell "the base is this commit" from
 * "nobody looked", and an empty string is a third thing that would compare unequal to every real commit and
 * silently report every branch as stale.
 */
async function resolveCommit(git: GitPort, ref: string, cwd: string): Promise<string | null> {
  try {
    const result = await git.run(["rev-parse", "--verify", `${ref}^{commit}`], { cwd });
    if (result.code !== 0) return null;
    const commit = result.stdout.trim();
    return commit === "" ? null : commit;
  } catch {
    // A port that throws is a failed read, not a crash inside the host's lifecycle.
    return null;
  }
}

/**
 * The finding a degraded task carries, word for word.
 *
 * Written for the parent agent, not for a log: it says what happened, what it means for the work that now
 * exists, what §8 required, and what the parent can no longer do (integrate it as a branch). A parent that
 * reads only this one string must come away knowing the work is in the shared tree.
 *
 * Exported so the wording can be asserted directly, and so a caller that shows findings somewhere else can
 * reuse the same sentence instead of paraphrasing it into something weaker.
 */
export function describeDegradedIsolation(input: {
  taskId: string;
  workspaceRoot: string;
  refusal: string;
}): string {
  return (
    `NOT ISOLATED — no worktree was allocated for task "${input.taskId}" because this workspace has no git ` +
    `repository or no \`git\` program (${input.workspaceRoot}; ${input.refusal}). The subagent therefore worked ` +
    `in the shared tree, and its changes are not separable from yours or from any other task's. PRD 09 §8's ` +
    `isolation could not be honoured here; this is a recorded deviation, taken because the alternative was ` +
    `failing every delegated task. Three consequences you must act on: (1) there is no branch for this task, so ` +
    `\`review_integration\` cannot list it as an integration candidate — it keys on a branch and finds none — and you ` +
    `must inspect and keep the changes in the shared tree yourself, knowing that you did not review an ` +
    `isolated diff; (2) with no repository, changed files and commits cannot be read from git, so this ` +
    `result's evidence may be empty even when the subagent wrote files — treat its status as unreliable and ` +
    `look at the tree before concluding it did nothing; (3) \`review_integration\` reads HEAD from the same ` +
    `absent repository, so it will refuse to review at all rather than clear anything — that refusal is ` +
    `correct, and it is not a statement that the work is compatible with the current tree.`
  );
}

/**
 * Add the degradation finding exactly once.
 *
 * The deduplication is deliberate but narrow: it removes a *duplicate of this exact sentence* only, because
 * a runner that has already been told about the degradation must not produce two copies, and a test asserts
 * there is exactly one. Another finding that merely resembles it is left alone — deduplicating by prefix
 * would silently drop a runner's own note.
 */
export function withDegradationFinding(findings: readonly string[], finding: string): readonly string[] {
  return findings.includes(finding) ? [...findings] : [...findings, finding];
}

/** Run one notification, swallowing a subscriber's exception. See the call site for why. */
function deliver(notify: () => void): void {
  try {
    notify();
  } catch {
    // Deliberately ignored: a throwing subscriber must not break task lifecycle bookkeeping.
  }
}
