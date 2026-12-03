/**
 * The preview browser's tabs, as data (PRD 07 §6.1, §6.3, §8).
 *
 * The pane used to have exactly one tab, because it had exactly one thing to show. It now shows
 * two kinds of content — the published build (`/__preview__/<buildId>/…`) and the workspace's
 * own servers (`localhost:<port>`, through the port gateway) — and a developer wants both at
 * once: the app on 5173 beside its API on 3000, the build beside the dev server. So the pane is
 * a browser with tabs, and this module is that browser's model with no React in it:
 *
 * - **A tab is a document and its history.** Each tab carries its own `PreviewHistory` and its
 *   own `PreviewNavigation` (what its frame was last told to load), so Back in one tab never
 *   moves another. The history functions are `preview-browser.ts`'s, unchanged: one honest
 *   history implementation, applied per tab.
 * - **A session belongs to one workspace.** `BrowserTabsState` keeps a session per workspace id
 *   and only ever acts on the current one; switching workspace switches session, and a tab of
 *   workspace A can never be resolved against workspace B's gateway (§6.3's "must not accidentally
 *   resolve to another workspace"). A port tab left behind is *unloaded* (its gateway answer is
 *   dropped), so coming back re-checks the port in the workspace it belongs to.
 * - **The limit is real.** `maxTabs` (default 8) bounds how many frames — each a live document
 *   with its own sockets — the pane keeps mounted. `open` at the limit is a no-op, and the UI
 *   disables New tab with a sentence saying why.
 *
 * Every operation is a pure function of the state, so the rules above are asserted by
 * `tests/browser-tabs.test.ts` rather than assumed.
 */

import type { GuestView } from "@/ui/port-browser";
import {
  beginHistory,
  canGoBack,
  canGoForward,
  currentPath,
  normalisePath,
  visit,
  type PreviewHistory,
  type PreviewNavigation,
} from "@/ui/preview-browser";

/** How many tabs a session keeps by default. Each is a mounted frame, so the bound matters. */
export const DEFAULT_MAX_TABS = 8;

/** Page zoom steps, as browsers offer them. 1 is "100 %". */
export const ZOOM_LEVELS: readonly number[] = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export type BrowserTabKind = "build" | "port" | "blank";

export interface BrowserTab {
  readonly id: string;
  /** What the tab shows: the published build, a workspace port, or nothing yet. */
  readonly kind: BrowserTabKind;
  /** The guest port, for a `port` tab. */
  readonly port?: number;
  /** The page's own `<title>`, when the frame's document could be read. */
  readonly title?: string;
  /** True from the moment the frame is told to load until its `load` event (or Stop). */
  readonly loading: boolean;
  /** The paths the tab's frame visited, and where in them it is. */
  readonly history: PreviewHistory;
  /** What the tab's frame was last told to load. `nonce` changing is a (re)load. */
  readonly navigation: PreviewNavigation;
  /** Page zoom, one of `ZOOM_LEVELS`. */
  readonly zoom: number;
  /**
   * For a `port` tab, the gateway check's answer. Null until the port has been checked in the
   * current workspace — a tab restored from storage, or one whose workspace was left.
   */
  readonly guest: GuestView | null;
}

export interface BrowserSession {
  readonly id: string;
  readonly workspaceId: string;
  readonly tabs: readonly BrowserTab[];
  readonly activeTabId: string;
  readonly createdAt: number;
}

export interface BrowserTabsState {
  /** The workspace whose session is on screen. Every tab operation acts on this one. */
  readonly workspaceId: string;
  readonly sessions: Readonly<Record<string, BrowserSession>>;
  readonly maxTabs: number;
  /** Tab ids are unique across every workspace's session: a counter, not a random. */
  readonly seq: number;
}

/** What a stored session is: addresses and zoom, never a guest answer (that is re-checked). */
export interface StoredTab {
  kind: BrowserTabKind;
  port?: number;
  path: string;
  zoom: number;
}

export interface StoredSession {
  active: number;
  tabs: StoredTab[];
}

