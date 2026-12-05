/**
 * A real `SubagentRunner`: the thing that actually runs a subagent (PRD 09 §4, §6, §8, §10).
 *
 * ## The gap this closes
 *
 * `subagent-host.ts` states the gap it could not close: "Not a Web Worker — a *runner* supplied by the
 * caller … What is *not* deferred is the concurrency limit, the dependency gate, …" and
 * `tests/subagent-host.test.ts` supplies a double. Until this file, every caller of `createSubagentHost` in
 * `src/` was a test: `spawn_subagent` existed as a tool but a session that received it had nothing behind it
 * that could start an agent loop. So PRD 09 was still a set of libraries plus a scheduler with no worker.
 *
 * This module is that worker, and it is deliberately boring: one task in, one `runAgentLoop` out. It adds no
 * new runtime (§2.12, §6), no second guest (§2.5), no separate memory (§6.3). The subagent is a normal loop
 * with a normal `ToolContext` whose `root` is the task's worktree, so the tools it already has — read, edit,
 * run — write into *its* tree and not the parent's.
 *
 * ## The three decisions worth stating
 *
 * 1. **The tool set is narrowed.** A subagent that could call `spawn_subagent` would be an unbounded fan-out
 *    with no owner; and tools bound to the *parent's* ports (the build manager, the Netlify flow, the
 *    preview, the browser pane) would silently act on the parent's tree while the subagent believes it is
 *    acting on its own. Both are removed — see `SUBAGENT_TOOL_NAMES`.
 * 2. **Evidence comes from git and from what actually ran, never from the model's prose** (§10). The
 *    changed files and the commits are read out of the guest with git; the test report is derived from the
 *    commands the loop really executed, and when no test ran it says so instead of inventing a pass count.
 * 3. **Git failure is a value, not an exception.** This runs while sibling tasks are working (§13.3); a
 *    thrown error here fails one task through the host's catch, but a returned outcome can *say* what went
 *    wrong in `findings`, which the parent reads.
 * 4. **Paths are read from NUL-separated git output (`-z`), not from git's quoted text.** A real guest
 *    measured three defects in the old unquoting (`\t` → `t`, octal escapes never decoded, the rename arrow
 *    found with `lastIndexOf` on unquoted text). `-z` never quotes and never escapes a path, so all three stop
 *    being possible by construction. The reasoning, and the measured field order of `-z` rename records, are
 *    in the long comment above `unquoteGitPath`. The exported line parsers are kept correct as well, because
 *    they are public API and the evidence probe feeds them real non-`-z` stdout.
 *
 * ## What it does not do
 *
 * It does not commit anything. A subagent's changes stay in its worktree, uncommitted or committed by the
 * subagent's own `execute_command`; the parent reviews them (§11). It does not merge, clean up, or decide
 * whether the result is a success — `classifyResult` does that from the evidence returned here.
 */

import type { ExecutionEnvironment } from "@/env/execution";
import { toolsFor } from "@/agent/tools";
import { askForegroundTool } from "@/agent/tools/ask-foreground";
import { ProcessRegistry } from "@/agent/tools/processes";
import type { AgentTool, ToolContext } from "@/agent/tools/types";
import type {
  AgentEvent,
  AgentRunResult,
  ToolExecution,
} from "@/agent/loop";
import { runAgentLoop } from "@/agent/loop";
import type { RunnerOutcome, SubagentProgress, SubagentRunner, SubagentTask } from "@/agent/subagent-host";
import type { SubagentTestReport } from "@/agent/subagent-result";
import { MAX_EVENT_TEXT } from "@/agent/worker-protocol";
import type { GitPort, WorktreePlan } from "@/agent/worktree";
import type { IntegrationCandidate } from "@/agent/integration";
import type { IntegrationFactsProbe } from "@/agent/tools/integration";
import type { SubagentHost } from "@/agent/subagent-host";
import type { LLMProvider, ToolCallRequest } from "@/llm/types";

/**
 * The tools a subagent may use (PRD 09 §4.2 "assign responsibilities", §8 worktree isolation).
 *
 * An allow-list rather than a deny-list, because the failure mode of a deny-list is a tool nobody thought
 * about being handed to a subagent — the same shape of bug `toolsFor` avoids by gating on ports.
 *
 * Kept: the filesystem tools, the shell, the process tools and `project_status`. These all read
 * `context.root`, which the runner sets to the worktree, so they act on the subagent's own tree.
 *
 * Removed, with reasons:
 * - `spawn_subagent` / `list_subagents`: a subagent delegating would make the tree unbounded and would put
 *   the §7 concurrency limit behind a caller that is itself rate-limited by it. One level of delegation, and
 *   the foreground owns it (§2.1, §2.9).
 * - `build_project`, `install_dependencies`: bound to the *parent's* `BuildManager`, which is not
 *   worktree-aware. Installing or building through it would run in the parent's tree while the subagent
 *   edits its own, which is the one confusion §8 exists to prevent.
 * - `ensure_netlify_config`, `publish_preview`, `preview_status`: the Netlify flow and the preview are the
 *   parent's, keyed to the parent's root and build ids. A subagent publishing a preview would show the user
 *   a build the parent did not choose.
 * - `browser_*`: the page in the pane is the parent's preview, not the subagent's worktree.
 * - `scaffold_project`: it writes a whole template into its root. A subagent's job is a change to an existing
 *   project, and a scaffold that silently replaced the tree is not something a parent can review as a diff.
 *
 * Kept deliberately small; a capability a subagent genuinely needs and does not have is a visible failure
 * (`unknown tool`), which is better than a capability it has and should not.
 */
