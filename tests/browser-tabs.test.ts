import { describe, expect, it } from "vitest";

import {
  activeTab,
  beginBrowserTabs,
  browserTabsReducer,
  canCloseTab,
  canOpenTab,
  clampZoom,
  currentSession,
  DEFAULT_MAX_TABS,
  newTabBlockedReason,
  nextTabId,
  parseStoredSession,
  placementForPort,
  serializeSession,
  stepZoom,
  tabCanGoBack,
  tabCanGoForward,
  tabPath,
  type BrowserTabsAction,
  type BrowserTabsState,
} from "../src/ui/browser-tabs";

function run(state: BrowserTabsState, ...actions: BrowserTabsAction[]): BrowserTabsState {
  return actions.reduce(browserTabsReducer, state);
}

const tabs = (state: BrowserTabsState) => currentSession(state).tabs;
const active = (state: BrowserTabsState) => activeTab(currentSession(state));

/** Point `tabId` at an open port, as `usePortBrowser` does after a successful check. */
function openPort(state: BrowserTabsState, tabId: string, port: number, path = "/"): BrowserTabsState {
  return run(
    state,
    { type: "showPort", tabId, port, path, view: { kind: "connecting", port, path } },
    { type: "guest", tabId, view: { kind: "open", port, path, nonce: 1 } },
  );
}

describe("a new session", () => {
  it("opens on one build tab, owned by its workspace", () => {
    const state = beginBrowserTabs("w1", { now: 5 });
    const session = currentSession(state);
    expect(session.workspaceId).toBe("w1");
    expect(session.createdAt).toBe(5);
    expect(session.tabs).toHaveLength(1);
    expect(session.tabs[0]).toMatchObject({ kind: "build", loading: false, zoom: 1, guest: null });
    expect(session.activeTabId).toBe(session.tabs[0]!.id);
    expect(state.maxTabs).toBe(DEFAULT_MAX_TABS);
    expect(DEFAULT_MAX_TABS).toBe(8);
  });
});

describe("open", () => {
  it("adds a blank tab after the active one and activates it", () => {
    let state = beginBrowserTabs("w");
    const first = active(state).id;
    state = run(state, { type: "open" }, { type: "activate", tabId: first }, { type: "open" });
    expect(tabs(state).map((tab) => tab.kind)).toEqual(["build", "blank", "blank"]);
    // The third tab was opened from the first, so it sits right after it.
    expect(tabs(state)[1]!.id).toBe(active(state).id);
  });

  it("opens with an address: a port tab is loading from the start", () => {
    const state = run(beginBrowserTabs("w"), { type: "open", target: { kind: "port", port: 3000, path: "/a" } });
    expect(active(state)).toMatchObject({ kind: "port", port: 3000, loading: true });
    expect(tabPath(active(state))).toBe("/a");
  });

  it("names the next tab before it is opened", () => {
    const state = beginBrowserTabs("w");
    const id = nextTabId(state);
    expect(active(run(state, { type: "open" })).id).toBe(id);
  });

  it("stops at the limit and says why", () => {
    let state = beginBrowserTabs("w", { maxTabs: 3 });
    state = run(state, { type: "open" }, { type: "open" });
    expect(tabs(state)).toHaveLength(3);
    expect(canOpenTab(state)).toBe(false);
    expect(newTabBlockedReason(state)).toMatch(/3 tabs is the limit/);
    expect(run(state, { type: "open" })).toBe(state);
    state = run(state, { type: "close", tabId: active(state).id });
    expect(newTabBlockedReason(state)).toBeNull();
  });
});

describe("close", () => {
  it("activates the right-hand neighbour, or the left one at the end", () => {
    let state = run(beginBrowserTabs("w"), { type: "open" }, { type: "open" });
    const [a, b, c] = tabs(state).map((tab) => tab.id);
    state = run(state, { type: "activate", tabId: b! }, { type: "close", tabId: b! });
    expect(active(state).id).toBe(c);
    state = run(state, { type: "close", tabId: c! });
    expect(active(state).id).toBe(a);
  });

  it("keeps the active tab when a background tab closes", () => {
    let state = run(beginBrowserTabs("w"), { type: "open" });
    const [first, second] = tabs(state).map((tab) => tab.id);
    state = run(state, { type: "close", tabId: first! });
    expect(active(state).id).toBe(second);
  });

  it("leaves one blank tab when the last one closes, and cannot close that", () => {
    let state = openPort(beginBrowserTabs("w"), active(beginBrowserTabs("w")).id, 3000);
    state = run(state, { type: "close", tabId: active(state).id });
    expect(tabs(state)).toHaveLength(1);
    expect(active(state).kind).toBe("blank");
    expect(canCloseTab(currentSession(state), active(state))).toBe(false);
    expect(run(state, { type: "close", tabId: active(state).id })).toBe(state);
  });

  it("ignores an id that is not a tab", () => {
    const state = beginBrowserTabs("w");
    expect(run(state, { type: "close", tabId: "nope" })).toBe(state);
  });
});