/** What a new tab opens on. Absent is a blank tab. */
export type TabTarget =
  | { kind: "blank" }
  | { kind: "build"; path?: string }
  | { kind: "port"; port: number; path?: string };

export type BrowserTabsAction =
  /** Show `workspaceId`'s session, creating it (from `restore`, when given) on first use. */
  | { type: "workspace"; workspaceId: string; restore?: StoredSession | null; now?: number }
  /** Open a new tab after the active one and activate it. A no-op at the limit. */
  | { type: "open"; target?: TabTarget }
  | { type: "close"; tabId: string }
  | { type: "activate"; tabId: string }
  /** Ctrl+Tab / Ctrl+Shift+Tab: the next or previous tab, wrapping. */
  | { type: "cycle"; delta: 1 | -1 }
  /** Point a tab at the build (a typed path in a blank tab, a new publish). */
  | { type: "showBuild"; tabId: string; path?: string }
  /** Point a tab at a port before its check answers: the tab says "connecting". */
  | { type: "showPort"; tabId: string; port: number; path: string; view: GuestView }
  /** The port check answered. Ignored when the tab has since moved elsewhere. */
  | { type: "guest"; tabId: string; view: GuestView }
  /**
   * The frame navigated itself (a link, a router push). Address bar only. Unless `settled` (read
   * on the document's load event), a visit while the tab is loading is ignored when it is not the
   * path being loaded: the frame may still hold the previous document, and recording its path
   * would push the old page back on top of the one just asked for.
   */
  | { type: "visit"; tabId: string; path: string; settled?: boolean }
  /** An explicit navigation: record *and* load. */
  | { type: "navigate"; tabId: string; path: string }
  | { type: "back"; tabId: string }
  | { type: "forward"; tabId: string }
  | { type: "reload"; tabId: string }
  /** The frame's document finished loading (or was stopped). */
  | { type: "loaded"; tabId: string; title?: string | null }
  | { type: "title"; tabId: string; title: string | null }
  | { type: "stop"; tabId: string }
  | { type: "zoom"; tabId: string; zoom: number }
  /** A different build is on screen: build tabs start again at its root. */
  | { type: "buildChanged"; open: boolean };

let fallbackClock = 0;

function freshNavigation(path: string, nonce = 0): PreviewNavigation {
  return { path: normalisePath(path), nonce };
}

/** A tab with nothing in it yet. */
function makeTab(id: string, target: TabTarget = { kind: "blank" }, zoom = 1): BrowserTab {
  const path = target.kind === "blank" ? "/" : (target.path ?? "/");
  return {
    id,
    kind: target.kind,
    ...(target.kind === "port" ? { port: target.port } : {}),
    loading: false,
    history: beginHistory(path),
    navigation: freshNavigation(path),
    zoom,
    guest: null,
  };
}

function tabFromStored(id: string, stored: StoredTab): BrowserTab {
  const target: TabTarget =
    stored.kind === "port" && stored.port !== undefined
      ? { kind: "port", port: stored.port, path: stored.path }
      : stored.kind === "build"
        ? { kind: "build", path: stored.path }
        : { kind: "blank" };
  return makeTab(id, target, clampZoom(stored.zoom));
}

/**
 * A fresh session for a workspace: one tab showing the build, which is what the pane has always
 * opened on (the build preview, or the "No preview yet" hint that points at the hammer).
 */
function newSession(
  state: Pick<BrowserTabsState, "seq" | "maxTabs">,
  workspaceId: string,
  restore: StoredSession | null | undefined,
  now: number,
): { session: BrowserSession; seq: number } {
  let seq = state.seq;
  const nextId = (): string => {
    seq += 1;
    return `tab-${String(seq)}`;
  };
  const stored = restore?.tabs.slice(0, state.maxTabs) ?? [];
  const tabs = stored.length > 0 ? stored.map((tab) => tabFromStored(nextId(), tab)) : [makeTab(nextId(), { kind: "build" })];
  const activeIndex = Math.min(Math.max(restore?.active ?? 0, 0), tabs.length - 1);
  seq += 1;
  return {
    session: {
      id: `session-${String(seq)}`,
      workspaceId,
      tabs,
      activeTabId: tabs[activeIndex]!.id,
      createdAt: now,
    },
    seq,
  };
}

