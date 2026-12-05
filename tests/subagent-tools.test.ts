/**
 * `spawn_subagent` / `list_subagents`: delegation from the foreground agent (PRD 09 §4, §9, §12).
 *
 * The property that matters most here is not what the tool returns — it is that the tool *exists* in the
 * set the model is given. §4's capability was missing because no caller was wired; a tool that no session
 * ever receives would repeat that mistake in a new place, so `toolsFor` is tested directly.
 */

import { describe, expect, it, vi } from "vitest";

import { listSubagentsTool, parseTasks, spawnSubagentTool, subagentTools } from "../src/agent/tools/subagents";
import { toolsFor } from "../src/agent/tools/index";
import { createSubagentHost, type RunnerOutcome, type SubagentRunner } from "../src/agent/subagent-host";
import type { RegistryTask } from "../src/agent/task-registry";
import type { SubagentPort, ToolContext } from "../src/agent/tools/types";

function completedOutcome(overrides: Partial<RunnerOutcome> = {}): RunnerOutcome {
  return {
    summary: "Implemented it.",
    changedFiles: ["src/a.ts"],
    commits: ["c0ffee1"],
    tests: { executed: ["npm test"], passed: 2, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "Merge the branch.",
    ...overrides,
  };
}

/** A host whose runs finish immediately with a fixed outcome. */
function instantHost(outcome: RunnerOutcome = completedOutcome()): { host: ReturnType<typeof createSubagentHost>; port: SubagentPort } {
  const runner: SubagentRunner = { run: async () => outcome };
  const host = createSubagentHost({ runner, maxConcurrent: 2 });
  return { host, port: { host, waitMs: 1000 } };
}

describe("parseTasks: the model's arguments are untrusted", () => {
  it("accepts a well-formed task", () => {
    const parsed = parseTasks([{ id: "auth", title: "Auth", instructions: "Add a login form." }]);
    expect(parsed.ok && parsed.tasks).toEqual([{ id: "auth", title: "Auth", instructions: "Add a login form." }]);
  });

  it("refuses an empty, non-array or empty-array submission", () => {
    // The positive control: the accepted case above proves the parser is not simply refusing everything.
    expect(parseTasks(undefined).ok).toBe(false);
    expect(parseTasks("auth").ok).toBe(false);
    expect(parseTasks([]).ok).toBe(false);
  });

  it("refuses an empty instructions field, which is the expensive no-op", () => {
    // §4.2: a subagent receives only what this field says. Empty instructions start a run with no task.
    const parsed = parseTasks([{ id: "a", title: "A", instructions: "   " }]);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.reason).toContain("instructions");
  });

  it("refuses duplicate ids, because ids are how results are attributed", () => {
    const parsed = parseTasks([
      { id: "dup", title: "One", instructions: "do one" },
      { id: "dup", title: "Two", instructions: "do two" },
    ]);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.reason).toContain("dup");
  });

  it("drops non-string dependency entries rather than trusting them", () => {
    const parsed = parseTasks([{ id: "a", title: "A", instructions: "x", dependsOn: ["b", 7, null] }]);
    expect(parsed.ok && parsed.tasks[0]?.dependsOn).toEqual(["b"]);
  });
});

describe("toolsFor: delegation is offered only when a host exists (§4, §15)", () => {
  function contextWith(subagents: SubagentPort | null): ToolContext {
    const { port } = instantHost();
    return {
      root: "/workspace",
      subagents: subagents === null ? null : port,
    } as unknown as ToolContext;
  }

  it("includes spawn_subagent and list_subagents when a host is present", () => {
    const names = toolsFor(contextWith(instantHost().port)).map((tool) => tool.definition.name);
    expect(names).toContain("spawn_subagent");
    expect(names).toContain("list_subagents");
  });

  it("omits both when there is no host, so the model is never told it can delegate", () => {
    const names = toolsFor(contextWith(null)).map((tool) => tool.definition.name);
    expect(names).not.toContain("spawn_subagent");
    // Positive control: the rest of the tool set is still there, so the absence is about delegation only.
    expect(names).toContain("read_file");
  });
});