export const SUBAGENT_TOOL_NAMES: readonly string[] = [
  "read_file",
  "write_file",
  "edit_file",
  "list_files",
  "search_files",
  "delete_file",
  "create_directory",
  "execute_command",
  "get_process_output",
  "terminate_process",
  "list_processes",
  "project_status",
];

/** The tools a subagent must never be offered, whatever `toolsFor` produced. */
export const FORBIDDEN_SUBAGENT_TOOL_NAMES: readonly string[] = ["spawn_subagent", "list_subagents"];

/**
 * Narrow a session tool set to what a subagent may use.
 *
 * Takes the result of `toolsFor(context)` so the capability gating still applies (a tool the context has no
 * port for is already absent), and then applies the allow-list. Both filters are applied here rather than in
 * the caller so that a mistake in one place cannot widen the other: an explicit `spawn_subagent` in the
 * input is dropped, which is what `tests/subagent-runner.test.ts` asserts directly.
 */
export function subagentToolsFor(context: ToolContext): readonly AgentTool[] {
  return toolsFor(context)
    .filter((tool) => !FORBIDDEN_SUBAGENT_TOOL_NAMES.includes(tool.definition.name))
    .filter((tool) => SUBAGENT_TOOL_NAMES.includes(tool.definition.name));
}

/** What a runner needs. Every dependency is injected: this module reaches for no globals (§6.2). */
export interface LoopSubagentRunnerOptions {
  /** The session's provider. Passed in, never imported, so a test can script the subagent's turns. */
  provider: LLMProvider;
  /** The one guest every agent shares (§2.5, §17: all shell work goes through the authorised environment). */
  environment: ExecutionEnvironment;
  /** The parent project root, used when no worktree was allocated. */
  root: string;
  /** Read-only git facts for the outcome. `environmentGitPort(environment)` in the app. */
  git: GitPort;
  /**
   * The ref the work was branched from (§8.2). Default `HEAD`.
   *
   * It is paired with the task's branch, not with the worktree's own `HEAD`: inside a worktree, `HEAD` *is*
   * the branch, so `<baseRef>..HEAD` would always be empty and every subagent would look like it had done
   * nothing. The git queries are therefore run against the parent repository (`root`) with the branch named
   * explicitly, and only `git status` runs inside the worktree.
   */
  baseRef?: string;
  /**
   * Test evidence. Default: what the loop's own `execute_command` calls actually ran (see `testsFrom`).
   *
   * Injected because "how do I know the tests passed" is a property of the project's test runner, not of the
   * agent runtime: a caller that can parse a reporter supplies the counts, and this module never guesses.
   */
  tests?: (input: { taskId: string; root: string; executions: readonly ToolExecution[] }) =>
    | SubagentTestReport
    | Promise<SubagentTestReport>;
  /** Overrides the narrowed tool set (a caller that wants a narrower — never wider — one). */
  tools?: (context: ToolContext) => readonly AgentTool[];
  /** Cap on the subagent's provider turns. Default: the loop's own. */
  maxIterations?: number;
  /** Strings never to show or persist; forwarded so a key cannot land in a subagent transcript. */
  secrets?: readonly string[];
  /** Called with every loop event, for a caller that wants the subagent's own trace. */
  onEvent?: (event: AgentEvent, taskId: string) => void;
  /** A fresh registry per run by default: a subagent's background commands are its own. */
  processes?: () => ProcessRegistry;
}

/**
 * Build a runner over `runAgentLoop`.
 *
 * One instance is safe to share across tasks: it holds no per-run state, so the host's concurrency limit is
 * the only thing that decides how many loops run at once.
 */