export function beginBrowserTabs(
  workspaceId: string,
  options: { maxTabs?: number; restore?: StoredSession | null; now?: number } = {},
): BrowserTabsState {
  const maxTabs = Math.max(1, Math.floor(options.maxTabs ?? DEFAULT_MAX_TABS));
  const { session, seq } = newSession({ seq: 0, maxTabs }, workspaceId, options.restore, options.now ?? (fallbackClock += 1));
  return { workspaceId, sessions: { [workspaceId]: session }, maxTabs, seq };
}

/** The current workspace's session. Always present: the reducer creates it on `workspace`. */
export function currentSession(state: BrowserTabsState): BrowserSession {
  return state.sessions[state.workspaceId]!;
}

export function activeTab(session: BrowserSession): BrowserTab {
  return session.tabs.find((tab) => tab.id === session.activeTabId) ?? session.tabs[0]!;
}

export function findTab(session: BrowserSession, tabId: string): BrowserTab | null {
  return session.tabs.find((tab) => tab.id === tabId) ?? null;
}

export function canOpenTab(state: BrowserTabsState): boolean {
  return currentSession(state).tabs.length < state.maxTabs;
}

/** Why New tab is disabled, or null when it is not. */
export function newTabBlockedReason(state: BrowserTabsState): string | null {
  return canOpenTab(state)
    ? null
    : `${String(state.maxTabs)} tabs is the limit: close one to open another.`;
}

export function tabCanGoBack(tab: BrowserTab): boolean {
  return canGoBack(tab.history);
}

export function tabCanGoForward(tab: BrowserTab): boolean {
  return canGoForward(tab.history);
}

export function tabPath(tab: BrowserTab): string {
  return currentPath(tab.history);
}

/** A tab with nothing to keep: closing it, or replacing its content, loses nothing. */
export function isBlankTab(tab: BrowserTab): boolean {
  return tab.kind === "blank";
}

/**
 * The close button is offered on every tab except the one blank tab of a session: closing that
 * would replace it with an identical blank tab, which is a button that does nothing.
 */
export function canCloseTab(session: BrowserSession, tab: BrowserTab): boolean {
  return !(session.tabs.length === 1 && isBlankTab(tab));
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  let best = 1;
  for (const level of ZOOM_LEVELS) {
    if (Math.abs(level - zoom) < Math.abs(best - zoom)) best = level;
  }
  return best;
}

/** The next zoom step in `direction`, or the same level at either end. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const index = ZOOM_LEVELS.indexOf(clampZoom(zoom));
  const next = Math.min(Math.max(index + direction, 0), ZOOM_LEVELS.length - 1);
  return ZOOM_LEVELS[next]!;
}

/**
 * Where an "Open in Browser" for `port` should land (PRD 07 §4.5, task rule):
 *
 * 1. the active tab, when it is blank (or an empty build tab), or already on that port;
 * 2. otherwise an existing tab already on that port, which is activated;
 * 3. otherwise a new tab;
 * 4. and at the tab limit, the active tab, because refusing to open would be worse.
 *
 * `buildReady` says whether a build tab currently shows a build: one that only shows the "No
 * preview yet" hint has nothing to lose, so it counts as blank.
 */
export function placementForPort(
  state: BrowserTabsState,
  port: number,
  buildReady: boolean,
): { kind: "tab"; tabId: string } | { kind: "new" } {
  const session = currentSession(state);
  const active = activeTab(session);
  const reusable = (tab: BrowserTab): boolean =>
    tab.kind === "blank" || (tab.kind === "build" && !buildReady);
  if (reusable(active) || (active.kind === "port" && active.port === port)) {
    return { kind: "tab", tabId: active.id };
  }
  const existing = session.tabs.find((tab) => tab.kind === "port" && tab.port === port);
  if (existing !== undefined) return { kind: "tab", tabId: existing.id };
  if (canOpenTab(state)) return { kind: "new" };
  return { kind: "tab", tabId: active.id };
}