describe("spawn_subagent", () => {
  it("submits, waits, and reports each result with its evidence", async () => {
    const { host, port } = instantHost();
    const tool = spawnSubagentTool(port);

    const result = await tool.run(
      { tasks: [{ id: "auth", title: "Add auth", instructions: "Implement a login form with tests." }] },
      {} as ToolContext,
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain("auth");
    expect(result.content).toContain("completed");
    expect(result.content).toContain("changed: src/a.ts");
    expect(result.content).toContain("commits: c0ffee1");
    // The work really was submitted to the host, not merely described.
    expect(host.tree()).toHaveLength(1);
    expect(host.tree()[0]?.status).toBe("completed");
  });

  it("carries the title into the prompt, since a subagent sees nothing else (§4.2)", async () => {
    const seen: string[] = [];
    const runner: SubagentRunner = {
      run: async ({ task }) => {
        seen.push(task.prompt);
        return completedOutcome();
      },
    };
    const host = createSubagentHost({ runner, maxConcurrent: 1 });
    const tool = spawnSubagentTool({ host, waitMs: 1000 });
    await tool.run({ tasks: [{ id: "a", title: "Add login", instructions: "with tests" }] }, {} as ToolContext);

    expect(seen[0]).toContain("Add login");
    expect(seen[0]).toContain("with tests");
  });

  it("reports a refusal instead of pretending a bad submission worked", async () => {
    const { port } = instantHost();
    const tool = spawnSubagentTool(port);
    const result = await tool.run({ tasks: [] }, {} as ToolContext);
    expect(result.ok).toBe(false);
    expect(result.content).toContain("nothing to delegate");
  });

  it("does not claim success for a task that failed, and says why", async () => {
    const { port } = instantHost(completedOutcome({ changedFiles: [], commits: [], tests: { executed: [], passed: 0, failed: 0 }, summary: "I tried." }));
    const tool = spawnSubagentTool(port);
    const result = await tool.run({ tasks: [{ id: "a", title: "A", instructions: "do it" }] }, {} as ToolContext);
    expect(result.content).toContain("failed");
    expect(result.content).toContain("why not completed");
  });

  it("returns with the task still running rather than hanging for ever, and says so", async () => {
    // A runner that never finishes. The tool must return, and must not imply the work is done — this is the
    // §16 "never silently duplicate active work" requirement stated as output the model can read.
    const runner: SubagentRunner = { run: () => new Promise<RunnerOutcome>(() => undefined) };
    const host = createSubagentHost({ runner, maxConcurrent: 1 });
    const tool = spawnSubagentTool({ host, waitMs: 20 });

    const result = await tool.run({ tasks: [{ id: "slow", title: "Slow", instructions: "takes for ever" }] }, {} as ToolContext);
    expect(result.ok).toBe(true);
    expect(result.content).toContain("Still running: slow");
    expect(result.content).toContain("not in this answer");
    await host.shutdown();
  });

  it("propagates a dependency refusal with the offending id", async () => {
    const { port } = instantHost();
    const tool = spawnSubagentTool(port);
    const result = await tool.run(
      { tasks: [{ id: "a", title: "A", instructions: "x", dependsOn: ["ghost"] }] },
      {} as ToolContext,
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain("ghost");
  });
});

describe("list_subagents", () => {
  it("says so plainly when nothing has been delegated", async () => {
    const { port } = instantHost();
    const result = await listSubagentsTool(port).run({}, {} as ToolContext);
    expect(result.ok).toBe(true);
    expect(result.content).toContain("No subagents");
  });

  it("reports status and the summary for each task", async () => {
    const { host, port } = instantHost();
    await spawnSubagentTool(port).run({ tasks: [{ id: "a", title: "A", instructions: "x" }] }, {} as ToolContext);
    const result = await listSubagentsTool(port).run({}, {} as ToolContext);
    expect(result.content).toContain("a: completed");
    expect(result.content).toContain("Implemented it.");
    expect(host.tree()).toHaveLength(1);
  });

  it("is read-only, so offering it does not widen what the model may change", () => {
    const { port } = instantHost();
    expect(listSubagentsTool(port).definition.readOnly).toBe(true);
    // The control: the tool that starts work is not read-only.
    expect(spawnSubagentTool(port).definition.readOnly).toBe(false);
  });
});

/**
 * `send_subagent_instruction` — §12's foreground → running subagent direction as a *tool*.
 *
 * This is the half of §12 that made clarification useless until it existed: a subagent could ask a question,
 * the panel's field could answer it, and the *agent that delegates* had no way to reply. §12 says the
 * foreground agent must be able to send instructions, and an agent's only interface is a tool.
 */
describe("send_subagent_instruction", () => {
  /** A host with one run held open, so the task is genuinely running when the tool is called. */
  function heldHost() {
    let resolveRun: ((outcome: RunnerOutcome) => void) | null = null;
    let inbox: { drain: () => readonly string[] } | null = null;
    const runner: SubagentRunner = {
      run({ openInstructions }) {
        inbox = openInstructions?.() ?? null;
        return new Promise<RunnerOutcome>((resolve) => {
          resolveRun = resolve;
        });
      },
    };
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    return {
      host,
      port: { host, waitMs: 0 } as SubagentPort,
      inbox: () => inbox,
      finish: () => resolveRun?.(completedOutcome()),
    };
  }

  const toolOf = (port: SubagentPort) =>
    subagentTools(port).find((candidate) => candidate.definition.name === "send_subagent_instruction")!;

  it("is offered to the foreground agent when delegation is available", async () => {
    // The gap was never that the function was missing — it was that no tool exposed it. Asserted on the set,
    // because a tool nobody is given is the exact failure mode this module has already had once.
    const { port } = heldHost();
    const names = subagentTools(port).map((tool) => tool.definition.name);
    expect(names).toContain("send_subagent_instruction");
    // `subagentTools` is the *foreground's* set, so spawning belongs in it. (An earlier version of this test
    // asserted the opposite, which is the sort of mistake that would have gone unnoticed as a "passing" test
    // had the assertion been dropped rather than inverted.)
    expect(names).toContain("spawn_subagent");
    expect(names).toContain("list_subagents");
  });

  it("delivers to a running task, and the task reads it on its next drain", async () => {
    const { host, port, inbox, finish } = heldHost();
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const result = await toolOf(port).run({ task_id: "t1", instruction: "Use Postgres." }, {} as ToolContext);
    expect(result.ok).toBe(true);
    expect(result.content).toContain("t1");
    expect(inbox()?.drain()).toEqual(["Use Postgres."]);
    finish();
  });

  it("reports a refusal as a failure, never as a delivery", async () => {
    // The one thing a caller must not be able to do: believe its text reached a task that has finished.
    const { host, port, finish } = heldHost();
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish();
    await host.settled();

    const result = await toolOf(port).run({ task_id: "t1", instruction: "Too late." }, {} as ToolContext);
    expect(result.ok).toBe(false);
    expect((result.data as { delivered?: boolean }).delivered).toBe(false);
    expect(result.content.toLowerCase()).toContain("not delivered");
  });

  it("refuses an unknown task and an empty instruction", async () => {
    const { port } = heldHost();
    const unknown = await toolOf(port).run({ task_id: "nope", instruction: "Hi." }, {} as ToolContext);
    expect(unknown.ok).toBe(false);

    const empty = await toolOf(port).run({ task_id: "t1", instruction: "   " }, {} as ToolContext);
    expect(empty.ok).toBe(false);
    // An empty instruction sent to a *waiting* subagent is not a no-op: it receives nothing and keeps waiting.
    expect(empty.content.toLowerCase()).toContain("non-empty");
  });
});
