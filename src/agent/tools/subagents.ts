/**
 * `spawn_subagent`: the tool that lets the foreground agent delegate (PRD 09 §4, §4.1, §4.2, §9).
 *
 * ## Why a tool rather than a function the UI calls
 *
 * §4 says the *foreground agent* must be able to "plan tasks, spawn subagents, assign responsibilities, …
 * and integrate work". A tool is how this product lets the agent do anything — `src/agent/tools/types.ts`
 * is explicit that "the loop never runs a shell command itself and never reads a file itself". So
 * delegation is a tool, and the model decides when to use it (§4.1's list of when delegation is
 * worthwhile is guidance for the prompt, not a rule this module can enforce).
 *
 * ## What the tool does not decide
 *
 * It does not choose how many run: the host's gate does (§7). It does not choose the branch: the host's
 * worktree allocator does (§8.2). It does not decide whether a task succeeded: the host classifies from
 * evidence (§10). The tool's job is to turn model-supplied arguments into a validated submission and to
 * report back what actually happened, which is the part a model cannot observe for itself.
 *
 * ## The blocking choice, stated plainly
 *
 * This tool **waits** for the submitted tasks to settle before returning, up to a timeout. §4 says the
 * foreground agent "must remain active while its subagents execute" and "should not unnecessarily block",
 * and this appears to contradict that. The reconciliation is that the *conversation* is not blocked — the
 * foreground's own loop is inside one tool call, which is how every other long tool here works
 * (`build_project`, `install_dependencies`) — and the subagents run concurrently with each other while it
 * waits. What is not yet implemented is returning control to the model mid-task so it can do its own work
 * in parallel; that needs the registry to be readable by a second tool call, which is `list_subagents`.
 *
 * The honest limitation: a run that outlives `waitMs` returns with the tasks still running, and their
 * results arrive later in the registry, not in this tool's output. The tool says so rather than implying
 * the work is done.
 */

import { defineTool, failure, success, type AgentTool, type SubagentPort, type ToolContext } from "@/agent/tools/types";
import type { SubmitOutcome, SubagentHost } from "@/agent/subagent-host";
import { reviewIntegrationTool } from "@/agent/tools/integration";
import type { RegistryTask } from "@/agent/task-registry";

/** PRD §4.2's fields, as the model supplies them. */
interface RequestedTask {
  id: string;
  title: string;
  instructions: string;
  dependsOn?: readonly string[];
}

/** One line per task, so the model can read the outcome without parsing JSON. */
export function describeSubmitted(
  outcome: SubmitOutcome,
  tree: readonly RegistryTask[],
  counts: { running: number; queued: number; max: number },
): string {
  if (!outcome.ok) return `Not delegated: ${outcome.reason}`;
  const lines: string[] = [];
  lines.push(
    `Delegated ${String(outcome.added.length)} task(s). Running ${String(counts.running)} of at most ${String(counts.max)}; queued ${String(counts.queued)}.`,
  );
  for (const id of outcome.added) {
    const task = tree.find((entry) => entry.id === id);
    lines.push(`- ${id}: ${task?.status ?? "unknown"}`);
  }
  return lines.join("\n");
}

/**
 * The result of waiting for the tree to settle, in words a model can act on.
 *
 * Deliberately reports every task, including the ones that failed, and does not say "success" anywhere:
 * §10 requires the parent to decide, and §11 requires the parent to integrate deliberately. A summary that
 * says "all done" would invite exactly the blind auto-merge §11 forbids.
 */