/** The id the next `open` will give its tab. Lets a caller open and then address the tab. */
export function nextTabId(state: BrowserTabsState): string {
  return `tab-${String(state.seq + 1)}`;
}

function updateSession(
  state: BrowserTabsState,
  update: (session: BrowserSession) => BrowserSession,
): BrowserTabsState {
  const session = currentSession(state);
  const next = update(session);
  return next === session ? state : { ...state, sessions: { ...state.sessions, [state.workspaceId]: next } };
}

function updateTab(
  state: BrowserTabsState,
  tabId: string,
  update: (tab: BrowserTab) => BrowserTab,
): BrowserTabsState {
  return updateSession(state, (session) => {
    const index = session.tabs.findIndex((tab) => tab.id === tabId);
    if (index === -1) return session;
    const tab = session.tabs[index]!;
    const next = update(tab);
    if (next === tab) return session;
    const tabs = [...session.tabs];
    tabs[index] = next;
    return { ...session, tabs };
  });
}

/** An explicit load of `path` in a tab: recorded in its history and handed to its frame. */
function loadPath(tab: BrowserTab, path: string): BrowserTab {
  const target = normalisePath(path);
  return {
    ...tab,
    history: visit(tab.history, target),
    navigation: { path: target, nonce: tab.navigation.nonce + 1 },
    loading: true,
  };
}

/** New content in a tab: a fresh history at `path`, and a new document. */
function replaceContent(tab: BrowserTab, target: TabTarget): BrowserTab {
  const path = target.kind === "blank" ? "/" : (target.path ?? "/");
  const { port: _port, title: _title, ...rest } = tab;
  return {
    ...rest,
    kind: target.kind,
    ...(target.kind === "port" ? { port: target.port } : {}),
    history: beginHistory(path),
    navigation: { path: normalisePath(path), nonce: tab.navigation.nonce + 1 },
    loading: target.kind !== "blank",
    guest: null,
  };
}

/**
 * Unload a workspace's port tabs when the user leaves it: the gateway answer was about that
 * workspace's machine *at the time*, and the frames go away with the session anyway. Coming back
 * re-checks each port before a frame is pointed at it.
 */
function unloadPorts(session: BrowserSession): BrowserSession {
  if (!session.tabs.some((tab) => tab.guest !== null || tab.loading)) return session;
  return {
    ...session,
    tabs: session.tabs.map((tab) =>
      tab.guest === null && !tab.loading ? tab : { ...tab, guest: null, loading: false },
    ),
  };
}

