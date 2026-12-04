// @vitest-environment jsdom
/**
 * The Subagents panel (§14).
 *
 * These assert the things a person would otherwise be misled by, because the pane's failures are silent:
 * a blocked task that looks merely slow, a queued task that looks like it is starting, a failure rendered
 * as success, and colour as the only carrier of status. Each has a contrasting case so it can fail.
 *
 * Uses `createRoot` and `act` like every other component test here; this repo has no testing-library and
 * adding a dependency for a pane is not worth the install.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SubagentsPanel } from "../src/ui/subagents-panel";
import type { RegistryTask } from "../src/agent/task-registry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

function mount(node: React.ReactNode): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
  return container;
}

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

function result(overrides: Record<string, unknown> = {}): NonNullable<RegistryTask["result"]> {
  return {
    taskId: "a",
    summary: "Implemented it.",
    changedFiles: ["src/a.ts"],
    commits: ["c1"],
    tests: { executed: [], passed: 1, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "",
    status: "completed",
    reasons: [],
    ...overrides,
  } as NonNullable<RegistryTask["result"]>;
}

const all = (host: HTMLElement, testId: string): HTMLElement[] => [
  ...host.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];
const one = (host: HTMLElement, testId: string): HTMLElement | null =>
  host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** Click a button inside `act`, so React's state update is flushed before the assertion. */
function click(host: HTMLElement, testId: string): void {
  const button = host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (button === null) throw new Error(`no ${testId} to click`);
  act(() => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("the empty and unavailable states", () => {
  it("says no subagents yet, and explains what will appear", () => {
    const host = mount(<SubagentsPanel tree={[]} />);
    expect(one(host, "subagents-empty")).not.toBeNull();
    expect(host.textContent).toContain("No subagents yet");
  });

  it("prefers an unavailable reason over the empty state, so 'empty' is not shown when it is 'unavailable'", () => {
    const host = mount(<SubagentsPanel tree={[]} unavailableReason="Delegation is switched off in Settings." />);
    expect(one(host, "subagents-unavailable")).not.toBeNull();
    expect(one(host, "subagents-empty")).toBeNull();
    expect(host.textContent).toContain("switched off");
  });
});

describe("status is never colour alone", () => {
  it("renders the status word for every state", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "1", status: "running" }), task({ id: "2", status: "failed" }), task({ id: "3", status: "completed" })]}
      />,
    );
    expect(all(host, "subagent-status").map((node) => node.textContent)).toEqual(["Running", "Failed", "Completed"]);
  });

  it("distinguishes needs-review from failed in words, because §10 keeps them distinct", () => {
    const host = mount(
      <SubagentsPanel
        tree={[
          task({ id: "1", status: "partial" }),
          task({ id: "2", status: "needs-intervention" }),
          task({ id: "3", status: "failed" }),
        ]}
      />,
    );
    expect(all(host, "subagent-status").map((node) => node.textContent)).toEqual(["Needs review", "Needs you", "Failed"]);
  });
});

describe("a stalled queue must not look like progress", () => {
  it("names the failed prerequisite on a blocked task", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "failed", status: "failed" }), task({ id: "blocked", status: "queued", dependsOn: ["failed"] })]}
      />,
    );
    const blocked = one(host, "subagent-blocked");
    expect(blocked?.textContent).toContain("failed");
    expect(blocked?.textContent).toContain("did not finish cleanly");
  });

  it("does not show a blocking notice for a task merely waiting on a running one", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "running", status: "running" }), task({ id: "waiting", status: "queued", dependsOn: ["running"] })]}
      />,
    );
    // The control: the warning exists for a failed prerequisite, so its absence here is specific.
    expect(one(host, "subagent-blocked")).toBeNull();
  });

  it("shows a queued task as Queued, never as Running", () => {
    const host = mount(<SubagentsPanel tree={[task({ id: "q", status: "queued" })]} />);
    expect(one(host, "subagent-status")?.textContent).toBe("Queued");
    expect(one(host, "subagent-last-message")).toBeNull();
  });
});