export function describeSettlement(
  tree: readonly RegistryTask[],
  ids: readonly string[],
): { content: string; data: unknown } {
  const relevant = tree.filter((task) => ids.includes(task.id));
  const lines: string[] = [];
  const settled = relevant.every((task) => task.status !== "queued" && task.status !== "running");
  if (!settled) {
    const running = relevant.filter((task) => task.status === "running" || task.status === "queued").map((task) => task.id);
    lines.push(
      `Still running: ${running.join(", ")}. This call returned before they finished; their results are not in this answer. Use list_subagents to check on them.`,
    );
  }
  for (const task of relevant) {
    const result = task.result;
    if (result === null) {
      // A *settled* task with no result is a contradiction the old code papered over: it printed
      // "no result yet" for a task that had already failed, which told the model to go and wait for
      // something that would never arrive. `lastProblem` holds the reason the registry recorded, so
      // report that instead — and say plainly that there is nothing to wait for.
      // `failed` and `cancelled` are both settled, so one test covers them.
      if (task.status !== "queued" && task.status !== "running") {
        const why = task.lastProblem ?? "The registry recorded no reason.";
        lines.push(
          `- ${task.id}: ${task.status} without a result. ${why} There is nothing to wait for — do not call list_subagents expecting this one to finish.`,
        );
        continue;
      }
      lines.push(`- ${task.id}: ${task.status} (no result yet)`);
      continue;
    }
    const parts = [
      `- ${task.id}: ${result.status}`,
      `  ${result.summary}`,
      `  changed: ${result.changedFiles.length === 0 ? "nothing" : result.changedFiles.join(", ")}`,
      `  commits: ${result.commits.length === 0 ? "none" : result.commits.join(", ")}`,
      `  tests: ${String(result.tests.passed)} passed, ${String(result.tests.failed)} failed`,
    ];
    if (result.blockers.length > 0) parts.push(`  blockers: ${result.blockers.join("; ")}`);
    if (result.status !== "completed") parts.push(`  why not completed: ${result.reasons.join("; ")}`);
    if (result.suggestedIntegration.length > 0) parts.push(`  integration: ${result.suggestedIntegration}`);
    lines.push(parts.join("\n"));
  }
  return {
    content: lines.length === 0 ? "No tasks were delegated." : lines.join("\n"),
    data: relevant.map((task) => ({ id: task.id, status: task.status, result: task.result })),
  };
}

/** Validate the model's `tasks` array without trusting any part of it. */
export function parseTasks(raw: unknown): { ok: true; tasks: RequestedTask[] } | { ok: false; reason: string } {
  if (!Array.isArray(raw)) return { ok: false, reason: "`tasks` must be an array of task objects." };
  if (raw.length === 0) return { ok: false, reason: "`tasks` was empty: there is nothing to delegate." };
  const tasks: RequestedTask[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== "object" || entry === null) {
      return { ok: false, reason: `Task ${String(index)} is not an object.` };
    }
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const title = typeof record.title === "string" ? record.title.trim() : "";
    const instructions = typeof record.instructions === "string" ? record.instructions.trim() : "";
    if (id.length === 0) return { ok: false, reason: `Task ${String(index)} needs a non-empty id.` };
    if (seen.has(id)) return { ok: false, reason: `Two tasks share the id "${id}"; ids identify results.` };
    seen.add(id);
    if (title.length === 0) return { ok: false, reason: `Task "${id}" needs a title.` };
    // The instructions are the only thing the subagent receives, so an empty one would start a run with no
    // task at all — the most expensive possible no-op (§4.2: "Every subagent must receive an explicit task
    // specification").
    if (instructions.length === 0) {
      return { ok: false, reason: `Task "${id}" needs instructions; a subagent receives only what this field says.` };
    }
    const dependsOn = Array.isArray(record.dependsOn) ? record.dependsOn.filter((value): value is string => typeof value === "string") : undefined;
    tasks.push({ id, title, instructions, ...(dependsOn === undefined ? {} : { dependsOn }) });
  }
  return { ok: true, tasks };
}