export function browserTabsReducer(state: BrowserTabsState, action: BrowserTabsAction): BrowserTabsState {
  switch (action.type) {
    case "workspace": {
      if (action.workspaceId === state.workspaceId) return state;
      const left = state.sessions[state.workspaceId];
      const sessions = { ...state.sessions };
      if (left !== undefined) sessions[state.workspaceId] = unloadPorts(left);
      let seq = state.seq;
      if (sessions[action.workspaceId] === undefined) {
        const created = newSession(state, action.workspaceId, action.restore, action.now ?? (fallbackClock += 1));
        sessions[action.workspaceId] = created.session;
        seq = created.seq;
      }
      return { ...state, workspaceId: action.workspaceId, sessions, seq };
    }

    case "open": {
      if (!canOpenTab(state)) return state;
      const seq = state.seq + 1;
      const tab = makeTab(`tab-${String(seq)}`, action.target ?? { kind: "blank" });
      const opened: BrowserTab = tab.kind === "blank" ? tab : { ...tab, loading: true };
      const next = updateSession(state, (session) => {
        const at = session.tabs.findIndex((each) => each.id === session.activeTabId);
        const tabs = [...session.tabs];
        tabs.splice(at + 1, 0, opened);
        return { ...session, tabs, activeTabId: opened.id };
      });
      return { ...next, seq };
    }

    case "close": {
      const session = currentSession(state);
      const index = session.tabs.findIndex((tab) => tab.id === action.tabId);
      if (index === -1) return state;
      if (session.tabs.length === 1) {
        // The last tab: what is left is one blank tab, as in every browser that keeps its window.
        if (isBlankTab(session.tabs[0]!)) return state;
        const seq = state.seq + 1;
        const blank = makeTab(`tab-${String(seq)}`);
        return { ...updateSession(state, (each) => ({ ...each, tabs: [blank], activeTabId: blank.id })), seq };
      }
      return updateSession(state, (each) => {
        const tabs = each.tabs.filter((tab) => tab.id !== action.tabId);
        // Closing the active tab activates its right-hand neighbour, or the left one at the end.
        const activeTabId =
          each.activeTabId === action.tabId ? tabs[Math.min(index, tabs.length - 1)]!.id : each.activeTabId;
        return { ...each, tabs, activeTabId };
      });
    }

    case "activate":
      return updateSession(state, (session) =>
        session.activeTabId === action.tabId || findTab(session, action.tabId) === null
          ? session
          : { ...session, activeTabId: action.tabId },
      );

    case "cycle":
      return updateSession(state, (session) => {
        if (session.tabs.length < 2) return session;
        const index = session.tabs.findIndex((tab) => tab.id === session.activeTabId);
        const next = (index + action.delta + session.tabs.length) % session.tabs.length;
        return { ...session, activeTabId: session.tabs[next]!.id };
      });

    case "showBuild":
      return updateTab(state, action.tabId, (tab) => replaceContent(tab, { kind: "build", path: action.path ?? "/" }));

    case "showPort":
      return updateTab(state, action.tabId, (tab) => {
        const sameContent = tab.kind === "port" && tab.port === action.port;
        const base = sameContent ? tab : replaceContent(tab, { kind: "port", port: action.port, path: action.path });
        // Re-checking the port a tab already shows keeps its document on screen (and mounted)
        // until the answer arrives, rather than unmounting the page for a "Connecting…" sentence.
        const keep = sameContent && tab.guest?.kind === "open" && action.view.kind === "connecting";
        return { ...base, guest: keep ? tab.guest : action.view, loading: true };
      });

    case "guest":
      return updateTab(state, action.tabId, (tab) => {
        // The tab was pointed elsewhere (or closed and its id is gone) while the check ran.
        if (tab.kind !== "port" || tab.port !== action.view.port) return tab;
        if (action.view.kind === "open") {
          return { ...loadPath(tab, action.view.path), guest: action.view };
        }
        return { ...tab, guest: action.view, loading: action.view.kind === "connecting" };
      });

    case "visit":
      return updateTab(state, action.tabId, (tab) => {
        if (action.settled !== true && tab.loading && normalisePath(action.path) !== normalisePath(tab.navigation.path)) {
          return tab;
        }
        const history = visit(tab.history, action.path);
        return history === tab.history ? tab : { ...tab, history };
      });

    case "navigate":
      return updateTab(state, action.tabId, (tab) => loadPath(tab, action.path));

    case "back":
      return updateTab(state, action.tabId, (tab) => {
        if (!canGoBack(tab.history)) return tab;
        const history: PreviewHistory = { entries: tab.history.entries, index: tab.history.index - 1 };
        return { ...tab, history, navigation: { path: currentPath(history), nonce: tab.navigation.nonce + 1 }, loading: true };
      });

    case "forward":
      return updateTab(state, action.tabId, (tab) => {
        if (!canGoForward(tab.history)) return tab;
        const history: PreviewHistory = { entries: tab.history.entries, index: tab.history.index + 1 };
        return { ...tab, history, navigation: { path: currentPath(history), nonce: tab.navigation.nonce + 1 }, loading: true };
      });

    case "reload":
      return updateTab(state, action.tabId, (tab) => ({
        ...tab,
        navigation: { path: currentPath(tab.history), nonce: tab.navigation.nonce + 1 },
        loading: tab.kind !== "blank",
      }));

    case "loaded":
      return updateTab(state, action.tabId, (tab) => {
        const title = action.title === undefined ? tab.title : (action.title ?? undefined);
        if (!tab.loading && title === tab.title) return tab;
        const { title: _old, ...rest } = tab;
        return { ...rest, loading: false, ...(title === undefined || title.length === 0 ? {} : { title }) };
      });

    case "title":
      return updateTab(state, action.tabId, (tab) => {
        const title = action.title === null || action.title.length === 0 ? undefined : action.title;
        if (title === tab.title) return tab;
        const { title: _old, ...rest } = tab;
        return title === undefined ? rest : { ...rest, title };
      });

    case "stop":
      return updateTab(state, action.tabId, (tab) => (tab.loading ? { ...tab, loading: false } : tab));

    case "zoom":
      return updateTab(state, action.tabId, (tab) => {
        const zoom = clampZoom(action.zoom);
        return zoom === tab.zoom ? tab : { ...tab, zoom };
      });

    case "buildChanged": {
      // Every build tab is a view of "the build", so each starts again at the new build's root.
      const reset = updateSession(state, (session) => {
        if (!session.tabs.some((tab) => tab.kind === "build")) return session;
        return {
          ...session,
          tabs: session.tabs.map((tab) => (tab.kind === "build" ? replaceContent(tab, { kind: "build" }) : tab)),
        };
      });
      if (!action.open) return reset;
      // And the new build is shown: the user asked for it after whatever else is open.
      const session = currentSession(reset);
      const active = activeTab(session);
      if (active.kind === "build") return reset;
      const existing = session.tabs.find((tab) => tab.kind === "build");
      if (existing !== undefined) return browserTabsReducer(reset, { type: "activate", tabId: existing.id });
      if (active.kind === "blank" || !canOpenTab(reset)) {
        return browserTabsReducer(reset, { type: "showBuild", tabId: active.id });
      }
      return browserTabsReducer(reset, { type: "open", target: { kind: "build" } });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Persistence: the addresses of a workspace's tabs, never their gateway answers.
// ---------------------------------------------------------------------------------------------

/** One key per workspace, beside the preview settings' own `larpable.preview`. */
export const BROWSER_TABS_STORAGE_PREFIX = "larpable.preview.tabs.";

export function browserTabsStorageKey(workspaceId: string): string {
  return `${BROWSER_TABS_STORAGE_PREFIX}${workspaceId}`;
}

export function storedSessionOf(session: BrowserSession): StoredSession {
  return {
    active: Math.max(0, session.tabs.findIndex((tab) => tab.id === session.activeTabId)),
    tabs: session.tabs.map((tab) => ({
      kind: tab.kind,
      ...(tab.kind === "port" && tab.port !== undefined ? { port: tab.port } : {}),
      path: tab.kind === "blank" ? "/" : currentPath(tab.history),
      zoom: tab.zoom,
    })),
  };
}

export function serializeSession(session: BrowserSession): string {
  return JSON.stringify(storedSessionOf(session));
}

function isPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65_535;
}

/** A stored session, or null for anything that is not one (never throws on bad storage). */
export function parseStoredSession(raw: string | null): StoredSession | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as { active?: unknown; tabs?: unknown };
  if (!Array.isArray(record.tabs)) return null;
  const tabs: StoredTab[] = [];
  for (const entry of record.tabs as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const tab = entry as { kind?: unknown; port?: unknown; path?: unknown; zoom?: unknown };
    const path = typeof tab.path === "string" && tab.path.startsWith("/") ? tab.path : "/";
    const zoom = typeof tab.zoom === "number" ? clampZoom(tab.zoom) : 1;
    if (tab.kind === "port" && isPort(tab.port)) tabs.push({ kind: "port", port: tab.port, path, zoom });
    else if (tab.kind === "build") tabs.push({ kind: "build", path, zoom });
    else if (tab.kind === "blank") tabs.push({ kind: "blank", path: "/", zoom });
  }
  if (tabs.length === 0) return null;
  const active = typeof record.active === "number" && Number.isInteger(record.active) ? record.active : 0;
  return { active: Math.min(Math.max(active, 0), tabs.length - 1), tabs };
}