describe("activate and cycle", () => {
  it("activates a tab, and wraps when cycling", () => {
    let state = run(beginBrowserTabs("w"), { type: "open" }, { type: "open" });
    const ids = tabs(state).map((tab) => tab.id);
    state = run(state, { type: "cycle", delta: 1 });
    expect(active(state).id).toBe(ids[0]);
    state = run(state, { type: "cycle", delta: -1 });
    expect(active(state).id).toBe(ids[2]);
    state = run(state, { type: "activate", tabId: ids[1]! });
    expect(active(state).id).toBe(ids[1]);
    expect(run(state, { type: "activate", tabId: "nope" })).toBe(state);
  });
});

describe("navigation", () => {
  it("keeps an independent history per tab", () => {
    let state = beginBrowserTabs("w");
    const a = active(state).id;
    state = run(state, { type: "navigate", tabId: a, path: "/one" }, { type: "navigate", tabId: a, path: "/two" });
    state = run(state, { type: "open", target: { kind: "build", path: "/x" } });
    const b = active(state).id;
    state = run(state, { type: "loaded", tabId: b }, { type: "visit", tabId: b, path: "/y" });

    state = run(state, { type: "back", tabId: a });
    const tabA = tabs(state).find((tab) => tab.id === a)!;
    const tabB = tabs(state).find((tab) => tab.id === b)!;
    expect(tabPath(tabA)).toBe("/one");
    expect(tabCanGoForward(tabA)).toBe(true);
    // Back in A did nothing to B.
    expect(tabPath(tabB)).toBe("/y");
    expect(tabCanGoForward(tabB)).toBe(false);
    expect(tabCanGoBack(tabB)).toBe(true);
  });

  it("loads on navigate/back/forward/reload and only records on visit", () => {
    let state = beginBrowserTabs("w");
    const id = active(state).id;
    state = run(state, { type: "visit", tabId: id, path: "/seen" });
    expect(active(state).navigation.nonce).toBe(0);
    expect(active(state).loading).toBe(false);
    state = run(state, { type: "navigate", tabId: id, path: "/go" });
    expect(active(state).navigation).toEqual({ path: "/go", nonce: 1 });
    expect(active(state).loading).toBe(true);
    state = run(state, { type: "loaded", tabId: id, title: "Go" });
    expect(active(state)).toMatchObject({ loading: false, title: "Go" });
    state = run(state, { type: "reload", tabId: id });
    expect(active(state).navigation).toEqual({ path: "/go", nonce: 2 });
    state = run(state, { type: "stop", tabId: id });
    expect(active(state).loading).toBe(false);
  });

  it("ignores the previous document's path while a navigation loads, until the load event", () => {
    let state = beginBrowserTabs("w");
    const id = active(state).id;
    state = run(state, { type: "navigate", tabId: id, path: "/next" });
    // The frame still shows "/" for a moment: that must not be pushed over "/next".
    expect(run(state, { type: "visit", tabId: id, path: "/" })).toBe(state);
    // A redirect seen on the load event is recorded.
    state = run(state, { type: "visit", tabId: id, path: "/login", settled: true });
    expect(tabPath(active(state))).toBe("/login");
  });

  it("visiting the page on screen is not a change", () => {
    const state = beginBrowserTabs("w");
    expect(run(state, { type: "visit", tabId: active(state).id, path: "/" })).toBe(state);
  });

  it("starts a fresh history when a tab moves to another port, and keeps it on the same port", () => {
    let state = beginBrowserTabs("w");
    const id = active(state).id;
    state = run(state, { type: "navigate", tabId: id, path: "/build-page" });
    state = openPort(state, id, 3000, "/a");
    expect(active(state)).toMatchObject({ kind: "port", port: 3000 });
    expect(tabCanGoBack(active(state))).toBe(false);
    state = openPort(state, id, 3000, "/b");
    expect(tabPath(active(state))).toBe("/b");
    expect(tabCanGoBack(active(state))).toBe(true);
  });

  it("keeps the page on screen while the port it shows is checked again", () => {
    let state = beginBrowserTabs("w");
    const id = active(state).id;
    state = openPort(state, id, 3000);
    state = run(state, { type: "showPort", tabId: id, port: 3000, path: "/", view: { kind: "connecting", port: 3000, path: "/" } });
    expect(active(state).guest).toMatchObject({ kind: "open", port: 3000 });
    expect(active(state).loading).toBe(true);
    // A different port is different content: that one says "connecting".
    state = run(state, { type: "showPort", tabId: id, port: 4000, path: "/", view: { kind: "connecting", port: 4000, path: "/" } });
    expect(active(state).guest).toMatchObject({ kind: "connecting", port: 4000 });
  });

  it("drops a port answer for a tab that has moved on", () => {
    let state = beginBrowserTabs("w");
    const id = active(state).id;
    state = run(state, { type: "showPort", tabId: id, port: 3000, path: "/", view: { kind: "connecting", port: 3000, path: "/" } });
    state = run(state, { type: "showBuild", tabId: id });
    const after = run(state, { type: "guest", tabId: id, view: { kind: "open", port: 3000, path: "/", nonce: 1 } });
    expect(after).toBe(state);
  });

  it("titles are per tab and clear on new content", () => {
    let state = run(beginBrowserTabs("w"), { type: "title", tabId: "tab-1", title: "Home" });
    expect(active(state).title).toBe("Home");
    expect(run(state, { type: "title", tabId: "tab-1", title: "Home" })).toBe(state);
    state = openPort(state, "tab-1", 3000);
    expect(active(state).title).toBeUndefined();
  });
});