export function createLoopSubagentRunner(options: LoopSubagentRunnerOptions): SubagentRunner {
  const baseRef = options.baseRef ?? "HEAD";
  const newProcesses = options.processes ?? ((): ProcessRegistry => new ProcessRegistry());

  return {
    async run({ task, worktree, signal, report, openInstructions }): Promise<RunnerOutcome> {
      // `started` is deliberately not reported: the host emits it itself, from the event it applies to the
      // registry, so a runner reporting it too would show one start twice in the UI. The progress vocabulary
      // still allows it (a Worker host that had to say "I am up" before its first message would use it).
      /**
       * The subagent's own context.
       *
       * `root` is the worktree when one was allocated, which is the whole point (§8): every path a tool
       * resolves goes through `resolveWorkspacePath(context.root, …)`, so this one field is what makes the
       * subagent edit its own tree. The parent's ports are deliberately null: a subagent must not be able to
       * build, deploy or read the preview in a tree that is not the one those ports are bound to.
       */
      const root = worktree?.path ?? options.root;
      const context: ToolContext = {
        environment: options.environment,
        root,
        build: null,
        netlify: null,
        preview: null,
        browser: null,
        // No port for delegation: even if the tool filter were wrong, `toolsFor` would not add the tools,
        // and the prompt would not name them.
        subagents: null,
        processes: newProcesses(),
        signal,
      };

      if (signal.aborted) {
        return cancelledOutcome("before the model was called");
      }

      /**
       * Claim the instruction channel **before the first await** (§12).
       *
       * Called synchronously here so that from the moment the run exists there is somebody who will read an
       * instruction. The alternative — opening it lazily on the first turn — would make `instruct` refuse a
       * task that is genuinely running, which is the opposite failure to the one being fixed but still a
       * lie. Everything drained is announced through `report`, so the parent's tree shows the instruction
       * arriving rather than only the subagent's reaction to it.
       */
      const instructions = openInstructions?.();

      const base = (options.tools ?? subagentToolsFor)(context);
      /**
       * §12 clarification: the ask tool is added here, per run, and only when this run has an inbox.
       *
       * It is not in `SUBAGENT_TOOL_NAMES` because it is not a product tool a caller could filter: it is bound
       * to *this* run's channel, so a shared instance would be one task's question arriving on another's. And
       * when there is no inbox there is nobody to answer, so offering it would be a tool that can only fail.
       */
      const tools =
        instructions === undefined || instructions.ask === undefined
          ? base
          : [
              ...base,
              askForegroundTool({
                inbox: instructions,
                // The question reaches the parent's tree as a message *before* the wait, so the panel shows it
                // while it is blocking rather than only once it has been answered.
                announce: (question: string) => {
                  // Two records of one fact, deliberately: the activity log is what the panel scrolls, and the
                  // host's `pendingQuestions()` is what `list_subagents` reads. Announced before the wait.
                  report({ kind: "message", text: `asks: ${question}` });
                  return instructions.announceQuestion?.(question) ?? ((): void => undefined);
                },
                ...(signal === undefined ? {} : { signal }),
              }),
            ];
      const messages = [
        { role: "system" as const, content: subagentPrompt(root, tools) },
        { role: "user" as const, content: task.prompt },
      ];

      let loop: AgentRunResult;
      try {
        loop = await runAgentLoop({
          provider: options.provider,
          tools,
          context,
          messages,
          ...(options.maxIterations === undefined ? {} : { maxIterations: options.maxIterations }),
          ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
          signal,
          /**
           * §12: one pull per turn. `InstructionInbox.drain` removes what it returns, so an instruction
           * reaches exactly one provider turn — the bug this guards against is the obvious one, where a
           * buffer returned unchanged is re-read every iteration and the subagent restarts the same
           * instruction forever.
           */
          ...(instructions === undefined
            ? {}
            : {
                drainInstructions: () => {
                  const received = instructions.drain();
                  for (const text of received) {
                    report({ kind: "message", text: instructionNote(text) });
                  }
                  return received;
                },
              }),
          onEvent: (event) => {
            options.onEvent?.(event, task.id);
            forward(event, report);
          },
        });
      } catch (error) {
        // `runAgentLoop` is documented not to throw for a tool or provider failure, so this is a real bug or
        // a cancellation that raced. Reported as a blocker rather than thrown: the host would turn a throw
        // into the same failed task, but without the reason in the result the parent reads.
        const reason = error instanceof Error ? error.message : String(error);
        return {
          summary: `The subagent's run failed: ${reason}`,
          changedFiles: [],
          commits: [],
          tests: emptyTests(),
          findings: [`The subagent's loop threw: ${reason}`],
          blockers: ["The run did not complete, so its work cannot be reviewed as a result."],
          suggestedIntegration: "Do not integrate this run; re-dispatch the task or do it in the foreground.",
        };
      }

      const findings: string[] = [];
      const blockers: string[] = [];

      if (signal.aborted) findings.push(`The run was cancelled (${loop.stop}): ${loop.reason}`);
      else if (loop.stop !== "complete") {
        // The loop ended for a reason other than "the model stopped asking for tools". That is not a result
        // to integrate silently (§10), so it becomes a blocker the parent must read.
        blockers.push(`The subagent's loop stopped before finishing (${loop.stop}): ${loop.reason}`);
      }

      const facts = await collectGitFacts({
        git: options.git,
        parentRoot: options.root,
        worktree,
        baseRef,
        signal,
      });
      findings.push(...facts.findings);

      const tests =
        options.tests === undefined
          ? testsFrom({ taskId: task.id, root, executions: loop.executions })
          : await options.tests({ taskId: task.id, root, executions: loop.executions });
      findings.push(...describeTestEvidence(tests));

      return {
        summary: summarise(loop, worktree),
        changedFiles: facts.changedFiles,
        commits: facts.commits,
        tests,
        findings,
        blockers,
        suggestedIntegration: integrationHint(worktree, options.root),
      };
    },
  };
}

/** The outcome for a run that never reached the model. The host marks it cancelled itself; this is the data. */
function cancelledOutcome(when: string): RunnerOutcome {
  return {
    summary: `The subagent did not run: it was cancelled ${when}.`,
    changedFiles: [],
    commits: [],
    tests: emptyTests(),
    findings: [`The run was cancelled ${when}, so nothing was attempted.`],
    blockers: [],
    suggestedIntegration: "Nothing to integrate.",
  };
}

/**
 * Map one loop event onto the host's `SubagentProgress` (§12: the orchestrator is the authoritative channel).
 *
 * `assistant` rather than `text`: the deltas would turn one sentence into ten progress entries, and the
 * host's registry dedupes nothing. `tool-start` carries its summary so a UI can show "read_file src/App.tsx"
 * without reading the arguments itself.
 */
function forward(event: AgentEvent, report: (progress: SubagentProgress) => void): void {
  if (event.type === "assistant") {
    const text = event.text.trim();
    if (text.length > 0) report({ kind: "message", text });
    return;
  }
  if (event.type === "tool-start") {
    report({ kind: "tool", name: event.call.name, summary: summariseToolCall(event.call) });
  }
}

