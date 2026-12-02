/**
 * The editor's tab strip as pure data (PRD 06 §6.8). Tabs are paths — never contents: a tab is
 * a promise to read that file from the workspace, which is what makes restoring them honest.
 *
 * A *preview* tab (single click in the tree) is replaced by the next single click, so browsing a
 * folder does not leave a trail of tabs; editing it, double-clicking it or "Open in new tab"
 * pins it.
 */

import { isWithin, remapPath } from "@/ui/explorer/paths";

export interface TabsState {
  tabs: readonly string[];
  active: string | null;
  /** The one unpinned tab, if any. */
  preview: string | null;
}

export const EMPTY_TABS: TabsState = { tabs: [], active: null, preview: null };

export interface OpenTabOptions {
  /** Replace the current preview tab instead of adding one. */
  preview?: boolean;
  /** Add the tab without switching to it. */
  background?: boolean;
}

export function openTab(state: TabsState, path: string, options: OpenTabOptions = {}): TabsState {
  if (state.tabs.includes(path)) {
    // Opening an open tab "for real" pins it.
    const preview = options.preview === true ? state.preview : state.preview === path ? null : state.preview;
    return { tabs: state.tabs, active: options.background === true ? state.active : path, preview };
  }
  let tabs = [...state.tabs];
  if (options.preview === true && state.preview !== null && tabs.includes(state.preview)) {
    tabs[tabs.indexOf(state.preview)] = path;
  } else {
    const at = state.active === null ? -1 : tabs.indexOf(state.active);
    tabs = at === -1 ? [...tabs, path] : [...tabs.slice(0, at + 1), path, ...tabs.slice(at + 1)];
  }
  return {
    tabs,
    active: options.background === true ? (state.active ?? path) : path,
    preview: options.preview === true ? path : state.preview !== null && tabs.includes(state.preview) ? state.preview : null,
  };
}

export function pinTab(state: TabsState, path: string): TabsState {
  return state.preview === path ? { ...state, preview: null } : state;
}

export function activateTab(state: TabsState, path: string): TabsState {
  return state.tabs.includes(path) ? { ...state, active: path } : state;
}

/** Close one tab; the active tab moves to the right-hand neighbour, else the left. */
export function closeTab(state: TabsState, path: string): TabsState {
  const index = state.tabs.indexOf(path);
  if (index === -1) return state;
  const tabs = state.tabs.filter((tab) => tab !== path);
  let active = state.active;
  if (active === path) active = tabs[index] ?? tabs[index - 1] ?? null;
  return { tabs, active, preview: state.preview === path ? null : state.preview };
}

export function closeTabs(state: TabsState, paths: readonly string[]): TabsState {
  return paths.reduce(closeTab, state);
}

/** Which tabs an action would close — so the caller can ask about the dirty ones first. */
export function tabsClosedBy(state: TabsState, action: "close" | "others" | "all" | "right", path: string | null): string[] {
  if (action === "all") return [...state.tabs];
  if (path === null || !state.tabs.includes(path)) return [];
  if (action === "close") return [path];
  if (action === "right") return state.tabs.slice(state.tabs.indexOf(path) + 1);
  return state.tabs.filter((tab) => tab !== path);
}

export function moveTab(state: TabsState, from: number, to: number): TabsState {
  if (from < 0 || from >= state.tabs.length || to < 0 || to >= state.tabs.length || from === to) return state;
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(from, 1);
  tabs.splice(to, 0, moved as string);
  return { ...state, tabs };
}

/** A rename or move: every tab at or under `from` follows it. */
export function remapTabs(state: TabsState, from: string, to: string): TabsState {
  const map = (path: string) => remapPath(path, from, to) ?? path;
  const tabs: string[] = [];
  for (const tab of state.tabs.map(map)) if (!tabs.includes(tab)) tabs.push(tab);
  return {
    tabs,
    active: state.active === null ? null : map(state.active),
    preview: state.preview === null ? null : map(state.preview),
  };
}

/** Tabs at or under a deleted path (they stay open, marked deleted, until the user closes them). */
export function tabsUnder(state: TabsState, path: string): string[] {
  return state.tabs.filter((tab) => isWithin(tab, path));
}

/** Rebuild tabs from persisted metadata; anything malformed is dropped. */
export function restoreTabs(tabs: unknown, active: unknown, limit = 30): TabsState {
  const list = Array.isArray(tabs)
    ? [...new Set(tabs.filter((tab): tab is string => typeof tab === "string" && tab.length > 0 && tab.length < 1024))].slice(0, limit)
    : [];
  return { tabs: list, active: typeof active === "string" && list.includes(active) ? active : (list[0] ?? null), preview: null };
}