describe("zoom", () => {
  it("steps through the levels and stays within them", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.5, -1)).toBe(0.5);
    expect(clampZoom(1.04)).toBe(1);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("is per tab", () => {
    let state = run(beginBrowserTabs("w"), { type: "open" });
    const [a, b] = tabs(state).map((tab) => tab.id);
    state = run(state, { type: "zoom", tabId: a!, zoom: 1.25 });
    expect(tabs(state).find((tab) => tab.id === a)!.zoom).toBe(1.25);
    expect(tabs(state).find((tab) => tab.id === b)!.zoom).toBe(1);
  });
});

describe("workspaces", () => {
  it("keeps a session per workspace and never shows another workspace's tabs", () => {
    let state = beginBrowserTabs("w1");
    state = openPort(state, active(state).id, 3000);
    state = run(state, { type: "open", target: { kind: "port", port: 4000 } });
    expect(tabs(state)).toHaveLength(2);

    state = run(state, { type: "workspace", workspaceId: "w2" });
    expect(currentSession(state).workspaceId).toBe("w2");
    expect(tabs(state)).toHaveLength(1);
    expect(active(state).kind).toBe("build");
    // Tab ids are unique across workspaces, so an id from w1 cannot address a w2 tab.
    const w1Ids = state.sessions.w1!.tabs.map((tab) => tab.id);
    expect(w1Ids).not.toContain(active(state).id);
    expect(run(state, { type: "activate", tabId: w1Ids[0]! })).toBe(state);
    expect(run(state, { type: "close", tabId: w1Ids[0]! })).toBe(state);
    expect(placementForPort(state, 3000, false)).toEqual({ kind: "tab", tabId: active(state).id });
  });

  it("unloads the port tabs of a workspace that is left, so they are checked again on return", () => {
    let state = beginBrowserTabs("w1");
    state = openPort(state, active(state).id, 3000);
    state = run(state, { type: "workspace", workspaceId: "w2" }, { type: "workspace", workspaceId: "w1" });
    expect(active(state)).toMatchObject({ kind: "port", port: 3000, guest: null, loading: false });
    // The rest of the tab (its address) is kept.
    expect(tabPath(active(state))).toBe("/");
  });

  it("restores a stored session for a workspace seen for the first time", () => {
    const restore = parseStoredSession(
      JSON.stringify({ active: 1, tabs: [{ kind: "build", path: "/a", zoom: 1 }, { kind: "port", port: 5173, path: "/b", zoom: 1.25 }] }),
    );
    const state = run(beginBrowserTabs("w1"), { type: "workspace", workspaceId: "w2", restore });
    expect(tabs(state).map((tab) => tab.kind)).toEqual(["build", "port"]);
    expect(active(state)).toMatchObject({ port: 5173, zoom: 1.25, guest: null });
    expect(tabPath(active(state))).toBe("/b");
  });

  it("ignores a switch to the workspace already shown", () => {
    const state = beginBrowserTabs("w1");
    expect(run(state, { type: "workspace", workspaceId: "w1" })).toBe(state);
  });
});

