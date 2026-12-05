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
import type { SubagentActivityEntry } from "../src/agent/subagent-host";

const message = (text: string): SubagentActivityEntry => ({ kind: "message", text });
const tool = (name: string, summary = "src/a.ts"): SubagentActivityEntry => ({ kind: "tool", name, summary });
const activityOf = (id: string, ...entries: SubagentActivityEntry[]) =>
  new Map([[id, { entries, dropped: 0 }]]);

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

/** Type into an input the way a user does: set the value through the prototype setter, then fire `input`. */
function type(host: HTMLElement, testId: string, value: string): void {
  const input = host.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  if (input === null) throw new Error(`no ${testId} to type into`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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
        activity={activityOf("a", message("Read the files"), message("Wrote the form"))}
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

describe("§14.3 activity compression in the row", () => {
  it("shows the grouped counts, and still shows the individual events on request", () => {
    const entries = [
      ...Array.from({ length: 8 }, () => tool("read_file")),
      ...Array.from({ length: 4 }, () => tool("edit_file")),
      tool("execute_command", "bun run build"),
    ];
    const host = mount(
      <SubagentsPanel tree={[task({ id: "a", status: "running" })]} activity={activityOf("a", ...entries)} />,
    );
    expect(all(host, "subagent-activity-group").map((node) => node.textContent)).toEqual([
      "Read 8 files",
      "Modified 4 files",
      "Ran 1 command",
    ]);
    // Compressed, not lost: the events are behind the toggle, not absent from the component.
    expect(one(host, "subagent-event")).toBeNull();
    click(host, "subagent-details-toggle");
    expect(all(host, "subagent-event")).toHaveLength(13);
  });

  it("says how many earlier events the host no longer holds", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "running" })]}
        activity={new Map([["a", { entries: [tool("read_file")], dropped: 3 }]])}
      />,
    );
    expect(one(host, "subagent-activity-dropped")?.textContent).toContain("3 earlier events");
  });

  it("shows no activity block at all when nothing was reported", () => {
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "queued" })]} />);
    // The control for the block above: a task that has done nothing does not get "Read 0 files".
    expect(one(host, "subagent-activity")).toBeNull();
    expect(one(host, "subagent-activity-group")).toBeNull();
  });
});