describe("the header must not overstate", () => {
  it("leads with the failure when a finished tree is not clean", () => {
    const host = mount(
      <SubagentsPanel tree={[task({ id: "1", status: "failed" }), task({ id: "2", status: "failed" })]} />,
    );
    const header = one(host, "subagents-overall")?.textContent ?? "";
    expect(header).toContain("not cleanly");
    // The dishonest version would be a bare "2 subagents finished." with no mention of the failures.
    expect(header).not.toBe("2 subagents finished.");
  });

  it("shows the limit beside the running count, so '2 running' is unambiguous", () => {
    const host = mount(
      <SubagentsPanel tree={[task({ id: "1", status: "running" })]} capacity={{ running: 1, queued: 0, max: 3 }} />,
    );
    expect(one(host, "subagents-header")?.textContent).toContain("1 / 3 running");
  });
});

describe("worktrees and evidence", () => {
  it("shows the branch each subagent is working on", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "running" })]}
        worktrees={new Map([["a", { branch: "agent/a-do-the-thing", path: "/workspace/.worktrees/a" }]])}
      />,
    );
    expect(one(host, "subagent-branch")?.textContent).toContain("agent/a-do-the-thing");
  });

  it("shows the progress step count and the last message, not a percentage", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "running" })]}
        progress={new Map([["a", ["Read the files", "Wrote the form"]]])}
      />,
    );
    expect(one(host, "subagent-steps")?.textContent).toContain("2 steps");
    expect(one(host, "subagent-last-message")?.textContent).toBe("Wrote the form");
    // No progressbar exists at all: there is no honest value to give it.
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("shows a result's summary, its reasons and its changed files", () => {
    const host = mount(
      <SubagentsPanel
        tree={[
          task({
            id: "a",
            status: "partial",
            result: result({ status: "partial", summary: "Half done.", reasons: ["One test failed."], changedFiles: ["a.ts", "b.ts"] }),
          }),
        ]}
      />,
    );
    expect(one(host, "subagent-summary")?.textContent).toBe("Half done.");
    expect(one(host, "subagent-reasons")?.textContent).toContain("One test failed.");
    expect(one(host, "subagent-files")?.textContent).toContain("2 files");
  });

  it("indents a child task so the tree reads as a tree", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "parent", status: "running" }), task({ id: "child", parentId: "parent", status: "queued" })]}
      />,
    );
    const rows = all(host, "subagent-row");
    expect(rows[0]?.getAttribute("style")).toContain("0px");
    expect(rows[1]?.getAttribute("style")).toContain("10px");
  });
});

describe("cancel is confirmed, and offered only where it means something", () => {
  it("asks before stopping, then calls onCancel on confirm", () => {
    const onCancel = vi.fn();
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} onCancel={onCancel} />);

    click(host, "subagent-cancel");
    // The first click asks; it does not stop anything.
    expect(onCancel).not.toHaveBeenCalled();

    click(host, "subagent-cancel-confirm");
    expect(onCancel).toHaveBeenCalledWith("a");
  });

  it("does not stop anything when the user keeps it", () => {
    const onCancel = vi.fn();
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} onCancel={onCancel} />);

    click(host, "subagent-cancel");
    click(host, "subagent-cancel-dismiss");
    expect(onCancel).not.toHaveBeenCalled();
    // The control: the asking button is back, so the dismissal did not remove the affordance.
    expect(one(host, "subagent-cancel")).not.toBeNull();
  });

  it("offers no cancel for a finished task, because nothing would be stopped", () => {
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "completed", result: result() })]} onCancel={vi.fn()} />);
    expect(one(host, "subagent-cancel")).toBeNull();
  });

  it("offers no cancel when the caller has no way to cancel", () => {
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} />);
    expect(one(host, "subagent-cancel")).toBeNull();
  });
});