describe("placementForPort", () => {
  it("uses the active tab when it is blank, or an empty build tab", () => {
    let state = beginBrowserTabs("w");
    expect(placementForPort(state, 3000, false)).toEqual({ kind: "tab", tabId: active(state).id });
    expect(placementForPort(state, 3000, true)).toEqual({ kind: "new" });
    state = run(state, { type: "open" });
    expect(placementForPort(state, 3000, true)).toEqual({ kind: "tab", tabId: active(state).id });
  });

  it("uses the active tab when it is already on that port, else the port's own tab, else a new one", () => {
    let state = beginBrowserTabs("w");
    const first = active(state).id;
    state = openPort(state, first, 3000);
    expect(placementForPort(state, 3000, true)).toEqual({ kind: "tab", tabId: first });
    state = run(state, { type: "open", target: { kind: "build" } });
    expect(placementForPort(state, 3000, true)).toEqual({ kind: "tab", tabId: first });
    expect(placementForPort(state, 4000, true)).toEqual({ kind: "new" });
  });

  it("falls back to the active tab at the limit", () => {
    let state = beginBrowserTabs("w", { maxTabs: 1 });
    state = openPort(state, active(state).id, 3000);
    expect(placementForPort(state, 4000, true)).toEqual({ kind: "tab", tabId: active(state).id });
  });
});

describe("buildChanged", () => {
  it("starts every build tab again at the new build's root", () => {
    let state = beginBrowserTabs("w");
    const id = active(state).id;
    state = run(state, { type: "navigate", tabId: id, path: "/deep" });
    state = run(state, { type: "buildChanged", open: true });
    expect(tabPath(active(state))).toBe("/");
    expect(tabCanGoBack(active(state))).toBe(false);
  });

  it("brings the build forward: its tab, a blank tab, or a new tab", () => {
    let state = beginBrowserTabs("w");
    const buildTab = active(state).id;
    state = run(state, { type: "open", target: { kind: "port", port: 3000 } });
    state = run(state, { type: "buildChanged", open: true });
    expect(active(state).id).toBe(buildTab);

    state = run(state, { type: "close", tabId: buildTab }, { type: "open" });
    const blank = active(state).id;
    state = run(state, { type: "buildChanged", open: true });
    expect(active(state)).toMatchObject({ id: blank, kind: "build" });

    state = run(state, { type: "close", tabId: blank });
    expect(active(state).kind).toBe("port");
    state = run(state, { type: "buildChanged", open: true });
    expect(tabs(state)).toHaveLength(2);
    expect(active(state).kind).toBe("build");
  });

  it("does not bring anything forward when the build went away", () => {
    let state = run(beginBrowserTabs("w"), { type: "open", target: { kind: "port", port: 3000 } });
    const portTab = active(state).id;
    state = run(state, { type: "buildChanged", open: false });
    expect(active(state).id).toBe(portTab);
  });
});

describe("persistence", () => {
  it("stores addresses and zoom, never gateway answers, and reads them back", () => {
    let state = beginBrowserTabs("w");
    state = openPort(state, active(state).id, 3000, "/app");
    state = run(state, { type: "zoom", tabId: active(state).id, zoom: 1.5 }, { type: "open" });
    const raw = serializeSession(currentSession(state));
    expect(raw).not.toContain("nonce");
    expect(parseStoredSession(raw)).toEqual({
      active: 1,
      tabs: [
        { kind: "port", port: 3000, path: "/app", zoom: 1.5 },
        { kind: "blank", path: "/", zoom: 1 },
      ],
    });
  });

  it("refuses anything that is not a stored session, without throwing", () => {
    expect(parseStoredSession(null)).toBeNull();
    expect(parseStoredSession("{")).toBeNull();
    expect(parseStoredSession("[]")).toBeNull();
    expect(parseStoredSession(JSON.stringify({ tabs: [] }))).toBeNull();
    expect(
      parseStoredSession(JSON.stringify({ active: 9, tabs: [{ kind: "port", port: 99999, path: "/" }, { kind: "build", path: "x" }] })),
    ).toEqual({ active: 0, tabs: [{ kind: "build", path: "/", zoom: 1 }] });
  });

  it("restores no more tabs than the limit", () => {
    const restore = { active: 0, tabs: Array.from({ length: 12 }, () => ({ kind: "blank" as const, path: "/", zoom: 1 })) };
    expect(tabs(beginBrowserTabs("w", { restore }))).toHaveLength(DEFAULT_MAX_TABS);
  });
});