describe("§14.2 the detail view", () => {
  it("starts collapsed, and the toggle opens and closes it", () => {
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} />);
    expect(one(host, "subagent-details")).toBeNull();
    expect(one(host, "subagent-details-toggle")?.getAttribute("aria-expanded")).toBe("false");

    click(host, "subagent-details-toggle");
    expect(one(host, "subagent-details")).not.toBeNull();
    expect(one(host, "subagent-details-toggle")?.getAttribute("aria-expanded")).toBe("true");
    expect(one(host, "subagent-details-toggle")?.textContent).toContain("Hide details");

    click(host, "subagent-details-toggle");
    expect(one(host, "subagent-details")).toBeNull();
  });

  it("exposes the task description, the worktree path and the branch", () => {
    const prompt = "Add authentication\n\nWith a login form and tests.";
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "running", prompt })]}
        worktrees={new Map([["a", { branch: "agent/a-add-auth", path: "/workspace/.worktrees/a" }]])}
      />,
    );
    click(host, "subagent-details-toggle");
    // The whole prompt, not the row's bounded first line.
    expect(one(host, "subagent-description")?.textContent).toBe(prompt);
    expect(one(host, "subagent-worktree")?.textContent).toBe("/workspace/.worktrees/a");
    expect(one(host, "subagent-detail-branch")?.textContent).toBe("agent/a-add-auth");
  });

  describe("the diff (§14.5)", () => {
    const diffFiles = [
      {
        path: "src/a.ts",
        oldPath: null,
        change: "modified" as const,
        binary: false,
        added: 1,
        removed: 1,
        hunks: [
          {
            header: "@@ -1,2 +1,2 @@",
            section: null,
            lines: [
              { kind: "context" as const, text: "const a = 1;", oldLine: 1, newLine: 1 },
              { kind: "removed" as const, text: "const b = 2;", oldLine: 2, newLine: null },
              { kind: "added" as const, text: "const b = 3;", oldLine: null, newLine: 2 },
            ],
          },
        ],
      },
    ];

    it("asks for the diff when a task's details are opened, and not before", () => {
      // Reachability is the point: before this, `diffs` had no producer, so the whole §14.5 surface was
      // unreachable code that rendered nothing. Opening the row is the moment the diff becomes useful.
      const onRequestDiff = vi.fn();
      const host = mount(
        <SubagentsPanel
          tree={[task({ id: "a", status: "completed", result: result() })]}
          onRequestDiff={onRequestDiff}
        />,
      );
      expect(onRequestDiff).not.toHaveBeenCalled();
      click(host, "subagent-details-toggle");
      expect(onRequestDiff).toHaveBeenCalledWith("a");
    });

    it("does not re-ask for a diff it already has", () => {
      // A fetch per open would run a guest `git` every time the user toggled a row.
      const onRequestDiff = vi.fn();
      const tree = [task({ id: "a", status: "completed", result: result() })];
      const host = mount(
        <SubagentsPanel
          tree={tree}
          diffs={new Map([["a", { ok: true as const, files: diffFiles, truncated: false }]])}
          onRequestDiff={onRequestDiff}
        />,
      );
      click(host, "subagent-details-toggle");
      expect(onRequestDiff).not.toHaveBeenCalled();
    });

    it("renders git's hunks with line numbers rather than a summary of them", () => {
      const host = mount(
        <SubagentsPanel
          tree={[task({ id: "a", status: "completed", result: result() })]}
          diffs={new Map([["a", { ok: true as const, files: diffFiles, truncated: false }]])}
        />,
      );
      click(host, "subagent-details-toggle");
      expect(one(host, "subagent-diff-file")?.textContent).toContain("src/a.ts");
      expect(all(host, "subagent-diff-line-added")).toHaveLength(1);
      expect(all(host, "subagent-diff-line-removed")).toHaveLength(1);
      expect(one(host, "subagent-diff-line-added")?.textContent).toContain("const b = 3;");
      // Both line numbers, because a reviewer reads a hunk by position: `-2` and `+2` here.
      expect(one(host, "subagent-diff-line-removed")?.textContent).toContain("2");
    });

    it("says it could not read the diff instead of showing an empty one", () => {
      // The failure that matters: an unread diff rendered as "no changes" is a false clean bill of health,
      // and it is exactly what a reviewer would approve work on.
      const host = mount(
        <SubagentsPanel
          tree={[task({ id: "a", status: "completed", result: result() })]}
          diffs={new Map([["a", { ok: false as const, reason: "git exited 128: not a git repository" }]])}
        />,
      );
      click(host, "subagent-details-toggle");
      const unavailable = one(host, "subagent-diff-unavailable");
      expect(unavailable?.textContent).toContain("not a git repository");
      expect(unavailable?.textContent).toContain("Could not read");
      expect(one(host, "subagent-diff-empty")).toBeNull();
      expect(one(host, "subagent-diff-file")).toBeNull();
    });

    it("distinguishes a read that found nothing from a read that did not happen", () => {
      const host = mount(
        <SubagentsPanel
          tree={[task({ id: "a", status: "completed", result: result() })]}
          diffs={new Map([["a", { ok: true as const, files: [], truncated: false }]])}
        />,
      );
      click(host, "subagent-details-toggle");
      expect(one(host, "subagent-diff-empty")?.textContent).toContain("read and is empty");
      expect(one(host, "subagent-diff-unavailable")).toBeNull();
    });

    it("says a binary file is binary rather than rendering its bytes as text", () => {
      const host = mount(
        <SubagentsPanel
          tree={[task({ id: "a", status: "completed", result: result() })]}
          diffs={
            new Map([
              [
                "a",
                {
                  ok: true as const,
                  files: [
                    { path: "blob.bin", oldPath: null, change: "modified" as const, binary: true, added: 0, removed: 0, hunks: [] },
                  ],
                  truncated: false,
                },
              ],
            ])
          }
        />,
      );
      click(host, "subagent-details-toggle");
      expect(one(host, "subagent-diff-binary")?.textContent).toContain("Binary file");
    });

    it("says when the diff was truncated, so a partial review is not mistaken for a whole one", () => {
      const host = mount(
        <SubagentsPanel
          tree={[task({ id: "a", status: "completed", result: result() })]}
          diffs={new Map([["a", { ok: true as const, files: diffFiles, truncated: true }]])}
        />,
      );
      click(host, "subagent-details-toggle");
      expect(one(host, "subagent-diff-truncated")?.textContent).toContain("truncated");
    });

    it("renders nothing when no diff has been fetched, rather than claiming there were no changes", () => {
      const host = mount(
        <SubagentsPanel tree={[task({ id: "a", status: "completed", result: result() })]} />,
      );
      click(host, "subagent-details-toggle");
      expect(one(host, "subagent-diff-file")).toBeNull();
      expect(one(host, "subagent-diff-empty")).toBeNull();
      expect(one(host, "subagent-diff-unavailable")).toBeNull();
    });
  });

  it("says a task has no worktree rather than leaving the field empty", () => {
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} />);
    click(host, "subagent-details-toggle");
    expect(one(host, "subagent-worktree")?.textContent).toContain("No worktree");
    expect(one(host, "subagent-detail-branch")).toBeNull();
  });

  it("shows the current activity while running, and the result and test report once settled", () => {
    const running = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "running" })]}
        activity={activityOf("a", tool("read_file", "src/a.ts"), tool("edit_file", "src/a.ts"))}
      />,
    );
    click(running, "subagent-details-toggle");
    expect(one(running, "subagent-current-activity")?.textContent).toBe("edit_file src/a.ts");

    const settled = mount(
      <SubagentsPanel
        tree={[task({ id: "b", status: "completed", result: result({ tests: { executed: ["bun test"], passed: 3, failed: 0 }, summary: "All done." }) })]}
        // Activity is supplied for the settled task too, on purpose: without it, "the line is hidden because
        // the task finished" and "the line is hidden because nothing was recorded" look identical, and a
        // mutation that keys off `activity.length` instead of the status would survive.
        activity={activityOf("b", tool("read_file", "src/a.ts"), tool("edit_file", "src/a.ts"))}
      />,
    );
    click(settled, "subagent-details-toggle");
    // The activity really is there …
    expect(all(settled, "subagent-event")).toHaveLength(2);
    // … and it is still not presented as what the subagent is doing *now*, because it has finished.
    expect(one(settled, "subagent-current-activity")).toBeNull();
    expect(one(settled, "subagent-tests")?.textContent).toBe("bun test — 3 passed, 0 failed.");
    expect(one(settled, "subagent-detail-result")?.textContent).toBe("All done.");
  });

  it("distinguishes 'no test command ran' from 'tests ran and none passed'", () => {
    // The runner's default report has executed=[] and passed/failed=0; a single "0 passed" line would make
    // those two cases indistinguishable, which is the §10 mistake this pane exists to avoid.
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "partial", result: result({ status: "partial", tests: { executed: [], passed: 0, failed: 0 } }) })]}
      />,
    );
    click(host, "subagent-details-toggle");
    expect(one(host, "subagent-tests")?.textContent).toBe("No test command was run.");
  });

  it("lists the tool calls it counted, one line each", () => {
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "running" })]}
        activity={activityOf("a", tool("read_file", "src/a.ts"), message("thinking about it"))}
      />,
    );
    click(host, "subagent-details-toggle");
    expect(one(host, "subagent-tool-calls-count")?.textContent).toBe("Tool calls (1)");
    expect(all(host, "subagent-event").map((node) => node.textContent)).toEqual([
      "read_file src/a.ts",
      "thinking about it",
    ]);
  });

  it("shows every changed file, not the row's first three", () => {
    const files = ["a.ts", "b.ts", "c.ts", "d.ts"];
    const host = mount(
      <SubagentsPanel tree={[task({ id: "a", status: "completed", result: result({ changedFiles: files }) })]} />,
    );
    click(host, "subagent-details-toggle");
    expect(all(host, "subagent-detail-file").map((node) => node.textContent)).toEqual(files);
  });

  it("offers no approve or merge control anywhere, in the row or the details", () => {
    // §11: integration is the foreground agent's deliberate act, via `review_integration` and its own tools.
    // A merge button here would be the auto-merge §11 forbids, wearing a UI.
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "completed", result: result() })]}
        onCancel={vi.fn()}
        onInstruct={vi.fn(() => ({ ok: true as const }))}
      />,
    );
    click(host, "subagent-details-toggle");
    expect(host.textContent).not.toMatch(/merge|approve|integrate/i);
    for (const button of [...host.querySelectorAll("button")]) {
      expect(button.textContent ?? "").not.toMatch(/merge|approve|integrate/i);
      expect(button.getAttribute("aria-label") ?? "").not.toMatch(/merge|approve|integrate/i);
    }
  });

  it("keeps one row's details from opening another's", () => {
    const host = mount(
      <SubagentsPanel tree={[task({ id: "a", status: "running" }), task({ id: "b", status: "running" })]} />,
    );
    click(host, "subagent-details-toggle");
    expect(all(host, "subagent-details")).toHaveLength(1);
    expect(one(host, "subagent-description")?.textContent).toBe("Do the thing");
    // The second toggle is row b's; opening it closes row a's details.
    const toggles = all(host, "subagent-details-toggle");
    expect(toggles).toHaveLength(2);
    act(() => {
      toggles[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(all(host, "subagent-details")).toHaveLength(1);
    expect(all(host, "subagent-details-toggle").map((node) => node.getAttribute("aria-expanded"))).toEqual([
      "false",
      "true",
    ]);
  });
});

describe("§14.5 sending an instruction", () => {
  it("offers the control only when the caller can send, and only inside the details", () => {
    const without = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} />);
    click(without, "subagent-details-toggle");
    expect(one(without, "subagent-instruct-input")).toBeNull();
    expect(one(without, "subagent-instruct")).toBeNull();

    const with_ = mount(
      <SubagentsPanel tree={[task({ id: "a", status: "running" })]} onInstruct={vi.fn(() => ({ ok: true as const }))} />,
    );
    click(with_, "subagent-details-toggle");
    expect(one(with_, "subagent-instruct-input")).not.toBeNull();
  });

  it("sends what was typed, and clears the field when the host accepts it", () => {
    const onInstruct = vi.fn(() => ({ ok: true as const }));
    const host = mount(
      <SubagentsPanel tree={[task({ id: "a", status: "running" })]} onInstruct={onInstruct} />,
    );
    click(host, "subagent-details-toggle");
    type(host, "subagent-instruct-input", "use the existing helper");
    click(host, "subagent-instruct");

    expect(onInstruct).toHaveBeenCalledWith("a", "use the existing helper");
    expect(host.querySelector<HTMLInputElement>('[data-testid="subagent-instruct-input"]')?.value).toBe("");
    expect(one(host, "subagent-instruct-refusal")).toBeNull();
  });

  it("shows the host's refusal reason and keeps the text, because nothing was sent", () => {
    const onInstruct = vi.fn(() => ({ ok: false as const, reason: 'Task "a" is not running (status: completed).' }));
    const host = mount(
      <SubagentsPanel tree={[task({ id: "a", status: "completed", result: result() })]} onInstruct={onInstruct} />,
    );
    click(host, "subagent-details-toggle");
    type(host, "subagent-instruct-input", "please stop");
    click(host, "subagent-instruct");

    // The reason is the host's own words, including the status: a silent no-op would look like a send.
    expect(one(host, "subagent-instruct-refusal")?.textContent).toContain("not running");
    expect(one(host, "subagent-instruct-refusal")?.textContent).toContain("completed");
    expect(host.querySelector<HTMLInputElement>('[data-testid="subagent-instruct-input"]')?.value).toBe("please stop");
  });

  it("sends on Enter as well as on the button", () => {
    const onInstruct = vi.fn(() => ({ ok: true as const }));
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} onInstruct={onInstruct} />);
    click(host, "subagent-details-toggle");
    type(host, "subagent-instruct-input", "go on");
    const input = host.querySelector<HTMLInputElement>('[data-testid="subagent-instruct-input"]')!;
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onInstruct).toHaveBeenCalledWith("a", "go on");
  });

  it("does not send a blank instruction", () => {
    const onInstruct = vi.fn(() => ({ ok: true as const }));
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} onInstruct={onInstruct} />);
    click(host, "subagent-details-toggle");
    type(host, "subagent-instruct-input", "   ");
    click(host, "subagent-instruct");
    expect(onInstruct).not.toHaveBeenCalled();
  });

  it("reports a throwing caller instead of letting the click vanish", () => {
    const onInstruct = vi.fn(() => {
      throw new Error("host is gone");
    });
    const host = mount(<SubagentsPanel tree={[task({ id: "a", status: "running" })]} onInstruct={onInstruct} />);
    click(host, "subagent-details-toggle");
    type(host, "subagent-instruct-input", "hello");
    click(host, "subagent-instruct");
    expect(one(host, "subagent-instruct-refusal")?.textContent).toContain("host is gone");
  });
});

