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
 *
 * ## What it does not do
 *
 * It does not commit anything. A subagent's changes stay in its worktree, uncommitted or committed by the
 * subagent's own `execute_command`; the parent reviews them (§11). It does not merge, clean up, or decide
 * whether the result is a success — `classifyResult` does that from the evidence returned here.
 */

import type { ExecutionEnvironment } from "@/env/execution";
import { toolsFor } from "@/agent/tools";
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

      const tools = (options.tools ?? subagentToolsFor)(context);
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

  const status = await runGit(input.git, ["status", "--porcelain"], workCwd, input.signal);
  if (!status.ok) {
    findings.push(`Could not read \`git status\` in ${workCwd}, so no changed files are reported: ${status.reason}`);
  } else {
    for (const path of parsePorcelainChanges(status.stdout)) changed.add(path);
  }

  const diff = await runGit(input.git, ["diff", "--name-only", input.baseRef, target], input.parentRoot, input.signal);
  if (!diff.ok) {
    findings.push(
      `Could not diff ${input.baseRef} against ${target}, so committed changes are not listed among the changed files: ${diff.reason}`,
    );
  } else {
    for (const path of parseNameList(diff.stdout)) changed.add(path);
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

/** Strip git's quotes from a path that needed them (a space, a non-ASCII byte). */
function unquoteGitPath(path: string): string {
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) {
    return path.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return path;
}

/**
 * Paths from `git status --porcelain` (`XY <path>`, or `XY <old> -> <new>` for a rename).
 *
 * The new path is what the parent needs to review, so a rename reports where the file is now.
 */
export function parsePorcelainChanges(stdout: string): string[] {
  const paths: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim().length === 0) continue;
    const rest = unquoteGitPath(line.slice(2).trim());
    if (rest.length === 0) continue;
    const arrow = rest.lastIndexOf(" -> ");
    paths.push(unquoteGitPath(arrow === -1 ? rest : rest.slice(arrow + 4)));
  }
  return paths;
}

/** Non-empty trimmed lines, deduplicated: the shape of `git diff --name-only`. */
export function parseNameList(stdout: string): string[] {
  const paths = new Set<string>();
  for (const raw of stdout.split("\n")) {
    const line = raw.replace(/\r$/, "").trim();
    if (line.length > 0) paths.add(unquoteGitPath(line));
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
  return {
    async run(args, options) {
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
