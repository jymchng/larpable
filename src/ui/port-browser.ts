/**
 * What the preview shows when the user opens a workspace port (PRD 07 §6.2): the address bar's
 * `localhost:3000`, the Ports panel's "Open in Browser", a terminal link, the new-port notice.
 *
 * All four go through `open(port, path)`, which follows the PRD's steps in order: recognise the
 * port (the caller did), check it against the workspace's discovered ports (re-polling once, so
 * a server started a second ago counts), then either point the frame at the gateway route or
 * say — in the pane, not a blank frame and never the device's own localhost — that nothing
 * listens there.
 *
 * The state is a value (`GuestView`) so the pane's rendering is a pure mapping
 * (`guestPreviewState`) and the decisions are testable without a DOM.
 *
 * Since the browser has tabs (`browser-tabs.ts`), a guest view belongs to a *tab*: this hook owns
 * the tab session of the current workspace, runs each port check for the tab that asked, and
 * drops an answer whose tab has moved on (or whose workspace was left) while it was pending.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";

import type { PortResolution } from "@/ports/access";
import { unableToConnectMessage } from "@/ports/access";
import {
  activeTab,
  beginBrowserTabs,
  browserTabsReducer,
  browserTabsStorageKey,
  currentSession,
  DEFAULT_MAX_TABS,
  findTab,
  nextTabId,
  parseStoredSession,
  placementForPort,
  serializeSession,
  tabPath,
  type BrowserSession,
  type BrowserTabsAction,
  type BrowserTabsState,
  type StoredSession,
} from "@/ui/browser-tabs";
import { normalisePath } from "@/ui/preview-browser";
import type { PreviewState } from "@/ui/preview-frame";
import type { PortGatewayState } from "@/ui/use-workspace-ports";

export type GuestView =
  /** Checking the port before the frame is pointed at it. */
  | { kind: "connecting"; port: number; path: string }
  /** The frame shows the port. `nonce` changes on every open, so re-opening reloads. */
  | { kind: "open"; port: number; path: string; nonce: number }
  /** The port cannot be shown, with the sentence to show instead. */
  | { kind: "unreachable"; port: number; path: string; title: string; detail: string };

/** The route id the frame's URL carries: `/__preview__/port-3000/`. */
export function guestBuildId(port: number): string {
  return `port-${String(port)}`;
}

/**
 * Split a typed path into what the frame loads and what stays in the browser.
 *
 * The fragment never reaches the gateway (PRD §4.1), but it stays on the frame's URL: the
 * browser keeps it client-side, which is what a page's anchor or hash router needs.
 */
export function splitGuestPath(path: string): { path: string; search: string; hash: string } {
  const hashAt = path.indexOf("#");
  const beforeHash = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : path.slice(hashAt);
  const queryAt = beforeHash.indexOf("?");
  const pathname = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const search = queryAt === -1 ? "" : beforeHash.slice(queryAt);
  return { path: normalisePath(pathname), search, hash };
}

/** The pane state for a guest view. */
export function guestPreviewState(view: GuestView): PreviewState {
  const address = `localhost:${String(view.port)}`;
  switch (view.kind) {
    case "connecting":
      return { kind: "connecting", address: `${address}${view.path === "/" ? "/" : view.path}` };
    case "open":
      return { kind: "ready", buildId: guestBuildId(view.port), title: address, forwarded: { port: view.port } };
    case "unreachable":
      return {
        kind: "error",
        status: null,
        title: view.title,
        message: view.detail,
        address: `${address}${view.path === "/" ? "/" : view.path}`,
      };
  }
}

/** The view after a port check. Pure, so the rule is tested without a machine. */
export function viewAfterResolution(
  port: number,
  path: string,
  resolution: PortResolution,
  gateway: PortGatewayState,
  nonce: number,
): GuestView {
  if (gateway.kind === "failed") {
    return {
      kind: "unreachable",
      port,
      path,
      title: `Unable to connect to localhost:${String(port)}`,
      detail: gateway.message,
    };
  }
  if (gateway.kind === "idle") {
    return {
      kind: "unreachable",
      port,
      path,
      title: `Unable to connect to localhost:${String(port)}`,
      detail: "The workspace's port gateway is not running: start the Linux machine, then try again.",
    };
  }
  if (resolution.kind === "closed") {
    const message = unableToConnectMessage(port);
    return { kind: "unreachable", port, path, title: message.title, detail: message.detail };
  }
  return { kind: "open", port, path, nonce };
}


