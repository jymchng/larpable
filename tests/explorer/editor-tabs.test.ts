import { describe, expect, it } from "vitest";

import {
  activateTab,
  closeTab,
  closeTabs,
  EMPTY_TABS,
  moveTab,
  openTab,
  pinTab,
  remapTabs,
  restoreTabs,
  tabsClosedBy,
  tabsUnder,
  type TabsState,
} from "@/ui/explorer/editor-tabs";

const state = (tabs: string[], active: string | null = tabs[0] ?? null, preview: string | null = null): TabsState => ({ tabs, active, preview });

describe("editor tabs", () => {
  it("opens after the active tab and activates it", () => {
    let tabs = openTab(EMPTY_TABS, "a");
    tabs = openTab(tabs, "b");
    tabs = activateTab(tabs, "a");
    tabs = openTab(tabs, "c");
    expect(tabs).toEqual({ tabs: ["a", "c", "b"], active: "c", preview: null });
    expect(activateTab(tabs, "zzz")).toBe(tabs);
  });

  it("appends when nothing is active, and opens in the background", () => {
    expect(openTab(state(["a"], null), "b").tabs).toEqual(["a", "b"]);
    const background = openTab(state(["a"]), "b", { background: true });
    expect(background).toEqual({ tabs: ["a", "b"], active: "a", preview: null });
    expect(openTab(EMPTY_TABS, "x", { background: true }).active).toBe("x");
  });

  it("replaces the preview tab with the next preview", () => {
    let tabs = openTab(state(["a"]), "p1", { preview: true });
    expect(tabs).toEqual({ tabs: ["a", "p1"], active: "p1", preview: "p1" });
    tabs = openTab(tabs, "p2", { preview: true });
    expect(tabs).toEqual({ tabs: ["a", "p2"], active: "p2", preview: "p2" });
    // A pinned open adds a tab and keeps the preview.
    tabs = openTab(tabs, "c");
    expect(tabs).toEqual({ tabs: ["a", "p2", "c"], active: "c", preview: "p2" });
  });

  it("pins on a real open of a preview tab and keeps preview on a preview re-open", () => {
    const tabs = state(["a", "p"], "a", "p");
    expect(openTab(tabs, "p")).toEqual({ tabs: ["a", "p"], active: "p", preview: null });
    expect(openTab(tabs, "p", { preview: true }).preview).toBe("p");
    expect(openTab(tabs, "a", { background: true })).toEqual({ tabs: ["a", "p"], active: "a", preview: "p" });
    expect(pinTab(tabs, "p").preview).toBeNull();
    expect(pinTab(tabs, "a")).toBe(tabs);
  });

  it("drops a stale preview pointer", () => {
    expect(openTab(state(["a"], "a", "gone"), "b").preview).toBeNull();
    expect(openTab(state(["a"], "a", "gone"), "b", { preview: true }).tabs).toEqual(["a", "b"]);
  });

  it("closes to the right neighbour, else the left", () => {
    expect(closeTab(state(["a", "b", "c"], "b"), "b")).toEqual({ tabs: ["a", "c"], active: "c", preview: null });
    expect(closeTab(state(["a", "b", "c"], "c"), "c").active).toBe("b");
    expect(closeTab(state(["a"], "a", "a"), "a")).toEqual({ tabs: [], active: null, preview: null });
    expect(closeTab(state(["a", "b"], "a"), "b").active).toBe("a");
    const unchanged = state(["a"]);
    expect(closeTab(unchanged, "zzz")).toBe(unchanged);
    expect(closeTabs(state(["a", "b", "c"], "a"), ["a", "c"])).toEqual({ tabs: ["b"], active: "b", preview: null });
  });

  it("knows what close actions close", () => {
    const tabs = state(["a", "b", "c"], "b");
    expect(tabsClosedBy(tabs, "all", null)).toEqual(["a", "b", "c"]);
    expect(tabsClosedBy(tabs, "close", "b")).toEqual(["b"]);
    expect(tabsClosedBy(tabs, "others", "b")).toEqual(["a", "c"]);
    expect(tabsClosedBy(tabs, "right", "a")).toEqual(["b", "c"]);
    expect(tabsClosedBy(tabs, "close", null)).toEqual([]);
    expect(tabsClosedBy(tabs, "others", "zzz")).toEqual([]);
  });

  it("reorders within bounds", () => {
    const tabs = state(["a", "b", "c"]);
    expect(moveTab(tabs, 0, 2).tabs).toEqual(["b", "c", "a"]);
    expect(moveTab(tabs, 2, 0).tabs).toEqual(["c", "a", "b"]);
    expect(moveTab(tabs, 0, 0)).toBe(tabs);
    expect(moveTab(tabs, -1, 0)).toBe(tabs);
    expect(moveTab(tabs, 0, 3)).toBe(tabs);
  });

  it("remaps tabs on rename, collapsing duplicates", () => {
    const tabs = state(["src/a.ts", "src/b.ts", "x.ts", "lib/a.ts"], "src/a.ts", "src/b.ts");
    expect(remapTabs(tabs, "src", "lib")).toEqual({ tabs: ["lib/a.ts", "lib/b.ts", "x.ts"], active: "lib/a.ts", preview: "lib/b.ts" });
    expect(remapTabs(state([], null), "a", "b")).toEqual({ tabs: [], active: null, preview: null });
    expect(tabsUnder(tabs, "src")).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("restores validated tabs", () => {
    expect(restoreTabs(["a", "a", 3, "", "b"], "b")).toEqual({ tabs: ["a", "b"], active: "b", preview: null });
    expect(restoreTabs(["a"], "missing").active).toBe("a");
    expect(restoreTabs("nope", "a")).toEqual({ tabs: [], active: null, preview: null });
    expect(restoreTabs(["x".repeat(2000), "ok"], null).tabs).toEqual(["ok"]);
    expect(restoreTabs(["a", "b", "c"], null, 2).tabs).toEqual(["a", "b"]);
  });
});