/** The most identifying argument of a call, for a one-line progress entry. */
export function summariseToolCall(call: ToolCallRequest): string {
  let args: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(call.arguments);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "";
    args = parsed as Record<string, unknown>;
  } catch {
    // A model can emit broken JSON; the loop refuses the call. The summary stays empty rather than echoing
    // the broken string, which the tool-end event already carries.
    return "";
  }
  for (const key of ["command", "path", "query", "pattern", "cwd", "url", "selector", "name"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      const line = value.split("\n")[0] ?? value;
      return line.length > 200 ? `${line.slice(0, 197)}…` : line;
    }
  }
  return "";
}

/**
 * The progress note for an instruction the loop just received (§12).
 *
 * Bounded to the protocol's payload limit because the host turns this into a `PROGRESS` event, and
 * `worker-protocol.ts` refuses one longer than `MAX_EVENT_TEXT` — which would surface as a "refused" event
 * about a delivery that actually worked. The text the loop receives is the untruncated instruction.
 */
function instructionNote(text: string): string {
  const prefix = "Instruction from the foreground agent: ";
  const room = MAX_EVENT_TEXT - prefix.length;
  const shown = text.length > room ? `${text.slice(0, room - 1)}…` : text;
  return `${prefix}${shown}`;
}

/**
 * The subagent's system prompt.
 *
 * Written here rather than with `buildSystemPrompt` on purpose. That prompt lists the create/modify
 * procedures by *tool name* (`scaffold_project`, `install_dependencies`, `build_project`,
 * `ensure_netlify_config`, `publish_preview`) — every one of which a subagent does not have. A prompt that
 * names a tool the run does not offer teaches the model to call it; `session.ts` says so in its first
 * paragraph, and the same rule applies to a subagent.
 */
export function subagentPrompt(root: string, tools: readonly AgentTool[]): string {
  const list =
    tools.length === 0
      ? "You have been given no tools, so you cannot change anything."
      : [
          "The tools available to you, and what each is for:",
          ...tools.map((tool) => `- \`${tool.definition.name}\` — ${tool.definition.description}`),
        ].join("\n");
  return [
    "You are a subagent working on one task delegated by Larpable's foreground agent.",
    "",
    `You work inside \`${root}\`. Every path you pass to a tool is workspace-relative (\`src/App.tsx\`) or absolute inside that directory. Other agents may be working in parallel elsewhere in this workspace: stay inside your own directory, and do not try to merge, rebase or coordinate with them.`,
    "",
    "You cannot delegate: there is no tool for it, and the foreground agent is the one that decides what is integrated.",
    "",
    "Use the specific tool rather than a shell command where one exists, and read a file before you edit it.",
    "",
    "When you are finished, say plainly what you changed (which files), what you ran (which commands, and what they printed), and anything that blocked you. Do not claim a test passed unless you ran it and read its output, and do not claim a build succeeded.",
    "",
    list,
  ].join("\n");
}

/** Bound on the summary the host carries into the task tree and the parent's report. */
const SUMMARY_LIMIT = 600;

function summarise(loop: AgentRunResult, worktree: WorktreePlan | null): string {
  const text = loop.text.trim();
  const head =
    text.length === 0
      ? "The subagent produced no text: its loop ended without a final message."
      : text.length > SUMMARY_LIMIT
        ? `${text.slice(0, SUMMARY_LIMIT)}…`
        : text;
  const where = worktree === null ? "the shared project tree" : `its worktree (${worktree.branch})`;
  return `${head}\n\n(Worked in ${where}; the loop ended: ${loop.stop}.)`;
}

function integrationHint(worktree: WorktreePlan | null, root: string): string {
  if (worktree === null) {
    return `This run had no worktree, so its changes are in ${root} already: review them in place before continuing.`;
  }
  return `Review branch "${worktree.branch}" (${worktree.path}) against the base ref and merge it deliberately; nothing was merged or committed by this run on your behalf.`;
}

/** No tests: the honest empty report. */
export function emptyTests(): SubagentTestReport {
  return { executed: [], passed: 0, failed: 0 };
}

/**
 * Commands that are (probably) a test run, from the arguments the model supplied.
 *
 * Deliberately not a claim about the *project*: it matches the command the model actually ran, and a false
 * positive can only inflate `executed`, never `passed` — which is why the default report keeps the counts at
 * zero and says so.
 */
