/**
 * The §14 subagent panel view model.
 *
 * These tests are about what the pane is allowed to *claim*, which is the part of §14 that can be wrong
 * silently: a percentage that was guessed, a queued task shown as starting, a blocked task that looks
 * merely slow, an overall sentence that says "done" over a failed tree. None of those throw; they just
 * mislead. So each has a test, and each test has a contrasting case so the assertion can fail.
 */

import { describe, expect, it } from "vitest";

import { cancelPreview, deriveSubagentView, describeOverall } from "../src/ui/subagent-view";
import type { RegistryTask } from "../src/agent/task-registry";

function task(overrides: Partial<RegistryTask> & { id: string }): RegistryTask {
  return {
    prompt: "Do the thing",
    parentId: null,
    status: "queued",
    result: null,
    lastProblem: null,
    ...overrides,
  } as RegistryTask;
}

describe("deriveSubagentView: rows", () => {
  it("orders parents before their children and records depth", () => {
    const view = deriveSubagentView([
      task({ id: "parent", status: "running" }),
      task({ id: "childA", parentId: "parent", status: "queued" }),
      task({ id: "childB", parentId: "parent", status: "queued" }),
    ]);
    expect(view.rows.map((row) => [row.id, row.depth])).toEqual([
      ["parent", 0],
      ["childA", 1],
      ["childB", 1],
    ]);
  });

  it("uses the prompt's first line as the title, bounded", () => {
    const view = deriveSubagentView([
      task({ id: "a", prompt: "Add authentication\n\nWith tests and a form." }),
      task({ id: "b", prompt: "x".repeat(200) }),
    ]);
    expect(view.rows[0]?.title).toBe("Add authentication");
    expect(view.rows[1]?.title.length).toBeLessThanOrEqual(80);
    expect(view.rows[1]?.title.endsWith("…")).toBe(true);
  });

  it("marks only running tasks active, never a queued one", () => {
    // The dishonest version of this pane says "starting" for a queued task, which makes a stalled queue
    // look like progress. §9's order is real.
    const view = deriveSubagentView([
      task({ id: "r", status: "running" }),
      task({ id: "q", status: "queued" }),
    ]);
    expect(view.rows.find((row) => row.id === "r")?.active).toBe(true);
    expect(view.rows.find((row) => row.id === "q")?.active).toBe(false);
  });

  it("names a failed prerequisite as the blocker, and does not treat an unfinished one as blocking", () => {
    const view = deriveSubagentView([
      task({ id: "failed", status: "failed" }),
      task({ id: "running", status: "running" }),
      task({ id: "blocked", dependsOn: ["failed"], status: "queued" }),
      task({ id: "waiting", dependsOn: ["running"], status: "queued" }),
    ]);
    expect(view.rows.find((row) => row.id === "blocked")?.blockedBy).toEqual(["failed"]);
    // The control: a merely unfinished prerequisite is not reported as blocking.
    expect(view.rows.find((row) => row.id === "waiting")?.blockedBy).toEqual([]);
  });

  it("reports progress as a step count and the last message, never a percentage", () => {
    const progress = new Map([["a", ["Read the files", "Wrote the form"]]]);
    const view = deriveSubagentView([task({ id: "a", status: "running" })], { progress });
    const row = view.rows[0];
    expect(row?.steps).toBe(2);
    expect(row?.lastMessage).toBe("Wrote the form");
    // There is no percentage field at all, by design; assert the shape to keep it that way.
    expect(Object.keys(row ?? {})).not.toContain("percent");
    expect(Object.keys(row ?? {})).not.toContain("progress");
  });

  it("carries the worktree the host allocated, and nothing when it did not", () => {
    const worktrees = new Map([["a", { branch: "agent/a-b", path: "/workspace/.worktrees/a-b" }]]);
    const view = deriveSubagentView([task({ id: "a" }), task({ id: "b" })], { worktrees });
    expect(view.rows.find((row) => row.id === "a")?.worktree?.branch).toBe("agent/a-b");
    // The control: a task with no allocation says so rather than inventing a path.
    expect(view.rows.find((row) => row.id === "b")?.worktree).toBeNull();
  });

  it("exposes a result's summary, files and reasons once one arrived", () => {
    const view = deriveSubagentView([
      task({
        id: "a",
        status: "partial",
        result: {
          taskId: "a",
          summary: "Half of it.",
          changedFiles: ["src/a.ts", "src/b.ts"],
          commits: [],
          tests: { executed: [], passed: 0, failed: 1 },
          findings: [],
          blockers: [],
          suggestedIntegration: "",
          status: "partial",
          reasons: ["One test failed."],
        },
      }),
    ]);
    const row = view.rows[0];
    expect(row?.summary).toBe("Half of it.");
    expect(row?.changedFiles).toEqual(["src/a.ts", "src/b.ts"]);
    expect(row?.reasons).toEqual(["One test failed."]);
  });
});