export interface PortBrowserControl {
  /** The active tab's port view, or null when the active tab is not on a port. */
  view: GuestView | null;
  /** The current workspace's tabs. */
  session: BrowserSession;
  /** The whole tab state: the limit, and the other workspaces' sessions. */
  tabs: BrowserTabsState;
  /**
   * Open a port where "Open in Browser" should land: the active tab when it is blank or already
   * on that port, an existing tab for that port, or a new tab (see `placementForPort`).
   */
  open: (port: number, path?: string) => Promise<GuestView>;
  /** Open a port in one tab: the address bar's `localhost:3000`, typed into the active tab. */
  openInTab: (tabId: string, port: number, path?: string) => Promise<GuestView>;
  /** Leave the port view in the active tab: it shows the build again. */
  close: () => void;
  /** Stop a tab: cancels a pending port check, or ends the frame's loading state. */
  stop: (tabId: string) => void;
  /** Every other tab operation: new, close, activate, navigate, zoom… */
  dispatch: (action: BrowserTabsAction) => void;
}

export interface UsePortBrowserOptions {
  resolve: (port: number) => Promise<PortResolution>;
  gateway: PortGatewayState;
  /** No machine: every open is refused with this sentence. */
  unavailableReason?: string | null;
  /** The workspace the tabs belong to. Switching it switches session (PRD 07 §6.3, §8). */
  workspaceId?: string;
  /** The most tabs a session keeps. Default 8. */
  maxTabs?: number;
  /** Whether a build is on screen: an empty build tab is reused for a port like a blank one. */
  buildReady?: boolean;
  /** Keep each workspace's tab addresses in `localStorage`. Default false (the app opts in). */
  persist?: boolean;
}

function tabStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function restoreSession(workspaceId: string, persist: boolean): StoredSession | null {
  if (!persist) return null;
  const store = tabStorage();
  if (store === null) return null;
  try {
    return parseStoredSession(store.getItem(browserTabsStorageKey(workspaceId)));
  } catch {
    return null;
  }
}