const TEST_COMMAND = /\b(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test\b|\b(?:vitest|jest|mocha|pytest|playwright\s+test|bun\s+test)\b/;

/**
 * Test evidence derived from what the loop actually executed (§10).
 *
 * This is the default because a runner that cannot see the project's test reporter must not invent counts.
 * What it *can* see is the tool call: an `execute_command` that the guest ran to exit status 0 with a
 * test-looking command line. So `executed` is real, and `passed`/`failed` stay 0 — which
 * `classifyResult` reads as "tests were executed but none passed, so the run may have matched no tests at
 * all" and therefore as `partial`, never `completed`. That is the correct answer: unparsed output is not
 * verification. A caller that parses the reporter supplies `options.tests` and gets real counts.
 */
export function testsFrom(input: {
  taskId: string;
  root: string;
  executions: readonly ToolExecution[];
}): SubagentTestReport {
  const executed: string[] = [];
  for (const execution of input.executions) {
    if (execution.name !== "execute_command" || !execution.ok) continue;
    const command = commandOf(execution);
    if (command === null || !TEST_COMMAND.test(command)) continue;
    if (!executed.includes(command)) executed.push(command);
  }
  return { executed, passed: 0, failed: 0 };
}

/**
 * The command an `execute_command` execution actually ran.
 *
 * Read from the tool's own `data.command`, which the tool sets from the arguments it ran — not from the
 * content, which is prose and could be reworded. The content is only a fallback for a caller that supplies
 * an execution from somewhere else.
 */
function commandOf(execution: ToolExecution): string | null {
  const data = execution.data;
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    const command = (data as Record<string, unknown>).command;
    if (typeof command === "string" && command.trim().length > 0) return command.trim();
  }
  const first = execution.content.split("\n")[0] ?? "";
  const match = /^`([^`]+)`/.exec(first);
  return match?.[1] ?? null;
}

/** What the test report means, in words the parent can act on (§10). */
export function describeTestEvidence(tests: SubagentTestReport): readonly string[] {
  if (tests.executed.length === 0) {
    return ["No test command was run, so this work is unverified: do not describe it as tested."];
  }
  if (tests.passed === 0 && tests.failed === 0) {
    return [
      `Ran ${tests.executed.join(", ")} but this runner does not parse a test reporter, so no pass or fail count is claimed. Treat the work as unverified.`,
    ];
  }
  return [];
}

/** What git said about the run, or why it could not say. Never throws (§13.3). */
export interface GitFacts {
  changedFiles: readonly string[];
  commits: readonly string[];
  findings: readonly string[];
}

/**
 * Read the run's evidence out of git.
 *
 * Three queries, and each is independent: one failing does not zero the others' results, and its reason is
 * reported rather than swallowed. `git status` runs *inside the worktree* (that is where the subagent's
 * uncommitted work is); the diff and the log run against the parent repository with the branch named
 * explicitly, because inside a worktree `HEAD` is the branch itself and `<baseRef>..HEAD` would be empty.
 */
export async function collectGitFacts(input: {
  git: GitPort;
  parentRoot: string;
  worktree: WorktreePlan | null;
  baseRef: string;
  signal?: AbortSignal;
}): Promise<GitFacts> {
  const workCwd = input.worktree?.path ?? input.parentRoot;
  const target = input.worktree?.branch ?? "HEAD";
  const findings: string[] = [];
  const changed = new Set<string>();

  if (input.worktree === null) {
    findings.push(
      `No worktree was allocated, so this run worked in the shared tree (${input.parentRoot}) and its commits were not attributed to it.`,
    );
  }

  // `-z` on both: NUL-separated, so git never quotes and never escapes a path. A path that cannot be decoded
  // is dropped and named in `findings`, never returned as a plausible-but-wrong path — see the module comment.
  const status = await runGit(input.git, ["status", "--porcelain", "-z"], workCwd, input.signal);
  if (!status.ok) {
    findings.push(`Could not read \`git status\` in ${workCwd}, so no changed files are reported: ${status.reason}`);
  } else {
    for (const path of parsePorcelainChanges(status.stdout, (problem) =>
      findings.push(`Could not decode a path from \`git status --porcelain -z\` in ${workCwd}, so it is not reported: ${problem}.`),
    )) {
      changed.add(path);
    }
  }

  const diff = await runGit(
    input.git,
    ["diff", "--name-only", "-z", input.baseRef, target],
    input.parentRoot,
    input.signal,
  );
  if (!diff.ok) {
    findings.push(
      `Could not diff ${input.baseRef} against ${target}, so committed changes are not listed among the changed files: ${diff.reason}`,
    );
  } else {
    for (const path of parseNameList(diff.stdout, (problem) =>
      findings.push(
        `Could not decode a path from \`git diff --name-only -z ${input.baseRef} ${target}\`, so it is not reported: ${problem}.`,
      ),
    )) {
      changed.add(path);
    }
  }

  const log = await runGit(
    input.git,
    ["log", "--format=%H", `${input.baseRef}..${target}`],
    input.parentRoot,
    input.signal,
  );
  const commits: string[] = [];
  if (!log.ok) {
    findings.push(`Could not list commits in ${input.baseRef}..${target}, so none are reported: ${log.reason}`);
  } else {
    commits.push(...parseCommitList(log.stdout));
  }

  return { changedFiles: [...changed].sort(), commits, findings };
}

type GitOk = { ok: true; stdout: string };
type GitFailure = { ok: false; reason: string };

