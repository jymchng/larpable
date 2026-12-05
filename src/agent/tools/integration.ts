/**
 * `review_integration`: how the foreground agent decides what to do with subagent results (PRD 09 §11).
 *
 * ## Why this is a review tool and not a merge tool
 *
 * §11 is a list of things the orchestrator **must not** do: it must not "automatically merge all subagent
 * changes into the main branch without review", must not "assume subagent completion means the changes are
 * ready", must not "allow overlapping changes to be merged without detection". So the tool's job is to make
 * the decision *legible* — conflicts, staleness, held results, an order, the checks that were not performed
 * — and then stop. There is deliberately no merge argument, no `--force` equivalent, and no code path here
 * that runs `git merge` at all. The foreground agent merges with the ordinary shell tools, having read this.
 *
 * That constraint is why the tool is one thin wrapper over `planIntegration`, which already owns the checks
 * (overlapping files, shared generated files, stale base, merge conflicts, conflicting commits) and already
 * refuses to plan for a result whose §10 status is not `completed`. Reimplementing any of that here would
 * give the product two integration policies that drift.
 *
 * ## What the caller must supply, and what happens when it cannot
 *
 * `planIntegration` needs facts the tool cannot invent: the current HEAD, each candidate's base commit,
 * whether branches are ancestors, which paths are generated, and which results the user approved. Every one
 * is read from the guest via the injected `GitPort`-shaped probe, and **a fact that cannot be read is
 * reported as not performed** rather than assumed. `integration.ts` already models that with
 * `NotPerformedCheck`, and this module surfaces those checks verbatim, because "no conflicts detected" from
 * a run that never looked is the exact lie §11 exists to prevent.
 */

import { defineTool, failure, success, type AgentTool } from "@/agent/tools/types";
import {
  conflictFreeVerdict,
  planIntegration,
  type IntegrationCandidate,
  type IntegrationFacts,
  type IntegrationPlan,
} from "@/agent/integration";
import type { SubagentPort } from "@/agent/tools/types";

/**
 * How the integration review reads the facts `planIntegration` needs.
 *
 * Returns `null` when the repository cannot be read at all (no guest, not a repo). A partial answer is
 * modelled by leaving fields absent, which `integration.ts` turns into `NotPerformedCheck` — the
 * distinction between "checked and clean" and "could not check" must survive to the model.
 */
export type IntegrationFactsProbe = (
  taskIds: readonly string[],
) => Promise<(Omit<IntegrationFacts, "candidates"> & { candidates: readonly IntegrationCandidate[] }) | null>;

/** What the tool needs beyond the host: a way to read git facts from the guest. */
export interface IntegrationPort extends SubagentPort {
  facts: IntegrationFactsProbe;
}

/** One line per step, in the order the foreground should act. */
export function describePlan(plan: IntegrationPlan): string {
  const lines: string[] = [plan.summary];

  if (plan.order.length > 0) {
    lines.push("", "Order:");
    for (const [index, entry] of plan.order.entries()) {
      lines.push(`${String(index + 1)}. ${entry.taskId} (${entry.branch})`);
    }
  }

  if (plan.steps.length > 0) {
    lines.push("", "Steps:");
    for (const step of plan.steps) {
      lines.push(`- ${describeStep(step)}`);
    }
  }

  if (plan.held.length > 0) {
    lines.push("", "Held (do not integrate):");
    // Reasons come from §10's own classification, so the model sees the evidence rather than a verdict.
    for (const entry of plan.held) lines.push(`- ${entry.taskId}: ${entry.status} — ${entry.reasons.join("; ")}`);
  }

  if (plan.awaitingApproval.length > 0) {
    lines.push("", `Awaiting your approval: ${plan.awaitingApproval.join(", ")}. Nothing is planned for them.`);
  }

  return lines.join("\n");
}

function describeStep(step: IntegrationPlan["steps"][number]): string {
  switch (step.kind) {
    case "hold":
      return `hold ${step.taskId} (${step.status}): ${step.why.join("; ")}`;
    case "review-diff":
      return `review the diff on ${step.branch} for ${step.taskId}: ${step.why}`;
    case "run-tests":
      return `run ${step.commands.join(", ")} for ${step.taskId}: ${step.why}`;
    case "rebase-before-merge":
      return `rebase ${step.taskId} from ${step.baseCommit} onto ${step.headCommit}: ${step.why}`;
    case "manual-attention":
      return `${step.taskId} needs manual attention on ${step.files.join(", ")}: ${step.why}`;
    case "merge":
      return `merge ${step.branch} (${step.taskId}): ${step.why}`;
    case "resolve-conflicts":
      return `resolve conflicts in ${step.files.join(", ")} for ${step.taskId}: ${step.why}`;
    case "verify-combined":
      return `verify the combined result: ${step.why}`;
  }
}

/**
 * The tool.
 *
 * `approved` is the user's decision, passed in rather than guessed: §11 makes approval a prerequisite and
 * this tool must not assume it. An empty list means nothing is planned for merging, which is the safe
 * default and is reported as such.
 */