describe("deriveSubagentView: counts and capacity", () => {
  it("counts each state once and calls every terminal state settled", () => {
    const view = deriveSubagentView([
      task({ id: "1", status: "running" }),
      task({ id: "2", status: "queued" }),
      task({ id: "3", status: "completed" }),
      task({ id: "4", status: "failed" }),
    ]);
    expect(view.counts).toEqual({ total: 4, running: 1, queued: 1, settled: 2, failed: 1 });
    // No state is counted twice: the four add up.
    expect(view.counts.running + view.counts.queued + view.counts.settled).toBe(view.counts.total);
  });

  it("treats partial and needs-intervention as needing attention, not as success", () => {
    const view = deriveSubagentView([
      task({ id: "1", status: "partial" }),
      task({ id: "2", status: "needs-intervention" }),
      task({ id: "3", status: "completed" }),
    ]);
    expect(view.counts.failed).toBe(2);
    expect(view.counts.settled).toBe(3);
  });

  it("renders an empty tree as empty, which the pane distinguishes from 'no rows yet'", () => {
    const view = deriveSubagentView([]);
    expect(view.rows).toEqual([]);
    expect(view.counts.total).toBe(0);
    expect(view.overall).toBe("No subagents have been delegated.");
  });

  it("reports capacity from the caller so the limit is visible (§7)", () => {
    const view = deriveSubagentView([task({ id: "a", status: "running" })], {
      capacity: { running: 1, queued: 2, max: 3 },
    });
    expect(view.capacity).toEqual({ running: 1, queued: 2, max: 3 });
  });
});

describe("describeOverall: the header must not overstate", () => {
  const base = { total: 3, running: 0, queued: 0, settled: 3, failed: 0 };

  it("leads with the failure when a finished tree is not clean", () => {
    // "3 subagents finished" alone over a tree where all three failed is the dishonest summary.
    const text = describeOverall({ ...base, failed: 3 });
    expect(text).toContain("not cleanly");
    expect(text).toContain("3 of them");
  });

  it("says a clean finish without claiming quality", () => {
    const text = describeOverall(base);
    expect(text).toBe("3 subagents finished.");
    // Positive control: the same counts with a failure produce different words.
    expect(describeOverall({ ...base, failed: 1 })).not.toBe(text);
  });

  it("mentions the queue when work is waiting", () => {
    expect(describeOverall({ total: 3, running: 1, queued: 2, settled: 0, failed: 0 })).toContain("2 queued");
  });

  it("says nothing is running when only the queue remains", () => {
    expect(describeOverall({ total: 2, running: 0, queued: 2, settled: 0, failed: 0 })).toContain("nothing is running");
  });

  it("uses the singular for one task", () => {
    expect(describeOverall({ total: 1, running: 0, queued: 0, settled: 1, failed: 0 })).toBe("1 subagent finished.");
  });
});

describe("cancelPreview (§13.2: say what a cancel will stop)", () => {
  it("includes the children a parent cancellation propagates to", () => {
    const preview = cancelPreview(
      [
        task({ id: "parent", status: "running" }),
        task({ id: "child", parentId: "parent", status: "running" }),
      ],
      "parent",
    );
    expect(preview.ids).toContain("parent");
    expect(preview.ids).toContain("child");
  });

  it("does not include an unrelated task", () => {
    const preview = cancelPreview(
      [
        task({ id: "a", status: "running" }),
        task({ id: "b", status: "running" }),
      ],
      "a",
    );
    expect(preview.ids).toEqual(["a"]);
  });

  it("names an unknown id rather than returning an empty plan silently", () => {
    const preview = cancelPreview([task({ id: "a", status: "running" })], "ghost");
    expect(preview.ids).toEqual([]);
    // The control: the same call for a real task returns something, so the empty result above is specific.
    expect(cancelPreview([task({ id: "a", status: "running" })], "a").ids).toEqual(["a"]);
  });
});

describe("a failed task shows why (measured in a real browser, 2026-12-05)", () => {
  // A real-run defect: a task that failed at worktree allocation rendered as a bare "FAILED" row with no
  // reason. `reasons` was read only from `task.result`, and a failed task has no result — so the one case
  // where the reason is most needed was the case that showed nothing, while the registry held the real
  // message in `lastProblem` the whole time.
  const failed = (lastProblem: string | null): RegistryTask =>
    ({
      id: "t1",
      // `parentId: null` is what makes it a root: `flatten` walks from null, so a fixture without it is not
      // reachable and the row silently does not exist (which is how the first version of this test "failed").
      parentId: null,
      title: "Write hello.txt",
      prompt: "Write hello.txt",
      status: "failed",
      result: null,
      lastProblem,
      dependsOn: [],
    }) as unknown as RegistryTask;

  it("surfaces the registry's lastProblem when there is no result", () => {
    const view = deriveSubagentView([failed('git worktree add failed: "fatal: not a git repository"')]);
    expect(view.rows[0]!.reasons).toEqual(['git worktree add failed: "fatal: not a git repository"']);
  });

  it("does not invent a reason when the registry has none", () => {
    // The other direction, so the fix cannot be "always show something": a failure with no recorded problem
    // must render with no reason rather than a fabricated one.
    const view = deriveSubagentView([failed(null)]);
    expect(view.rows[0]!.reasons).toEqual([]);
  });

  it("still prefers the classified result's own reasons when a result exists", () => {
    // A partial task HAS a result, and its reasons are the classified ones; the registry's lastProblem must not
    // overwrite them.
    const partial = {
      id: "t2",
      parentId: null,
      title: "Partial",
      prompt: "Partial",
      status: "partial",
      result: { status: "partial", summary: "Half done.", changedFiles: [], reasons: ["tests were not run"] },
      lastProblem: "something else entirely",
      dependsOn: [],
    } as unknown as RegistryTask;
    expect(deriveSubagentView([partial]).rows[0]!.reasons).toEqual(["tests were not run"]);
  });
});