/** Run one git command, turning both a non-zero exit and a thrown port into a reason. */
async function runGit(
  git: GitPort,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<GitOk | GitFailure> {
  try {
    const result = await git.run(args, {
      cwd,
      ...(signal === undefined ? {} : { signal }),
    });
    if (result.code !== 0) {
      const said = result.stderr.trim() || result.stdout.trim() || `git exited ${String(result.code)}`;
      return { ok: false, reason: said };
    }
    return { ok: true, stdout: result.stdout };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * ## Reading paths out of git, and why this is the shape it is
 *
 * A real guest (git 2.47.3, `docs/evidence/prd09-guest-git.md` on branch `origin/evidence/prd09-guest-git`)
 * measured three ways the old parsers returned paths that *do not exist*: `\t` decoded to the letter `t`,
 * octal escapes were never decoded (so every non-ASCII path came back as digits — `\303\257` → `303257`),
 * and the rename arrow was found with `lastIndexOf(" -> ")` on already-unquoted text, which both split a
 * rename whose *destination* contains ` -> ` and invented a rename for a path that merely contains one.
 *
 * **Decision: ask git for NUL-separated output (`-z`) rather than get the unquoting right.** With `-z` git
 * never quotes a path and never escapes a byte; the separator is NUL, which cannot occur in a path. So the
 * three defects stop being possible *by construction* instead of being handled by a cleverer parser: there is
 * no quoting grammar to get wrong, no arrow to disambiguate, and no trimming pass that can eat a real leading
 * or trailing space. A parser that has to be correct about `\a\b\f\n\r\t\v`, `\\`, `\"` and three-digit octal
 * sequences, run as *bytes* and then decoded as UTF-8, is a parser that will be wrong again the next time
 * somebody edits it. This is also the form `git` documents for machine consumption.
 *
 * Measured against real git 2.53, because the field order differs between the two `-z` forms and guessing it
 * is exactly the kind of mistake this change exists to remove:
 *
 * - `git status --porcelain -z` emits, for a rename, **destination first, then source**:
 *   `R  <dest>\0<source>\0` (`\\0` = NUL). The non-`-z` form of the same record is `<source> -> <dest>`.
 * - `git diff --name-only -z` emits **one** path per record even for a rename (the destination), so no
 *   pairing is needed there; `git diff --name-status -z` is the form that pairs, and there it is
 *   **source first, then destination** — the opposite of porcelain. `collectGitFacts` uses `--name-only`,
 *   so it sees one field per record and the ordering trap does not apply to it.
 *
 * **The line parsers stay correct too**, because the exported functions are public API: the evidence probe
 * feeds them real non-`-z` stdout, and a caller may hand in output captured from a plain
 * `git status --porcelain`. So each parser detects the form (a NUL means `-z`; git never puts a NUL in a path,
 * and always NUL-terminates its `-z` output) and handles both, sharing one strict decoder. What it no longer
 * does is *guess*: a field that cannot be decoded is dropped and reported through `onProblem`, never replaced
 * by a plausible-but-wrong path — returning a wrong path is the bug being fixed.
 */

/** The escapes git's C-style quoting can contain, as bytes. Everything else must be a `\NNN` octal byte. */
const GIT_PATH_ESCAPES: Readonly<Record<string, number>> = {
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
  "\\": 0x5c,
  '"': 0x22,
};

/** Called with a human-readable reason whenever a path is dropped instead of returned mangled. */
export type GitPathProblem = (message: string) => void;

/**
 * Decode one path field of git's *non*-`-z` output: quoted (`"a\tb"`) or bare (`src/a.ts`).
 *
 * The quoted form is `git`'s C-style quoting: the escapes in `GIT_PATH_ESCAPES`, everything else skipped as a
 * three-digit `<octal>` byte. The bytes are assembled and decoded as UTF-8 as a *sequence* — decoding each
 * escape on its own would turn the two bytes of `ï` into two Latin-1 characters, which is the second defect
 * from the guest report wearing a different hat.
 *
 * Returns `null` and calls `onProblem` when the field is malformed (an unknown escape, a short octal, a missing
 * closing quote) or the bytes are not valid UTF-8: a path that cannot be named exactly is not reported at all.
 *
 * `-z` output needs none of this, and is used for the live commands; this exists for the exported parsers,
 * which are still handed line-form output.
 */
export function unquoteGitPath(field: string, onProblem?: GitPathProblem): string | null {
  const startsQuoted = field.startsWith('"');
  const endsQuoted = field.endsWith('"');
  const encoder = new TextEncoder();
  // git quotes a name containing a quote, a backslash, a control character or (with the default
  // `core.quotePath`) a byte above 0x7f, so a bare field can never begin or end with `"`. Half a quote pair is
  // therefore a truncated record, not a name — reporting it is the whole rule this change is about.
  if (startsQuoted !== endsQuoted || (startsQuoted && field.length < 2)) {
    return fail(field, "an unbalanced quote", onProblem);
  }
  // A bare field is literal: git cannot print a quote, a backslash or a control character bare, so there is
  // nothing to unescape, and unescaping anyway would corrupt a name that legitimately contains a backslash.
  // It is still checked for bytes the transport already lost (see `decodeBytes`).
  if (!startsQuoted) return decodeBytes([...encoder.encode(field)], field, onProblem);
  const inner = field.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const char = inner[i] ?? "";
    if (char !== "\\") {
      for (const byte of encoder.encode(char)) bytes.push(byte);
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) return fail(field, "a trailing backslash", onProblem);
    const named = GIT_PATH_ESCAPES[next];
    if (named !== undefined) {
      bytes.push(named);
      i += 1;
      continue;
    }
    const octal = inner.slice(i + 1, i + 4);
    if (!/^[0-7]{3}$/.test(octal)) return fail(field, `the escape \\${next}`, onProblem);
    bytes.push(Number.parseInt(octal, 8));
    i += 3;
  }
  return decodeBytes(bytes, field, onProblem);
}

/** Decode a byte sequence as UTF-8, refusing to hand back replacement characters as if they were names. */
function decodeBytes(bytes: readonly number[], field: string, onProblem?: GitPathProblem): string | null {
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return fail(field, "bytes that are not valid UTF-8", onProblem);
  }
  // The guest transport decodes its stdout with a non-fatal decoder, so a non-UTF-8 byte reaches us as U+FFFD
  // and the original byte is already lost. Reporting that is honest; returning `na?ve` is not.
  if (decoded.includes("\uFFFD")) return fail(field, "bytes that are not valid UTF-8", onProblem);
  return decoded;
}

function fail(field: string, reason: string, onProblem?: GitPathProblem): null {
  onProblem?.(`${reason} in ${JSON.stringify(field)}`);
  return null;
}

/** True when `stdout` is `-z` output: git never writes a NUL into a path, and always NUL-terminates. */
function isNulSeparated(stdout: string): boolean {
  return stdout.includes("\u0000");
}

/**
 * Split a non-`-z` porcelain path field into its source and destination halves, honouring git's quoting.
 *
 * The separator git writes is the literal ` -> ` *between two fields*, and it quotes each field that needs it
 * independently (`"a b" -> plain.txt`, `plain.txt -> "dest -> arrow.txt"`). So the only faithful reading is a
 * quote-aware scan for the first ` -> ` outside quotes — the old code searched the already-unquoted text with
 * `lastIndexOf`, which was wrong in both directions.
 *
 * This is safe because of an invariant measured on real git rather than assumed: `git status --porcelain`
 * quotes any path containing a space, and ` -> ` contains one, so an *unquoted* field can never contain the
 * separator.
 */
function splitRenameField(rest: string): { unchanged: string } | { source: string; destination: string } {
  let inQuote = false;
  for (let i = 0; i < rest.length; i += 1) {
    const char = rest[i];
    if (inQuote) {
      if (char === "\\") i += 1;
      else if (char === '"') inQuote = false;
      continue;
    }
    if (char === '"') {
      inQuote = true;
      continue;
    }
    if (rest.startsWith(" -> ", i)) {
      return { source: rest.slice(0, i), destination: rest.slice(i + 4) };
    }
  }
  return { unchanged: rest };
}

/**
 * Paths from `git status --porcelain [-z]` (`XY <path>`, or a two-path record for a rename or copy).
 *
 * The new path is what the parent needs to review, so a rename reports where the file is now. That ordering is
 * *the opposite* in the two forms — `<source> -> <destination>` in the line form, `<destination>\0<source>\0`
 * with `-z` — which is measured, not remembered, and is why both forms are parsed separately instead of one
 * being bent into the other.
 *
 * `onProblem` receives a reason for every path dropped rather than returned mangled.
 */
export function parsePorcelainChanges(stdout: string, onProblem?: GitPathProblem): string[] {
  return isNulSeparated(stdout) ? parsePorcelainNul(stdout, onProblem) : parsePorcelainLines(stdout, onProblem);
}

/** `git status --porcelain -z`: `XY <path>\0`, and for a rename/copy `XY <destination>\0<source>\0`. */
function parsePorcelainNul(stdout: string, onProblem?: GitPathProblem): string[] {
  const fields = stdout.split("\u0000");
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    const entry = fields[i] ?? "";
    if (entry.length === 0) continue;
    if (entry.length < 3) {
      // `XY` with no separator, or a truncated record: not a path this parser can name.
      onProblem?.(`a \`git status --porcelain -z\` record shorter than three characters: ${JSON.stringify(entry)}`);
      continue;
    }
    const status = entry.slice(0, 2);
    const paired = status[0] === "R" || status[0] === "C";
    // The source path is the next NUL-separated field. It is consumed either way, so a record cannot be
    // mistaken for the following one; only the destination is reported (where the file is now).
    if (paired) i += 1;
    const field = entry.slice(3);
    // No quoting in `-z`, so the only way this fails is bytes the transport already replaced with U+FFFD.
    const decoded = decodeBytes([...new TextEncoder().encode(field)], field, onProblem);
    if (decoded !== null) paths.push(decoded);
  }
  return [...new Set(paths)];
}

