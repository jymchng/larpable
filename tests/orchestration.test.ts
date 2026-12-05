/**
 * Subagent orchestration: the concurrency gate and dependency graph (PRD 09 §7, §9).
 *
 * The load-bearing tests are three: the limit is workspace-wide (not per parent), a cycle is refused
 * rather than hung on, and a failed prerequisite blocks its dependants instead of being treated as
 * "will be ready eventually".
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_MAX_CONCURRENT,
  MAX_CONCURRENT_LIMIT,
  OrchestrationGate,
  describeDependencyProblems,
  normaliseMaxConcurrent,
  validateDependencies,
} from "../src/agent/orchestration";

describe("normaliseMaxConcurrent", () => {
  it("defaults to the PRD's own example, three", () => {
    expect(DEFAULT_MAX_CONCURRENT).toBe(3);
    expect(normaliseMaxConcurrent(undefined)).toBe(3);
    expect(normaliseMaxConcurrent("3")).toBe(3);
    expect(normaliseMaxConcurrent(Number.NaN)).toBe(3);
  });

  it("clamps into a usable range instead of accepting anything", () => {
    expect(normaliseMaxConcurrent(0)).toBe(1);
    expect(normaliseMaxConcurrent(-5)).toBe(1);
    expect(normaliseMaxConcurrent(MAX_CONCURRENT_LIMIT + 100)).toBe(MAX_CONCURRENT_LIMIT);
  });

  it("floors a fractional limit, because half a subagent is not a thing", () => {
    expect(normaliseMaxConcurrent(2.9)).toBe(2);
  });
});

describe("validateDependencies", () => {
  it("passes a well-formed graph", () => {
    const problems = validateDependencies([
      { id: "auth" },
      { id: "users", dependsOn: ["auth"] },
      { id: "tests", dependsOn: ["users"] },
    ]);
    expect(problems.missing).toEqual([]);
    expect(problems.cycles).toEqual([]);
  });

  it("reports a reference to a task that does not exist", () => {
    const problems = validateDependencies([{ id: "a", dependsOn: ["ghost"] }]);
    expect(problems.missing).toEqual([{ task: "a", missing: "ghost" }]);
  });

  it("detects a two-task cycle and names the loop", () => {
    // The scheduler this guards would otherwise wait forever: A waits on B, B waits on A.
    const problems = validateDependencies([
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["a"] },
    ]);
    expect(problems.cycles).toHaveLength(1);
    expect([...problems.cycles[0]!].sort()).toEqual(["a", "b"]);
  });

  it("detects a self-dependency, the easiest cycle to write and the easiest to miss", () => {
    const problems = validateDependencies([{ id: "a", dependsOn: ["a"] }]);
    expect(problems.cycles).toHaveLength(1);
    // The stored cycle is its members, once: `["a"]`. The renderer closes the loop for display.
    expect(problems.cycles[0]).toEqual(["a"]);
    expect(describeDependencyProblems(problems)).toContain("a → a");
  });

  it("detects a longer cycle", () => {
    const problems = validateDependencies([
      { id: "a", dependsOn: ["c"] },
      { id: "b", dependsOn: ["a"] },
      { id: "c", dependsOn: ["b"] },
    ]);
    expect(problems.cycles).toHaveLength(1);
    expect([...problems.cycles[0]!].sort()).toEqual(["a", "b", "c"]);
  });

  it("reports the same loop once, however many entry points reach it", () => {
    const problems = validateDependencies([
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["a"] },
      { id: "c", dependsOn: ["a"] },
      { id: "d", dependsOn: ["c"] },
    ]);
    expect(problems.cycles).toHaveLength(1);
  });

  it("does not mistake a diamond for a cycle", () => {
    // Two paths to the same node is the common fan-in shape; a naive "have I seen this?" check calls
    // it a cycle and refuses a perfectly good graph.
    const problems = validateDependencies([
      { id: "base" },
      { id: "left", dependsOn: ["base"] },
      { id: "right", dependsOn: ["base"] },
      { id: "join", dependsOn: ["left", "right"] },
    ]);
    expect(problems.cycles).toEqual([]);
    expect(problems.missing).toEqual([]);
  });
});

describe("describeDependencyProblems", () => {
  it("says nothing for a sound graph", () => {
    expect(describeDependencyProblems({ missing: [], cycles: [] })).toBeNull();
  });

  it("names the missing task and the one that wanted it", () => {
    const text = describeDependencyProblems({ missing: [{ task: "a", missing: "ghost" }], cycles: [] });
    expect(text).toContain('"a" needs "ghost"');
  });

  it("explains that a cycle would never start, rather than only naming it", () => {
    const text = describeDependencyProblems({ missing: [], cycles: [["a", "b", "a"]] });
    expect(text).toContain("a → b → a");
    expect(text).toContain("could ever start");
  });
});

describe("OrchestrationGate: §7 the limit is workspace-wide", () => {
  it("never exceeds the configured limit, however many parents exist", () => {
    // The rule a per-parent semaphore gets wrong: three parents with a limit of three would run nine.
    const gate = new OrchestrationGate(3);
    gate.add([
      { id: "a1" }, { id: "a2" }, { id: "a3" },
      { id: "b1" }, { id: "b2" }, { id: "b3" },
      { id: "c1" }, { id: "c2" }, { id: "c3" },
    ]);
    const started = gate.fill();
    expect(started).toHaveLength(3);
    expect(gate.running).toBe(3);
    expect(gate.queued).toBe(6);
    // And a second call cannot squeeze past it.
    expect(gate.fill()).toEqual([]);
    expect(gate.running).toBe(3);
  });

  it("ready() itself never returns more than the remaining capacity", () => {
    // `start()` also refuses past the limit, so a bounded `fill()` cannot prove this on its own — a
    // `ready()` that returned all nine and let `start()` drop six would look identical from outside.
    // §7 says the *query* honours the cap, so it is asserted at the query.
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }]);
    expect(gate.ready()).toEqual(["a", "b", "c"]);
    gate.start("a");
    // Two slots left, and the started task is not offered again.
    expect(gate.ready()).toEqual(["b", "c"]);
  });

  it("a per-parent gate would run nine; this one runs three", () => {
    // The §7 rule stated as the bug it prevents: three separate gates (one per parent) each allow
    // three. One gate for the tree must allow three in total.
    const perParent = [new OrchestrationGate(3), new OrchestrationGate(3), new OrchestrationGate(3)];
    perParent.forEach((gate, index) => {
      gate.add([{ id: `p${String(index)}-1` }, { id: `p${String(index)}-2` }, { id: `p${String(index)}-3` }]);
      gate.fill();
    });
    expect(perParent.reduce((total, gate) => total + gate.running, 0)).toBe(9);

    const oneTree = new OrchestrationGate(3);
    oneTree.add([
      { id: "a1" }, { id: "a2" }, { id: "a3" },
      { id: "b1" }, { id: "b2" }, { id: "b3" },
      { id: "c1" }, { id: "c2" }, { id: "c3" },
    ]);
    oneTree.fill();
    expect(oneTree.running).toBe(3);
  });

  it("starts queued work when capacity frees up, in insertion order", () => {
    const gate = new OrchestrationGate(2);
    gate.add([{ id: "a" }, { id: "b" }, { id: "c" }]);
    expect(gate.fill()).toEqual(["a", "b"]);
    expect(gate.finish("a")).toBe(true);
    expect(gate.fill()).toEqual(["c"]);
    expect(gate.running).toBe(2);
  });

  it("exposes active and queued counts, which §7 asks for", () => {
    const gate = new OrchestrationGate(1);
    gate.add([{ id: "a" }, { id: "b" }]);
    gate.fill();
    expect({ running: gate.running, queued: gate.queued }).toEqual({ running: 1, queued: 1 });
  });

  it("lowering the limit never preempts a running task", () => {
    // Killing a running subagent because a slider moved would throw away its work and its worktree.
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "a" }, { id: "b" }, { id: "c" }]);
    gate.fill();
    gate.setMaxConcurrent(1);
    expect(gate.running).toBe(3);
    expect(gate.fill()).toEqual([]);
  });

  it("refuses to start past the limit one at a time, not only through fill()", () => {
    const gate = new OrchestrationGate(1);
    gate.add([{ id: "a" }, { id: "b" }]);
    expect(gate.start("a")).toBe(true);
    expect(gate.start("b")).toBe(false);
  });
});

describe("OrchestrationGate: §9 dependencies", () => {
  it("does not start a task before its prerequisite finishes", () => {
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "auth" }, { id: "users", dependsOn: ["auth"] }]);
    expect(gate.ready()).toEqual(["auth"]);
    gate.fill();
    gate.finish("auth");
    expect(gate.ready()).toEqual(["users"]);
  });

  it("abandons a task that can never start, so the tree settles", () => {
    // The gate only finishes *running* tasks, so a dependant of a failed prerequisite stayed `pending` for
    // ever and `settled` never became true. `abandon` is the narrow escape: it refuses anything that is not
    // pending, so it cannot be used to shortcut a run that is actually in progress.
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "auth" }, { id: "users", dependsOn: ["auth"] }]);
    gate.fill();
    gate.finish("auth", false);
    expect(gate.settled).toBe(false);

    expect(gate.abandon("users")).toBe(true);
    expect(gate.settled).toBe(true);
    expect(gate.state().find((task) => task.id === "users")?.block.kind).toBe("failed");
  });

  it("refuses to abandon a task that is running, because only the host may cancel one", () => {
    // A running task has a controller and a worktree. Marking it failed here would skip stopping its process
    // and recording its worktree, which is exactly what cancellation is for.
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "auth" }]);
    gate.fill();
    expect(gate.abandon("auth")).toBe(false);
    expect(gate.state()[0]?.block.kind).toBe("running");
  });

  it("refuses to abandon a task that already finished, so history is not rewritten", () => {
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "auth" }]);
    gate.fill();
    gate.finish("auth");
    expect(gate.abandon("auth")).toBe(false);
    expect(gate.state()[0]?.block.kind).toBe("done");
  });

  it("refuses the whole graph when a dependency is unknown", () => {
    // Half a graph is worse than none: the tasks that landed would run with a prerequisite that does
    // not exist, and nothing would report it.
    const gate = new OrchestrationGate();
    const result = gate.add([{ id: "a" }, { id: "b", dependsOn: ["ghost"] }]);
    expect(result.added).toBe(false);
    expect(gate.state()).toEqual([]);
  });

  it("refuses the whole graph when it contains a cycle, instead of hanging on it", () => {
    const gate = new OrchestrationGate();
    const result = gate.add([{ id: "a", dependsOn: ["b"] }, { id: "b", dependsOn: ["a"] }]);
    expect(result.added).toBe(false);
    expect(result.problems.cycles).toHaveLength(1);
    expect(gate.state()).toEqual([]);
  });

  it("blocks dependants of a failed prerequisite, and never starts them", () => {
    // §9's "detect failed prerequisites". Treating a failure as "not done yet" would leave the tree
    // waiting on something that will never finish.
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "auth" }, { id: "users", dependsOn: ["auth"] }]);
    gate.fill();
    gate.finish("auth", false);
    expect(gate.ready()).toEqual([]);
    const users = gate.state().find((task) => task.id === "users");
    expect(users?.block).toEqual({ kind: "blocked", by: ["auth"] });
  });

  it("reports what a waiting task waits on, so the UI can name it", () => {
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "a" }, { id: "b" }, { id: "c", dependsOn: ["a", "b"] }]);
    gate.start("a");
    expect(gate.state().find((task) => task.id === "c")?.block).toEqual({ kind: "waiting", waitingOn: ["a", "b"] });
    gate.finish("a");
    expect(gate.state().find((task) => task.id === "c")?.block).toEqual({ kind: "waiting", waitingOn: ["b"] });
  });

  it("never reports a blocked task as merely waiting", () => {
    // "waiting" suggests eventual progress; a blocked task needs a decision from someone.
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "a" }, { id: "b", dependsOn: ["a"] }]);
    gate.start("a");
    gate.finish("a", false);
    expect(gate.state().find((task) => task.id === "b")?.block.kind).toBe("blocked");
  });

  it("is not settled while anything is running or startable", () => {
    const gate = new OrchestrationGate(1);
    gate.add([{ id: "a" }, { id: "b" }]);
    expect(gate.settled).toBe(false);
    gate.fill();
    expect(gate.settled).toBe(false);
    gate.finish("a");
    gate.fill();
    gate.finish("b");
    expect(gate.settled).toBe(true);
  });

  it("reports a settled tree even with a failed task, because nothing more will happen", () => {
    const gate = new OrchestrationGate(1);
    gate.add([{ id: "a" }]);
    gate.fill();
    gate.finish("a", false);
    expect(gate.settled).toBe(true);
  });
});

describe("OrchestrationGate: claims are exclusive", () => {
  it("cannot start the same task twice", () => {
    // Two callers racing on one task would run the same subagent twice in the same worktree.
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "a" }]);
    expect(gate.start("a")).toBe(true);
    expect(gate.start("a")).toBe(false);
  });

  it("cannot finish a task that never started", () => {
    const gate = new OrchestrationGate(3);
    gate.add([{ id: "a" }]);
    expect(gate.finish("a")).toBe(false);
  });

  it("cannot start a task that does not exist", () => {
    expect(new OrchestrationGate(3).start("ghost")).toBe(false);
  });
});
