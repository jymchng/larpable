/**
 * Tabs in the terminal: "+" means another shell, "×" closes that shell.
 *
 * The rules that matter are the ones a user feels immediately: `+` must not kill the shell
 * you were reading, closing a tab must leave you looking at a shell rather than an empty
 * pane, and labels must never repeat (closing `Shell 1` of two must not make the next tab a
 * second `Shell 2`).
 */

import { describe, expect, it } from "vitest";

import {
  activeTabOf,
  addTab,
  closeTab,
  MAX_TAB_LABEL_LENGTH,
  normalizeTabLabel,
  renameTab,
  restartTab,
  type ShellTab,
} from "../src/ui/terminal-tabs";

const one: ShellTab = { id: "shell-1", label: "Shell 1" };
const two: ShellTab = { id: "shell-2", label: "Shell 2" };
const three: ShellTab = { id: "shell-3", label: "Shell 3" };

describe("addTab", () => {
  it("appends without touching the shells already open", () => {
    const result = addTab([one], 2);
    expect(result.tabs).toEqual([one, two]);
    expect(result.tab).toEqual(two);
    expect(result.nextNumber).toBe(3);
  });

  it("keeps numbering monotonic, so a closed label is never reused", () => {
    const first = addTab([], 1);
    const second = addTab(first.tabs, first.nextNumber);
    // Close the first, then open another: a length-derived number would repeat "Shell 2".
    const afterClose = closeTab(second.tabs, "shell-1", "shell-2");
    const third = addTab(afterClose.tabs, second.nextNumber);
    expect(third.tabs.map((tab) => tab.label)).toEqual(["Shell 2", "Shell 3"]);
    expect(new Set(third.tabs.map((tab) => tab.id)).size).toBe(2);
  });
});

describe("closeTab", () => {
  it("leaves the selection alone when another tab is closed", () => {
    expect(closeTab([one, two, three], "shell-3", "shell-2")).toEqual({
      tabs: [one, two],
      activeId: "shell-2",
    });
  });

  it("selects the left neighbour when the active tab closes", () => {
    expect(closeTab([one, two, three], "shell-2", "shell-2")).toEqual({
      tabs: [one, three],
      activeId: "shell-1",
    });
  });

  it("selects the first remaining tab when the leftmost active tab closes", () => {
    expect(closeTab([one, two], "shell-1", "shell-1")).toEqual({
      tabs: [two],
      activeId: "shell-2",
    });
  });

  it("selects nothing when the last tab closes", () => {
    expect(closeTab([one], "shell-1", "shell-1")).toEqual({ tabs: [], activeId: null });
  });

  it("ignores an unknown id", () => {
    expect(closeTab([one], "shell-9", "shell-1")).toEqual({ tabs: [one], activeId: "shell-1" });
  });
});

describe("renameTab", () => {
  it("changes only the named tab's label", () => {
    const next = renameTab([one, two, three], "shell-2", "build watcher");
    expect(next.map((tab) => tab.label)).toEqual(["Shell 1", "build watcher", "Shell 3"]);
    // The id is the React key and the handle's key in the panel: a rename must not touch it.
    expect(next.map((tab) => tab.id)).toEqual(["shell-1", "shell-2", "shell-3"]);
    expect(next[0]).toBe(one);
    expect(next[2]).toBe(three);
  });

  it("does not mutate the array it was given", () => {
    const tabs = [one, two];
    renameTab(tabs, "shell-1", "logs");
    expect(tabs).toEqual([one, two]);
  });

  it("collapses whitespace, so a pasted name cannot become two lines of tab strip", () => {
    expect(renameTab([one], "shell-1", "  build\n\twatcher  ")[0]?.label).toBe("build watcher");
  });

  it.each([[""], ["   "], ["\n\t "], ["\u00a0"]])(
    "keeps the old label when the new name is %j",
    (name) => {
      // A rename that produced a blank tab would leave a strip of unlabelled shells that cannot be
      // told apart — strictly worse than not renaming at all.
      expect(renameTab([one, two], "shell-1", name)).toEqual([one, two]);
    },
  );

  it("cuts a name that is too long to fit, rather than refusing it", () => {
    const long = "w".repeat(MAX_TAB_LABEL_LENGTH + 30);
    const label = renameTab([one], "shell-1", long)[0]?.label ?? "";
    expect(label).toHaveLength(MAX_TAB_LABEL_LENGTH);
    expect(long.startsWith(label)).toBe(true);
  });

  it("ignores an unknown id, so a stale rename cannot invent a tab", () => {
    expect(renameTab([one], "shell-9", "ghost")).toEqual([one]);
  });
});

describe("normalizeTabLabel", () => {
  it("answers null for a name that is not a name", () => {
    expect(normalizeTabLabel("")).toBeNull();
    expect(normalizeTabLabel(" \t\n ")).toBeNull();
  });

  it("trims and collapses, leaving a real name alone", () => {
    expect(normalizeTabLabel("logs")).toBe("logs");
    expect(normalizeTabLabel("  shell 2 ")).toBe("shell 2");
  });
});

describe("activeTabOf", () => {  it("falls back to the last tab when the id is stale", () => {
    expect(activeTabOf([one, two], "shell-9")?.id).toBe("shell-2");
  });

  it("has nothing to show when there are no tabs", () => {
    expect(activeTabOf([], "shell-1")).toBeNull();
  });
});

describe("restartTab (PRD 08 §5.2)", () => {
  it("bumps only that tab's generation", () => {
    const tabs = [one, two];
    const result = restartTab(tabs, "shell-2");
    expect(result.tab?.generation).toBe(1);
    expect(result.tabs.map((tab) => tab.generation ?? 0)).toEqual([0, 1]);
  });

  it("keeps the id, so the tab is not replaced in the strip", () => {
    // The React key, the selection and the session's position all follow the id. A restart that
    // allocated a new id would look like closing one tab and opening another.
    const result = restartTab([one], "shell-1");
    expect(result.tab?.id).toBe("shell-1");
    expect(result.tabs[0]?.id).toBe("shell-1");
  });

  it("keeps the label", () => {
    const named: ShellTab = { id: "shell-1", label: "logs", generation: 0 };
    expect(restartTab([named], "shell-1").tab?.label).toBe("logs");
  });

  it("counts from zero for a tab that never carried a generation", () => {
    expect(restartTab([one], "shell-1").tab?.generation).toBe(1);
  });

  it("is monotonic, so a restart can never look like the initial mount", () => {
    let tabs: ShellTab[] = [one];
    for (let expected = 1; expected <= 3; expected += 1) {
      const result = restartTab(tabs, "shell-1");
      tabs = result.tabs;
      expect(result.tab?.generation).toBe(expected);
    }
  });

  it("does not touch the other tabs, and adds none for an unknown id", () => {
    const tabs = [one, two];
    expect(restartTab(tabs, "nope").tabs).toEqual(tabs);
    expect(restartTab(tabs, "nope").tab).toBeNull();
    expect(restartTab(tabs, "shell-1").tabs[1]).toBe(two);
  });
});