/** `git status --porcelain`: one line per record, `XY <path>`, or `XY <source> -> <destination>`. */
function parsePorcelainLines(stdout: string, onProblem?: GitPathProblem): string[] {
  const paths: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim().length === 0) continue;
    if (line.length < 3) {
      onProblem?.(`a \`git status --porcelain\` line shorter than three characters: ${JSON.stringify(line)}`);
      continue;
    }
    // Exactly the three bytes git writes before a path: two status characters and one space. No `.trim()`,
    // which is what used to eat a path beginning with a space.
    const rest = line.slice(3);
    const split = splitRenameField(rest);
    const field = "unchanged" in split ? split.unchanged : split.destination;
    const decoded = unquoteGitPath(field, onProblem);
    // A rename's *destination* that cannot be decoded drops the whole record: falling back to the source would
    // report the file at a path it no longer has.
    if (decoded !== null && decoded.length > 0) paths.push(decoded);
  }
  return [...new Set(paths)];
}

/**
 * Paths from `git diff --name-only [-z]`: one path per record, `/`-separated, already relative to the repo root.
 *
 * `-z` records are NUL-terminated and take no trimming at all. The line form needs `\r` stripped for a CRLF
 * checkout, and must not be trimmed either: git prints a name with a leading or trailing space *unquoted* here
 * (`git diff --name-only` quotes only quotes, backslashes, control characters and — with the default
 * `core.quotePath`) bytes above 0x7f), so trimming would silently rewrite the name.
 */
export function parseNameList(stdout: string, onProblem?: GitPathProblem): string[] {
  const paths = new Set<string>();
  if (isNulSeparated(stdout)) {
    for (const field of stdout.split("\u0000")) {
      if (field.length === 0) continue;
      const decoded = decodeBytes([...new TextEncoder().encode(field)], field, onProblem);
      if (decoded !== null) paths.add(decoded);
    }
    return [...paths];
  }
  for (const raw of stdout.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length === 0) continue;
    const decoded = unquoteGitPath(line, onProblem);
    if (decoded !== null) paths.add(decoded);
  }
  return [...paths];
}