describe("§14.5 an accepted instruction can be qualified by the caller", () => {
  it("shows the caller's notice on success", () => {
    // The panel does not own the words for what an acceptance means: only the caller knows whether its
    // `instruct` reached a running loop. So an acceptance may carry a notice and the panel must render it
    // rather than drop it on the floor. The app itself no longer sends one (a delivery into an opened
    // channel needs no qualification), but the seam stays for a caller that does — and this test is what
    // keeps the seam from being silently deleted as unused.
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "running" })]}
        onInstruct={() => ({ ok: true as const, notice: "Queued for the running loop's next turn." })}
      />,
    );
    click(host, "subagent-details-toggle");
    type(host, "subagent-instruct-input", "use the helper");
    click(host, "subagent-instruct");

    expect(one(host, "subagent-instruct-notice")?.textContent).toContain("next turn");
    // An acceptance must not also paint a refusal: the two blocks are told apart by `ok`, never by which
    // fields happen to be present on the object.
    expect(one(host, "subagent-instruct-refusal")).toBeNull();
    // The control: an acceptance with no notice shows no notice, so this is not unconditional text.
    const silent = mount(
      <SubagentsPanel tree={[task({ id: "a", status: "running" })]} onInstruct={() => ({ ok: true as const })} />,
    );
    click(silent, "subagent-details-toggle");
    type(silent, "subagent-instruct-input", "go");
    click(silent, "subagent-instruct");
    expect(one(silent, "subagent-instruct-notice")).toBeNull();
    expect(one(silent, "subagent-instruct-refusal")).toBeNull();
  });

  it("shows the refusal, not a notice, when the feedback carries both fields", () => {
    // The union makes `notice` unreachable on a refusal, but a caller can still pass an object with extra
    // fields at runtime. This pins that the panel branches on `ok` rather than on the presence of `notice` —
    // the mutation that dropped the `ok` test from that condition is otherwise behaviourally identical and
    // would survive, which is exactly the kind of inert-looking guard this repo's notes warn about.
    const host = mount(
      <SubagentsPanel
        tree={[task({ id: "a", status: "completed", result: result() })]}
        onInstruct={() =>
          ({ ok: false as const, reason: "Task \"a\" is not running (status: completed).", notice: "Sent." }) as never
        }
      />,
    );
    click(host, "subagent-details-toggle");
    type(host, "subagent-instruct-input", "hello");
    click(host, "subagent-instruct");

    expect(one(host, "subagent-instruct-refusal")?.textContent).toContain("is not running");
    expect(one(host, "subagent-instruct-notice")).toBeNull();
  });
});