export function usePortBrowser(options: UsePortBrowserOptions): PortBrowserControl {
  const workspaceId = options.workspaceId ?? "default";
  const persist = options.persist ?? false;
  const [state, rawDispatch] = useReducer(
    browserTabsReducer,
    null,
    (): BrowserTabsState =>
      beginBrowserTabs(workspaceId, {
        maxTabs: options.maxTabs ?? DEFAULT_MAX_TABS,
        restore: restoreSession(workspaceId, persist),
        now: Date.now(),
      }),
  );
  /** One counter per tab: only the newest check of a tab may answer it. */
  const sequences = useRef(new Map<string, number>());
  const latest = useRef(options);
  latest.current = options;
  const stateRef = useRef(state);
  stateRef.current = state;
  // Every dispatch is applied to the ref too, so two opens in one tick see each other's tabs.
  const dispatch = useCallback((action: BrowserTabsAction) => {
    stateRef.current = browserTabsReducer(stateRef.current, action);
    rawDispatch(action);
  }, []);

  // A different workspace is a different session; its stored addresses come back with it.
  useEffect(() => {
    if (stateRef.current.workspaceId === workspaceId) return;
    const restore =
      stateRef.current.sessions[workspaceId] === undefined ? restoreSession(workspaceId, persist) : null;
    dispatch({ type: "workspace", workspaceId, restore, now: Date.now() });
  }, [workspaceId, persist, dispatch]);

  const session = currentSession(state);

  // The addresses (never the gateway answers) survive a reload of the app.
  const serialized = useMemo(() => serializeSession(session), [session]);
  useEffect(() => {
    if (!persist) return;
    const store = tabStorage();
    if (store === null) return;
    try {
      store.setItem(browserTabsStorageKey(session.workspaceId), serialized);
    } catch {
      // A full quota must not break browsing: the tabs still work in memory.
    }
  }, [persist, serialized, session.workspaceId]);

  const openInTab = useCallback(async (tabId: string, port: number, rawPath = "/"): Promise<GuestView> => {
    const mine = (sequences.current.get(tabId) ?? 0) + 1;
    sequences.current.set(tabId, mine);
    const split = splitGuestPath(rawPath);
    const path = `${split.path}${split.search}${split.hash}`;
    const owner = stateRef.current.workspaceId;
    dispatch({ type: "showPort", tabId, port, path, view: { kind: "connecting", port, path } });
    const { resolve, gateway, unavailableReason } = latest.current;
    let next: GuestView;
    if (unavailableReason !== undefined && unavailableReason !== null) {
      next = {
        kind: "unreachable",
        port,
        path,
        title: `Unable to connect to localhost:${String(port)}`,
        detail: unavailableReason,
      };
    } else {
      const resolution = await resolve(port).catch(
        (): PortResolution => ({ kind: "closed", port, listed: null }),
      );
      next = viewAfterResolution(port, path, resolution, latest.current.gateway ?? gateway, mine);
    }
    // A newer open of this tab, a Stop or a workspace switch won: nobody is waiting for this.
    if (sequences.current.get(tabId) === mine && stateRef.current.workspaceId === owner) {
      dispatch({ type: "guest", tabId, view: next });
    }
    return next;
  }, [dispatch]);

  const open = useCallback(
    (port: number, rawPath = "/"): Promise<GuestView> => {
      const current = stateRef.current;
      const placement = placementForPort(current, port, latest.current.buildReady ?? false);
      if (placement.kind === "new") {
        const action: BrowserTabsAction = { type: "open", target: { kind: "port", port, path: rawPath } };
        const tabId = nextTabId(current);
        dispatch(action);
        return openInTab(tabId, port, rawPath);
      }
      if (currentSession(current).activeTabId !== placement.tabId) {
        const action: BrowserTabsAction = { type: "activate", tabId: placement.tabId };
        dispatch(action);
      }
      return openInTab(placement.tabId, port, rawPath);
    },
    [dispatch, openInTab],
  );

  const stop = useCallback((tabId: string) => {
    const tab = findTab(currentSession(stateRef.current), tabId);
    if (tab === null) return;
    // Any pending check of this tab is abandoned: its answer would undo the Stop.
    sequences.current.set(tabId, (sequences.current.get(tabId) ?? 0) + 1);
    if (tab.guest?.kind === "connecting") {
      const { port, path } = tab.guest;
      dispatch({
        type: "guest",
        tabId,
        view: {
          kind: "unreachable",
          port,
          path,
          title: `Stopped loading localhost:${String(port)}`,
          detail: "The connection was cancelled. Press Reload to try again.",
        },
      });
      return;
    }
    dispatch({ type: "stop", tabId });
  }, [dispatch]);

  const close = useCallback(() => {
    const tab = activeTab(currentSession(stateRef.current));
    sequences.current.set(tab.id, (sequences.current.get(tab.id) ?? 0) + 1);
    if (tab.kind === "port") dispatch({ type: "showBuild", tabId: tab.id });
  }, [dispatch]);

  // A port tab that has never been checked here (restored from storage, or its workspace was left
  // and re-entered) is checked when it is shown: a frame is never pointed at a port blindly.
  const active = activeTab(session);
  const uncheckedPort = active.kind === "port" && active.guest === null ? (active.port ?? null) : null;
  const activeId = active.id;
  const pathRef = useRef(tabPath(active));
  pathRef.current = tabPath(active);
  useEffect(() => {
    if (uncheckedPort === null) return;
    void openInTab(activeId, uncheckedPort, pathRef.current);
  }, [uncheckedPort, activeId, openInTab]);

  const view = active.kind === "port" ? active.guest : null;

  return { view, session, tabs: state, open, openInTab, close, stop, dispatch };
}
