import { describe, expect, it } from "vitest";

import { deriveAgentActivity, hasToolActivity } from "../src/ui/agent-activity";
import { initialChat, type ChatEntry, type ChatState, type ChatToolEntry } from "../src/ui/chat";

function tool(partial: Partial<ChatToolEntry> & { id: string; name: string }): ChatToolEntry {
  return {
    kind: "tool",
    label: "Working",
    summary: "src/App.tsx",
    parallel: false,
    status: "ok",
    error: null,
    durationMs: 100,
    output: "",
    result: null,
    truncated: false,
    ...partial,
  };
}

function state(entries: ChatState["entries"], running = false): ChatState {
  return { ...initialChat(), entries, running };
}

describe("agent activity timeline", () => {
  it("folds consecutive file writes into one counted line", () => {
    const activity = deriveAgentActivity(
      state([
        tool({ id: "t1", name: "write_file" }),
        tool({ id: "t2", name: "edit_file" }),
        tool({ id: "t3", name: "write_file" }),
      ]),
    );
    expect(activity.items).toHaveLength(1);
    expect(activity.items[0]!.phrase).toBe("Updated 3 files");
    expect(activity.items[0]!.state).toBe("done");
    expect(activity.items[0]!.count).toBe(3);
  });

  it("separates reads, commands, builds and previews", () => {
    const activity = deriveAgentActivity(
      state([
        tool({ id: "t1", name: "read_file" }),
        tool({ id: "t2", name: "execute_command" }),
        tool({ id: "t3", name: "build_project" }),
        tool({ id: "t4", name: "publish_preview" }),
      ]),
    );
    expect(activity.items.map((item) => item.kind)).toEqual([
      "read",
      "command",
      "build",
      "preview",
    ]);
    expect(activity.items[0]!.phrase).toBe("Read a file");
    expect(activity.items[1]!.phrase).toBe("Ran a command");
    expect(activity.items[2]!.phrase).toBe("Built the site");
    expect(activity.items[3]!.phrase).toBe("Published the preview");
  });

  it("shows the active group while the run is in flight, and names it as the live region", () => {
    const activity = deriveAgentActivity(
      state([tool({ id: "t1", name: "write_file", status: "ok" }), tool({ id: "t2", name: "build_project", status: "running" })], true),
    );
    expect(activity.headline).toBe("Working on your website");
    expect(activity.activePhrase).toBe("Building the site");
    expect(activity.items[1]!.state).toBe("active");
    expect(activity.items[1]!.phrase).toBe("Building the site");
  });

  it("fails the whole group when any call in it failed", () => {
    const activity = deriveAgentActivity(
      state([tool({ id: "t1", name: "write_file", status: "failed", error: "boom" })]),
    );
    expect(activity.items[0]!.state).toBe("failed");
    expect(activity.headline).toBe("The last run finished with problems");
  });

  it("keeps only the newest groups; the transcript holds the full record", () => {
    const entries: ChatEntry[] = [];
    for (let index = 0; index < 20; index += 1) {
      // An assistant sentence between two reads closes the group in front of it — the
      // same rule the pane's timeline follows — so this makes 20 groups, not one.
      entries.push({ kind: "notice", id: `x${String(index)}`, tone: "info", text: "…" });
      entries.push(tool({ id: `t${String(index)}`, name: "read_file" }));
    }
    const activity = deriveAgentActivity(state(entries));
    expect(activity.items.length).toBeLessThanOrEqual(8);
  });

  it("answers with an empty timeline before any tool ran", () => {
    const activity = deriveAgentActivity(state([{ kind: "user", id: "u1", text: "hi" }]));
    expect(activity.items).toHaveLength(0);
    expect(activity.headline).toBe("");
    expect(activity.activePhrase).toBeNull();
  });

  it("knows when there is tool activity worth a timeline", () => {
    expect(hasToolActivity([{ kind: "user", id: "u1", text: "hi" }])).toBe(false);
    expect(hasToolActivity([tool({ id: "t1", name: "read_file" })])).toBe(true);
  });
});

describe("the §18.2 browser block", () => {
  it("is empty for a run that never touched the page", () => {
    const activity = deriveAgentActivity(state([tool({ id: "t1", name: "read_file" })]));
    expect(activity.browser).toBe("");
  });

  it("summarises browser work drawn from the same pass as the timeline", () => {
    const activity = deriveAgentActivity(
      state([
        tool({ id: "t1", name: "browser_navigate", summary: "localhost:3000" }),
        tool({ id: "t2", name: "browser_snapshot", summary: "" }),
        tool({ id: "t3", name: "browser_console", summary: "", status: "failed" }),
      ]),
    );
    // The timeline groups them too, so a consumer of either sees one story, not two.
    expect(activity.items.some((item) => item.kind === "browser")).toBe(true);
    expect(activity.browser).toContain("Navigated to localhost:3000");
    expect(activity.browser).toContain("Read the console");
    expect(activity.browser).toContain("1 failed");
  });

  it("survives the timeline's eight-group cap", () => {
    // The block compresses its own repeats, so capping it at eight would drop the navigation that
    // explains everything after it.
    const entries = Array.from({ length: 12 }, (_, index) => tool({ id: `t${String(index)}`, name: "browser_snapshot", summary: "" }));
    const activity = deriveAgentActivity(state(entries));
    expect(activity.browser).toContain("Inspected the page");
    expect(activity.browser).toContain("12 actions");
  });
});