export function reviewIntegrationTool(port: IntegrationPort): AgentTool {
  return defineTool(
    {
      name: "review_integration",
      description:
        "Review the subagent results before integrating them. Reports conflicts between branches, stale " +
        "bases, the results that must not be merged and why, the order to merge in, and any check that " +
        "could not be performed. This tool never merges anything: it tells you what to do, and you do it " +
        "with the shell tools after reviewing the diffs. Only results whose status is completed can be " +
        "planned, and only ones the user approved.",
      readOnly: true,
      parameters: {
        type: "object",
        description: "review_integration arguments",
        properties: {
          approved: {
            type: "array",
            description:
              "Task ids the user has approved for integration. Omit to review without approving anything — the tool then reports what it would do.",
            items: { type: "string", description: "A task id the user approved" },
          },
        },
        required: [],
      },
    },
    async (args) => {
      const tree = port.host.tree();
      // Terminal tasks with NO result are the ones to be most careful about: a run that failed before
      // producing anything has nothing to integrate *and* a reason worth reporting. Filtering them out with
      // the still-running tasks made a failure invisible in the review, which is the "silently lost work"
      // §16 forbids. They are reported separately, below.
      const withoutResult = tree.filter(
        (task) => task.result === null && (task.status === "failed" || task.status === "cancelled"),
      );
      const candidates = tree.filter((task) => task.result !== null);
      if (candidates.length === 0 && withoutResult.length === 0) {
        // Honest empty: there is nothing to integrate, which is different from "everything is clean".
        return success("No subagent has produced a result yet, so there is nothing to integrate.", []);
      }
      if (candidates.length === 0) {
        const lines = ["Nothing to integrate: these tasks ended without producing a result.", ""];
        for (const task of withoutResult) lines.push(`- ${task.id}: ${task.status}`);
        return success(lines.join("\n"), withoutResult.map((task) => ({ id: task.id, status: task.status })));
      }

      const approved = Array.isArray(args.approved)
        ? args.approved.filter((value): value is string => typeof value === "string")
        : [];

      const taskIds = candidates.map((task) => task.id);
      const facts = await port.facts(taskIds);
      if (facts === null) {
        // Not a refusal to work: a refusal to *claim* it worked. The model is told to inspect manually.
        return failure(
          "Could not read the repository, so no integration review is possible. Do not assume the branches are compatible: inspect the diffs with the shell tools.",
        );
      }

      const results = candidates
        .map((task) => task.result)
        .filter((result): result is NonNullable<typeof result> => result !== null);

      /**
       * A result with no branch is **not a candidate**, and this is not a formality.
       *
       * A task that ran in the shared tree — delegation in a workspace that is not a git repository, which
       * is now the honest degraded path rather than a failure — produces a result with commits and changed
       * files and *no branch of its own*. Measured: such a result was planned as a normal candidate whose
       * branch was `""`, and the plan then offered "review the diff on branch " and "re-run the suite on the
       * branch as it is now", steps that cannot be carried out and that read as if the work were isolated
       * and reviewed. Its commits are already in whatever branch the user is on, so "merging" it is
       * meaningless and the only truthful instruction is "look at what it wrote where it wrote it".
       *
       * It must also not be *silently* dropped: a result that disappears from the review is the "silently
       * lost work" §16 forbids. So it is reported in its own list with the reason it cannot be planned.
       */
      const branchOf = new Map(results.map((result) => [result.taskId, branchFor(port, result.taskId)]));
      // Only *completed* branchless work is the shared-tree case. A partial or failed result with no branch is
      // not "already in your tree": it is a result §10 forbids integrating, and its reasons are the most
      // valuable thing in the review. Excluding it here would swallow those reasons — measured: a partial
      // result with no branch stopped being reported as HelD with "One test failed." and was described as
      // shared-tree work instead, which is both wrong and less informative. So it goes through
      // `planIntegration` and is held there.
      const isSharedTree = (result: (typeof results)[number]): boolean =>
        (branchOf.get(result.taskId) ?? "") === "" && result.status === "completed";
      const shareWork = results.filter(isSharedTree);
      const isolated = results.filter((result) => !isSharedTree(result));

      // Match each result to its branch: the host allocated one per task, and there is no other place that
      // mapping exists. `baseCommit` is deliberately null so `integration.ts` reports staleness as unknown
      // rather than as up to date.
      const planned: IntegrationCandidate[] = isolated.map((result) => ({
        result,
        branch: branchOf.get(result.taskId) ?? "",
        baseCommit: null,
      }));

      // `generatedPaths` is left absent on purpose: this tool has no reliable list of them, and passing an
      // empty array would make `integration.ts` print "no generated files were touched" for a run that never
      // looked. Absent produces the `NotPerformedCheck` it should.
      const plan = planIntegration({
        headCommit: facts.headCommit,
        candidates: planned.length > 0 ? planned : facts.candidates,
        ...(facts.ancestorsOfHead === undefined ? {} : { ancestorsOfHead: facts.ancestorsOfHead }),
        ...(approved.length === 0 ? {} : { approved }),
      });

      const verdict = conflictFreeVerdict(plan.report);
      const failedNote =
        withoutResult.length === 0
          ? ""
          : `\n\nEnded without a result (nothing to merge): ${withoutResult.map((task) => `${task.id} (${task.status})`).join(", ")}.`;
      const sharedNote =
        shareWork.length === 0
          ? ""
          : `\n\nWorked in the shared tree, so there is no branch to merge: ${shareWork
              .map((result) => `${result.taskId} (${result.changedFiles.length} file(s) changed${result.commits.length === 0 ? "" : `, ${String(result.commits.length)} commit(s) already on this branch`})`)
              .join(", ")}. These are not integration candidates and were not planned: their changes are already in the tree you are on. Review them where they are with the shell tools, and note that anything else running at the same time may have edited the same files.`;
      const content = `${describePlan(plan)}${failedNote}${sharedNote}\n\nConflict check: ${verdict}. This tool merged nothing.`;
      return success(content, { plan, verdict, sharedTree: shareWork.map((result) => result.taskId) });
    },
  );
}

/** The branch the host allocated for a task, or an empty string when it did not. */
function branchFor(port: SubagentPort, taskId: string): string {
  return port.host.branches().get(taskId) ?? "";
}
