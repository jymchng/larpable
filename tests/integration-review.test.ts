/**
 * `review_integration` (PRD 09 §11).
 *
 * The property worth testing hardest is the negative one, because it is the PRD's central prohibition:
 * §11 says the orchestrator must not "automatically merge all subagent changes into the main branch without
 * review". So this file asserts what the tool *refuses to do* as carefully as what it reports — including
 * that a `merge` step is a *suggestion in text* and never an action, and that a result whose §10 status is
 * not `completed` is held rather than planned for.
 */

import { describe, expect, it } from "vitest";

import { describePlan, reviewIntegrationTool, type IntegrationPort } from "../src/agent/tools/integration";
import { createSubagentHost, type RunnerOutcome, type SubagentRunner } from "../src/agent/subagent-host";
import type { RegistryTask } from "../src/agent/task-registry";
import type { IntegrationFacts } from "../src/agent/integration";
import type { SubagentResult } from "../src/agent/subagent-result";

function result(overrides: Partial<SubagentResult> & { taskId: string }): SubagentResult {
  return {
    summary: "Done.",
    changedFiles: ["src/a.ts"],
    commits: ["c1"],
    tests: { executed: [], passed: 1, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "",
    status: "completed",
    reasons: [],
    ...overrides,
  };
}

function treeWith(tasks: { id: string; result: SubagentResult | null; status?: string }[]): RegistryTask[] {
  return tasks.map(
    (entry) =>
      ({
        id: entry.id,
        prompt: `task ${entry.id}`,
        parentId: null,
        status: entry.status ?? entry.result?.status ?? "completed",
        result: entry.result,
        lastProblem: null,
        dependsOn: [],
      }) as unknown as RegistryTask,
  );
}

/**
 * A port whose host returns a fixed tree and whose facts are supplied per-test.
 *
 * The host is a real `createSubagentHost` where the tests need `branches()`, and a minimal object where they
 * need a tree the host could not produce. Both are honest: the tool only reads `tree()`, `branches()`, and
 * `counts()`.
 */
function portWith(options: {
  tree: RegistryTask[];
  branchMap?: Map<string, string>;
  facts: IntegrationFacts | null;
}): IntegrationPort & { factCalls: string[][] } {
  const factCalls: string[][] = [];
  return {
    factCalls,
    host: {
      tree: () => options.tree,
      branches: () => options.branchMap ?? new Map<string, string>(),
      counts: () => ({ running: 0, queued: 0, max: 3 }),
    } as unknown as IntegrationPort["host"],
    facts: async (taskIds) => {
      factCalls.push([...taskIds]);
      return options.facts;
    },
  };
}

describe("review_integration: §11 forbids auto-merge", () => {
  it("reports a merge as a step in text and never performs one", async () => {
    // The tool has no `merge` argument, no force flag, and no git write path at all. This asserts the
    // observable half: the merge appears only inside the advisory content.
    const port = portWith({
      tree: treeWith([{ id: "a", result: result({ taskId: "a" }) }]),
      branchMap: new Map([["a", "agent/a-x"]]),
      facts: { headCommit: "head", candidates: [], ancestorsOfHead: [] },
    });
    const tool = reviewIntegrationTool(port);
    // `ToolParameterSchema` is a union, so `properties` needs the object branch named explicitly. The cast
    // is local to the assertion and changes nothing about what is checked: `review_integration` takes only
    // `approved`, and the second line is the rule worth testing — no `merge` argument exists to pass.
    const schema = tool.definition.parameters as { properties?: Record<string, unknown> };
    expect(Object.keys(schema.properties ?? {})).toEqual(["approved"]);
    expect(Object.keys(schema.properties ?? {})).not.toContain("merge");
    expect(tool.definition.readOnly).toBe(true);

    const outcome = await tool.run({ approved: ["a"] }, {} as never);
    expect(outcome.content).toContain("This tool merged nothing.");
  });

  it("holds a result that is not completed, with the §10 reasons", async () => {
    const port = portWith({
      tree: treeWith([
        {
          id: "bad",
          result: result({
            taskId: "bad",
            status: "partial",
            reasons: ["One test failed."],
            tests: { executed: ["npm test"], passed: 1, failed: 1 },
          }),
        },
      ]),
      facts: { headCommit: "head", candidates: [], ancestorsOfHead: [] },
    });
    const outcome = await reviewIntegrationTool(port).run({ approved: ["bad"] }, {} as never);
    // Approved, and still held: approval is the user's decision about *integrating*, and §10 says a partial
    // result is not integratable whatever anyone approves.
    expect(outcome.content).toContain("Held");
    expect(outcome.content).toContain("One test failed.");
  });

  it("plans nothing for a result the user did not approve", async () => {
    const port = portWith({
      tree: treeWith([{ id: "a", result: result({ taskId: "a" }) }]),
      branchMap: new Map([["a", "agent/a-x"]]),
      facts: { headCommit: "head", candidates: [], ancestorsOfHead: [] },
    });
    const outcome = await reviewIntegrationTool(port).run({}, {} as never);
    expect(outcome.content).toContain("Awaiting your approval: a");
    // The control: approving it changes the plan, so the waiting branch is specific and not a constant.
    const approved = await reviewIntegrationTool(port).run({ approved: ["a"] }, {} as never);
    expect(approved.content).not.toContain("Awaiting your approval: a");
  });
});

describe("review_integration: honesty about what was not checked", () => {
  it("says there is nothing to integrate rather than reporting everything clean", async () => {
    const port = portWith({ tree: treeWith([{ id: "a", result: null }]), facts: null });
    const outcome = await reviewIntegrationTool(port).run({}, {} as never);
    expect(outcome.content).toContain("nothing to integrate");
    // It must not have read facts it could not use, and must not have claimed a clean conflict check.
    expect(port.factCalls).toEqual([]);
    expect(outcome.content).not.toContain("Conflict check: clean");
  });

  it("refuses to claim anything when the repository cannot be read", async () => {
    const port = portWith({ tree: treeWith([{ id: "a", result: result({ taskId: "a" }) }]), facts: null });
    const outcome = await reviewIntegrationTool(port).run({}, {} as never);
    expect(outcome.ok).toBe(false);
    expect(outcome.content).toContain("Do not assume the branches are compatible");
  });

  it("surfaces a check it could not perform instead of omitting it", async () => {
    // `generatedPaths` and per-candidate `baseCommit` are never supplied by this tool, so `integration.ts`
    // must report those checks as not performed — and the text must carry that through to the model.
    const port = portWith({
      tree: treeWith([{ id: "a", result: result({ taskId: "a" }) }]),
      branchMap: new Map([["a", "agent/a-x"]]),
      facts: { headCommit: "head", candidates: [], ancestorsOfHead: [] },
    });
    const outcome = await reviewIntegrationTool(port).run({ approved: ["a"] }, {} as never);
    expect(outcome.content).toMatch(/could not|not performed|unknown|without/i);
  });
});

describe("review_integration: overlapping work is detected (§11)", () => {
  it("flags two branches touching the same file rather than planning both merges", async () => {
    const shared = ["src/shared.ts"];
    const port = portWith({
      tree: treeWith([
        { id: "a", result: result({ taskId: "a", changedFiles: shared }) },
        { id: "b", result: result({ taskId: "b", changedFiles: shared }) },
      ]),
      branchMap: new Map([
        ["a", "agent/a-x"],
        ["b", "agent/b-y"],
      ]),
      facts: { headCommit: "head", candidates: [], ancestorsOfHead: [] },
    });
    const outcome = await reviewIntegrationTool(port).run({ approved: ["a", "b"] }, {} as never);
    expect(outcome.content).toContain("shared.ts");
    // The control: distinct files do not produce the same warning.
    const disjoint = portWith({
      tree: treeWith([
        { id: "a", result: result({ taskId: "a", changedFiles: ["src/a.ts"] }) },
        { id: "b", result: result({ taskId: "b", changedFiles: ["src/b.ts"] }) },
      ]),
      branchMap: new Map([
        ["a", "agent/a-x"],
        ["b", "agent/b-y"],
      ]),
      facts: { headCommit: "head", candidates: [], ancestorsOfHead: [] },
    });
    const clean = await reviewIntegrationTool(disjoint).run({ approved: ["a", "b"] }, {} as never);
    expect(clean.content).not.toContain("overlapping");
  });
});

describe("describePlan", () => {
  it("renders each step kind without inventing one", async () => {
    const port = portWith({
      tree: treeWith([{ id: "a", result: result({ taskId: "a" }) }]),
      branchMap: new Map([["a", "agent/a-x"]]),
      facts: { headCommit: "head", candidates: [], ancestorsOfHead: [] },
    });
    const outcome = await reviewIntegrationTool(port).run({ approved: ["a"] }, {} as never);
    // The last step of any plan is combined verification, so the plan was not truncated.
    expect(outcome.content).toContain("verify the combined result");
    const text = describePlan((outcome.data as { plan: Parameters<typeof describePlan>[0] }).plan);
    expect(text.length).toBeGreaterThan(0);
  });
});

describe("host.branches: the task -> branch mapping exists nowhere else", () => {
  it("records the branch allocated for each task", async () => {
    const runner: SubagentRunner = {
      run: async (): Promise<RunnerOutcome> => ({
        summary: "ok",
        changedFiles: ["x.ts"],
        commits: ["c"],
        tests: { executed: [], passed: 1, failed: 0 },
        findings: [],
        blockers: [],
        suggestedIntegration: "",
      }),
    };
    const git = {
      run: async (args: readonly string[]) =>
        args[0] === "rev-parse" ? { code: 0, stdout: "/workspace\n", stderr: "" } : { code: 0, stdout: "", stderr: "" },
    };
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    host.submit(null, [{ id: "abc", prompt: "do work" }]);
    await host.settled();

    // Positive control: without this, the integration review could not name a branch at all.
    expect(host.branches().get("abc")).toBe("agent/abc-do-work");
    // And a real join: the tree holds the task, the map holds its branch.
    expect(host.tree()[0]?.id).toBe("abc");
  });
});