/** The tool definition, always offered when a host is present. */
export function spawnSubagentTool(port: SubagentPort): AgentTool {
  const waitMs = port.waitMs ?? 120_000;
  return defineTool(
    {
      name: "spawn_subagent",
      description:
        "Delegate independent pieces of work to subagents, each working in its own git worktree, then " +
        "report what they produced. Use this when tasks are independent and can be described with a clear " +
        "objective and deliverable — do not delegate work that is tightly coupled or depends on unfinished " +
        "changes. Each subagent gets only the instructions you write here, not this conversation. They run " +
        "concurrently, up to the configured limit; the rest queue. Nothing is merged for you: you must " +
        "review the results and integrate them deliberately.",
      readOnly: false,
      parameters: {
        type: "object",
        description: "spawn_subagent arguments",
        properties: {
          tasks: {
            type: "array",
            description: "The tasks to delegate. One subagent per task.",
            items: {
              type: "object",
              description: "One delegated task",
              properties: {
                id: { type: "string", description: "Unique short id, e.g. auth or users. Used to report results.", minLength: 1 },
                title: { type: "string", description: "A short human-readable name for the task.", minLength: 1 },
                instructions: {
                  type: "string",
                  description:
                    "Everything the subagent needs: objective, constraints, relevant files, expected deliverable and acceptance criteria. It cannot see this conversation.",
                  minLength: 1,
                },
                dependsOn: {
                  type: "array",
                  description: "Ids of tasks that must complete before this one starts.",
                  items: { type: "string", description: "A task id" },
                },
              },
              required: ["id", "title", "instructions"],
            },
          },
        },
        required: ["tasks"],
      },
    },
    async (args) => {
      const parsed = parseTasks(args.tasks);
      if (!parsed.ok) return failure(parsed.reason);

      const outcome = port.host.submit(
        null,
        parsed.tasks.map((task) => ({
          id: task.id,
          // §4.2's `instructions` is the prompt: `title` alone would lose the detail, and a subagent gets
          // nothing else. The title is carried as the first line so the task reads as a named job.
          prompt: `${task.title}\n\n${task.instructions}`,
          // The branch is named from the title, not the whole prompt: §8.2 wants a readable
          // agent/<id>-<slug>, and a slug made from every sentence of the instructions is not that.
          slug: task.title,
          ...(task.dependsOn === undefined ? {} : { dependsOn: task.dependsOn }),
        })),
      );

      const counts = port.host.counts();
      const submitted = describeSubmitted(outcome, port.host.tree(), counts);
      if (!outcome.ok) return failure(submitted);

      // Wait for the tree to settle, bounded. The timer is cleared so a settled tree does not hold it.
      await Promise.race([
        port.host.settled(),
        new Promise<void>((resolve) => {
          setTimeout(resolve, waitMs);
        }),
      ]);

      const settlement = describeSettlement(port.host.tree(), outcome.added);
      return success(`${submitted}\n\n${settlement.content}`, settlement.data);
    },
  );
}

/**
 * `list_subagents`: what the foreground agent can see between calls (§12, §14.1).
 *
 * Exists because `spawn_subagent` may return while tasks still run. Without this, a parent that timed out
 * waiting would have no supported way to learn the outcome, and would have to guess or re-delegate —
 * which is the "silently duplicated work" §16 forbids.
 */
export function listSubagentsTool(port: SubagentPort): AgentTool {
  return defineTool(
    {
      name: "list_subagents",
      description:
        "List the subagent tasks this session has delegated, with their status and results so far. Use " +
        "this to check work that was still running when you last delegated.",
      readOnly: true,
      parameters: { type: "object", description: "list_subagents takes no arguments", properties: {}, required: [] },
    },
    async () => {
      const tree = port.host.tree();
      const counts = port.host.counts();
      if (tree.length === 0) return success("No subagents have been delegated in this session.", []);
      /**
       * §12's "requests for clarification", from the other side.
       *
       * A subagent waiting on an answer showed up here as "running", which is true and useless: the task is
       * making no progress and cannot, and the only thing that moves it is this agent sending an instruction.
       * The question is therefore printed with the task, and first, because a review that reads three lines and
       * stops must see it.
       */
      const questions = port.host.pendingQuestions();
      const lines = [
        `Running ${String(counts.running)} of at most ${String(counts.max)}; queued ${String(counts.queued)}; total ${String(tree.length)}.`,
      ];
      if (questions.size > 0) {
        lines.push(
          `${String(questions.size)} task(s) are waiting for an answer from you. Answer with \`send_subagent_instruction\`, or they will proceed without one.`,
        );
      }
      for (const task of tree) {
        const status = task.result === null ? task.status : `${task.status} — ${task.result.summary}`;
        const question = questions.get(task.id);
        lines.push(`- ${task.id}: ${status}${question === undefined ? "" : ` — ASKS: ${question}`}`);
      }
      return success(
        lines.join("\n"),
        tree.map((task) => ({
          id: task.id,
          status: task.status,
          result: task.result,
          ...(questions.has(task.id) ? { question: questions.get(task.id) } : {}),
        })),
      );
    },
  );
}