/** Full commit hashes from `git log --format=%H`, refusing anything that is not one. */
export function parseCommitList(stdout: string): string[] {
  const commits: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (/^[0-9a-f]{7,40}$/.test(line) && !commits.includes(line)) commits.push(line);
  }
  return commits;
}

/**
 * A `GitPort` over the guest's own shell.
 *
 * `executeArgv` rather than a shell string: a branch name or a path is model- and task-derived text, and a
 * shell would reinterpret it. This is the port the session hands both to the worktree allocator and to this
 * runner, so "where the work happened" and "what git says about it" go through one code path (§17: all shell
 * operations through the authorised environment).
 *
 * The commands are run as the Linux user, so no `-C` is needed: the guest's `cwd` option is the same door the
 * rest of the tools use.
 */
export function environmentGitPort(environment: ExecutionEnvironment): GitPort {
  /**
   * Wait for the boot-time git acquisition before the *first* git command.
   *
   * `initialize()` starts that install in the background (it is ~5 minutes on a cold disk, so
   * awaiting it would make every boot five minutes slower — see `src/env/git-provision.ts`). The
   * consequence is a real race: a user can ask for a subagent before the install has finished, and
   * without this gate every `git` call would fail during the install and the task would be
   * classified as "no git here" — degrading to an unisolated run for a machine that is about to
   * have a perfectly good git.
   *
   * So the first command waits. `environment.ensureGit` is idempotent and resolves immediately once
   * the state is `present`, so this costs nothing after the first call, and it is read through the
   * `ExecutionEnvironment` interface rather than `UnkernelEnvironment` so a fake environment without
   * git simply does not have the method.
   *
   * A failed acquisition is **not** an error here: it means there is no git, which is exactly what
   * the git command below then reports, and `isMissingRepository` decides what to do about it.
   */
  const ensureGit = (environment as { ensureGit?: () => Promise<unknown> }).ensureGit;
  let gitReady: Promise<void> | null = null;
  const waitForGit = async (): Promise<void> => {
    if (typeof ensureGit !== "function") return;
    gitReady ??= ensureGit.call(environment).then(
      () => undefined,
      () => undefined,
    );
    await gitReady;
  };

  return {
    async run(args, options) {
      await waitForGit();
      const result = await environment.executeArgv("git", args, {
        cwd: options.cwd,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      return { code: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr };
    },
  };
}

/**
 * The facts `review_integration` needs, read from the guest (PRD 09 §11).
 *
 * This is what turns §11's tool from "implemented and tested" into "offered to the model". Without a probe
 * the session has no `integration` port, the tool is never built, and the foreground agent merges subagent
 * branches blind — which is the exact failure mode §11 exists to prevent.
 *
 * ## Why each fact may be *absent* rather than empty
 *
 * `integration.ts` distinguishes "checked and clean" from "could not check", and it can only do that if this
 * probe refuses to invent answers. So every read that fails yields `undefined` for that field, never `[]` and
 * never `""`. An empty `ancestorsOfHead` would be a claim that the head commit has no ancestors, which is
 * only true of the root commit; an empty `changedFiles` would be a claim that a branch changed nothing.
 *
 * ## Which branch is "the foreground"
 *
 * `headCommit` is whatever `HEAD` is in the parent repository at the moment of the review — the branch the
 * user is on. `ancestorsOfHead` is its full ancestry, so a candidate cut before a later commit on HEAD is
 * reported stale. `baseRef` is deliberately *not* used as the head: it is the branch subagents were cut from,
 * which is often older than HEAD.
 */
export function environmentIntegrationProbe(input: {
  git: GitPort;
  parentRoot: string;
  host: SubagentHost;
  baseCommitOf: (taskId: string) => string | null;
  /** Paths this project treats as shared and generated. Supplied by the caller, never guessed here. */
  generatedPaths?: readonly string[];
}): IntegrationFactsProbe {
  return async (taskIds) => {
    const head = await runGit(input.git, ["rev-parse", "HEAD"], input.parentRoot, undefined);
    if (!head.ok) return null;

    const ancestors = await runGit(input.git, ["rev-list", head.stdout.trim()], input.parentRoot, undefined);
    // Absent, not empty, when the read fails: an empty list means "the root commit", which is a claim.
    const ancestorsOfHead = ancestors.ok ? parseCommitList(ancestors.stdout) : undefined;

    const candidates: IntegrationCandidate[] = [];
    for (const taskId of taskIds) {
      const task = input.host.tree().find((entry) => entry.id === taskId);
      // A task with no result cannot be reviewed, and `integration.ts` refuses to plan one anyway. Skipping
      // it here rather than inventing a placeholder is what keeps `review_integration` from reporting on a
      // branch nobody produced.
      if (task === undefined || task.result === null) continue;
      const branch = input.host.branches().get(taskId);
      if (branch === undefined) continue;
      candidates.push({ result: task.result, branch, baseCommit: input.baseCommitOf(taskId) });
    }

    return {
      headCommit: head.stdout.trim(),
      candidates,
      ...(ancestorsOfHead === undefined ? {} : { ancestorsOfHead }),
      ...(input.generatedPaths === undefined ? {} : { generatedPaths: input.generatedPaths }),
    };
  };
}