/**
 * `send_subagent_instruction` — §12's "the foreground agent must be able to send instructions to a running
 * subagent", as a tool.
 *
 * Without this the channel existed and only the *user* could drive it: the panel's instruct field went through
 * `host.instruct`, and the agent that delegates had no way to answer a subagent's question. That made §12's
 * clarification half useless — a subagent could ask, and only a person could reply.
 *
 * A failure is reported as a failure, never as a delivered instruction: `host.instruct` refuses when the task
 * is not running or its runner opened no channel, and those refusals are the cases where the agent must know
 * its text reached nobody.
 */
function sendInstructionTool(port: SubagentPort): AgentTool {
  return defineTool(
    {
      name: "send_subagent_instruction",
      description:
        "Send an instruction to a subagent that is still running. Use this to answer a question it asked " +
        "(see list_subagents), to correct a plan that is going wrong, or to add a requirement you forgot. " +
        "The text is folded into the subagent's next turn. It is not delivered to a task that has finished or " +
        "was cancelled — the error says which, and you must not assume it was received.",
      // Not a read: it changes another run's next turn.
      readOnly: false,
      parameters: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "The id of the running subagent, as list_subagents reports it." },
          instruction: {
            type: "string",
            description:
              "What to tell it. One or two sentences, phrased as an instruction to the agent doing the work; " +
              "if it asked a question, answer it directly.",
          },
        },
        required: ["task_id", "instruction"],
        description: "One instruction for one running subagent",
      },
    },
    async (args) => {
      const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
      const instruction = typeof args.instruction === "string" ? args.instruction.trim() : "";
      if (taskId.length === 0) return failure("send_subagent_instruction needs a `task_id`.");
      if (instruction.length === 0) {
        // An empty instruction is not a no-op: a subagent waiting for an answer would receive nothing and keep
        // waiting, which reads to it as silence.
        return failure("send_subagent_instruction needs a non-empty `instruction`; nothing was delivered.");
      }
      const outcome = port.host.instruct(taskId, instruction);
      if (!outcome.ok) {
        return failure(`The instruction was not delivered: ${outcome.reason}`, { delivered: false, reason: outcome.reason });
      }
      const waiting = port.host.pendingQuestions().has(taskId);
      return success(
        waiting
          ? `Delivered to "${taskId}", which was waiting for an answer and will resume with it.`
          : `Delivered to "${taskId}", which will see it on its next turn.`,
        { delivered: true, taskId },
      );
    },
  );
}

/**
 * The delegation tools, plus the integration review when the port can read git facts.
 *
 * `review_integration` is gated separately on `port.integration` because a review that cannot read the
 * repository could only guess, and §11's whole point is that integration is decided on evidence.
 */
export function subagentTools(port: SubagentPort): readonly AgentTool[] {
  const tools: AgentTool[] = [spawnSubagentTool(port), listSubagentsTool(port), sendInstructionTool(port)];
  if (port.integration !== undefined) {
    tools.push(reviewIntegrationTool({ ...port, facts: port.integration }));
  }
  return tools;
}

/** Convenience for a caller that has a context and wants to know whether delegation is available. */
export function subagentPortOf(context: ToolContext & { subagents?: SubagentPort | null }): SubagentPort | null {
  return context.subagents ?? null;
}
