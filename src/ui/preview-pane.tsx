/**
 * The preview pane, driven by the controller's phase.
 *
 * The split matters: `src/preview/controller.ts` decides *what happened*, `preview-frame.tsx`
 * knows how to draw a browser window and a failure, and this file is the one place that maps
 * one onto the other. Keeping the mapping here — not in the controller — means the controller
 * stays free of UI types and the acceptance run can assert phases instead of markup.
 *
 * This file also owns the pane's *browser* state, which is a reducer and not a pile of
 * `useState`s: what the frame has visited, what it was last told to load, and which device
 * preset sizes it. `src/ui/preview-browser.ts` holds that reducer, so back/forward/reload are
 * testable decisions rather than click handlers nobody can assert.
 *
 * Three behaviours in here are deliberately narrow:
 *
 * - **Back and forward are disabled at the start of every build**, because the pane's history is
 *   the list of paths the frame actually visited and a new build has exactly one. They are never
 *   wired to the browser's own arrows: this frame's session history belongs to the app's window,
 *   and hijacking it would break the Back button that gets the user out of the preview.
 * - **Reload reloads what is on screen.** It re-navigates the frame to the path it is showing
 *   (not to the build's root) and asks the caller to re-publish *that build id*, so a reload can
 *   never silently swap in a different build's bytes.
 * - **The address bar follows the frame, not the other way round.** A 500 ms read of
 *   `contentWindow.location` keeps the URL honest when the previewed site routes itself
 *   (`pushState`, a link, a hash), and it never writes back into the frame — see the note in
 *   `preview-frame.tsx` about the reload loop that would cause.
 *
 * The pane's row is not decoration. A preview does not appear by itself: the user asks for one,
 * and the moment they do, the start of a guest `node` can take a minute. The *how* — a service
 * worker holding the bytes, or the guest answering on demand — is stated only where it is the
 * unusual answer: the worker is the normal outcome, so it gets no badge (removed on request),
 * while a guest-served preview is slower per asset and says so. The status segments in the debug
 * popover carry the same fact for anyone who goes looking.
 *
 * There are two ways to fill this pane, and they are different questions:
 *
 * - **Publishing** (the browser bar's reload arrow) publishes a *finished* `dist/` — a static
 *   site, a Vite app. The bytes exist before the click, and the worker holds them afterwards.
 * - **The app server** starts the project's own `scripts.start` and forwards each request to
 *   the guest (`src/ui/use-app-preview.ts`). It exists because a Next.js project has no
 *   `dist/` at all — `next start` renders per request — and no amount of publishing will make
 *   one appear. The second button is therefore not a convenience: without it the Next.js path
 *   the product promises (`bun create next-app` → `bun run build` → `bun run start`) has no
 *   way to reach the iframe.
 *
 * The viewport control is the third honest thing here: it sizes the *frame* and says so. It is
 * not a device emulator (no touch events, no device pixel ratio), and the toolbar spells that
 * out rather than letting a 390-px frame imply a phone.
 */

import {
  CircleStop,
  ExternalLink,
  Hammer,
  Loader2,
  Maximize2,
  Play,
  RotateCw,
  Square,
  SquareTerminal,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";

import type { PortResolution } from "@/ports/access";
import type { PreviewPhase } from "@/preview/controller";
import { modeBuilds, previewPlan } from "@/preview/mode";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { describeBuildProgress, type BuildStatus } from "@/ui/build-state";
import {
  activeTab,
  canCloseTab,
  findTab,
  newTabBlockedReason,
  stepZoom,
  tabCanGoBack,
  tabCanGoForward,
  tabPath,
  ZOOM_LEVELS,
  type BrowserTab,
} from "@/ui/browser-tabs";
import { hasOpenModalLayer } from "@/ui/modal-layer";
import { guestAddressFor, parsePreviewAddress } from "@/ui/preview-address";
import { guestPreviewState, usePortBrowser, type PortBrowserControl } from "@/ui/port-browser";
import { PreviewPanel, previewUrlFor, type FrameLayer, type PreviewState } from "@/ui/preview-frame";
import {
  addressFor,
  pathFromFrameUrl,
  readFrameTitle,
  readFrameUrl,
} from "@/ui/preview-browser";
import {
  BrowserTabStrip,
  PreviewTabSwitcher,
  tabDomId,
  type TabStripItem,
} from "@/ui/preview-chrome";
import type { PortGatewayState } from "@/ui/use-workspace-ports";
import type { AppPreviewControl, AppPreviewState } from "@/ui/use-app-preview";
import type { BuildControl } from "@/ui/use-build";
import {
  viewportFor,
  viewportStyle,
  withCustomSize,
  withViewportName,
  type CustomSize,
  type ViewportChoice,
  type ViewportName,
  type ViewportPreset,
} from "@/ui/viewport";
import {
  loadViewportChoice,
  previewViewportStorage,
  saveViewportChoice,
} from "@/ui/viewport-preferences";
import { useMediaQuery } from "@/ui/use-media-query";
import { cn } from "@/lib/utils";

/** How often the address bar re-reads the frame's location. Cheap, and no faster than a eye. */
const OBSERVE_INTERVAL_MS = 500;

/**
 * A controller phase as the frame's state.
 *
 * `status` is null when the failure never reached HTTP — an empty `dist/`, a guest with no
 * `fetch()`, a service-worker message that was never confirmed. Inventing a status code for
 * those would make the pane print a number that no server ever sent.
 */
export function toPreviewState(phase: PreviewPhase): PreviewState {
  switch (phase.kind) {
    case "idle":
      return { kind: "idle" };
    case "starting":
      return { kind: "building", buildId: null };
    case "publishing":
      return { kind: "building", buildId: phase.buildId };
    case "ready":
      return {
        kind: "ready",
        buildId: phase.buildId,
        title: "Website preview",
        forwarded: phase.forwarded ?? null,
      };
    case "failed":
      return { kind: "error", status: null, message: phase.message };
  }
}

/**
 * A running app as a pane state, or null when the app is not the thing to show.
 *
 * A *starting* app is `building` with no build id: the frame must not appear until the guest
 * has answered, because a URL that cannot answer is worse than a sentence that says so.
 */
export function toAppPreviewState(app: AppPreviewControl | undefined): PreviewState | null {
  if (app === undefined) return null;
  const state = app.state;
  switch (state.kind) {
    case "idle":
      return null;
    case "starting":
      return { kind: "building", buildId: null };
    case "running":
      return { kind: "ready", buildId: state.buildId, title: "App preview" };
    case "failed":
      return { kind: "error", status: null, message: state.message };
  }
}

/**
 * Which of the two previews the frame shows.
 *
 * A running app wins, because the user asked for it last and it is the only thing the guest
 * is serving. A *static* build still wins over a *failed* app: the build is real and already
 * published, and hiding it would turn "the app did not start" into "your site disappeared".
 * The app's own sentence stays on the toolbar in that case, so nothing is lost.
 */
export function mergePreviewStates(phase: PreviewPhase, app?: AppPreviewControl): PreviewState {
  const appState = toAppPreviewState(app);
  if (appState !== null && appState.kind === "ready") return appState;
  const staticState = toPreviewState(phase);
  if (staticState.kind !== "idle") return staticState;
  return appState ?? staticState;
}

/** What the toolbar says about the running app, in the app's own words where it has them. */
export function describeAppPreview(state: AppPreviewState | undefined): string | null {
  if (state === undefined) return null;
  switch (state.kind) {
    case "idle":
      // Removed on request. An idle app server with nothing on screen is the normal state, and
      // the sentence pointed at a button that no longer exists.
      return null;
    case "starting":
      return state.message;
    case "running":
      return `\`${state.command}\` answered ${String(state.status)} on guest port ${String(state.port)}.`;
    case "failed":
      return state.message;
  }
}

/** What the toolbar says about the phase in one short phrase. */
export function describePreviewPhase(phase: PreviewPhase): string {
  switch (phase.kind) {
    case "idle":
      // Silent. "No preview published yet." was removed on request: the frame's own empty state
      // says what to do, and this row is chrome, not guidance.
      return "";
    case "starting":
      return phase.detail;
    case "publishing":
      return phase.detail;
    case "ready":
      // Nothing. A published preview is the frame on screen; the line that used to say "Serving 3
      // files from the preview worker." was a count nobody acts on, in the row that also carries
      // the build id and the served-by badge (which is where "worker" or "guest" belongs, in one
      // word instead of a sentence). Removed on request.
      return "";
    case "failed":
      // The failure's own words are shown where the frame would be (`preview-frame.tsx`), so this
      // line adds nothing — removed on request with "The preview could not be published.".
      return "";
  }
}

export interface PreviewPaneProps {
  phase: PreviewPhase;
  /**
   * Called when the user asks for the build in the guest to be published.
   *
   * The build id is passed on reload (`PreviewPanel`'s own reload control), so a reload
   * re-publishes the build that is on screen; a rebuild asks with no id, because "rebuild the
   * preview" means "whatever is in `dist/` now" and the controller can fingerprint that.
   */
  onRefresh: (buildId?: string) => void;
  /** False when there is no running machine to ask. */
  available: boolean;
  /**
   * "Run the app": the other way to get a preview, for a project that has a *server*
   * (Next.js) and therefore no `dist/` to publish. Absent when a caller has no such control —
   * the pane then behaves exactly as it did before, which is what keeps the static path
   * untouched.
   */
  app?: AppPreviewControl;
  /**
   * The build, when the caller has one: install + build inside the guest, with a status
   * sentence and a Cancel button. Absent for a caller with no build manager, and the pane
   * then behaves exactly as it did before — the publish button alone.
   */
  build?: BuildControl;
  /**
   * The viewport the pane opens at, when the caller has an opinion — a test rendering the phone
   * frame, an embed that starts on a preset.
   *
   * Absent (the app's own case) means "whatever the user chose last", read from this browser's
   * stored choice (`viewport-preferences.ts`). It deliberately has no default: a `"desktop"`
   * default would overwrite the stored name on every mount, which would make persistence a
   * decoration. A name is all it carries — an explicit custom size has no meaning without the
   * numbers, and the stored ones are the only numbers the pane has.
   */
  initialViewport?: ViewportName;
  /**
   * The Prod switch, as the pane needs it: which of the two previews this is.
   *
   * On (the default here, matching the Settings default) means the build-and-publish path the pane
   * has always had, and the empty state points at the hammer. Off means the reload arrow runs the
   * project's own `dev`/`start` script in the guest (attaching instead to whatever already answers
   * there), so the empty state points at the arrow rather than at the hammer.
   */
  prod?: boolean;
  /** The port in Settings, used for the address bar's own examples. */
  port?: number;
  /**
   * Point the pane at a guest server on `port` — the address bar's `localhost:1234` — for a caller
   * with no port gateway (`browser` absent).
   *
   * Absent leaves the address bar's guest addresses unopenable, which is honest for a caller
   * with no controller: the parser still refuses with a sentence, and nothing pretends.
   */
  onAttach?: (port: number, path: string) => void;
  /**
   * Where a refused address is announced: an error toast, by the app's own rule that a
   * notification follows the user rather than the layout.
   */
  onRefuseAddress?: (message: string) => void;
  /**
   * The browser's tabs and the workspace's ports (PRD 07 §6.1–6.3), owned by the caller
   * (`usePortBrowser`) because the Ports panel, the terminal, the agent and the new-port notice open
   * ports too. Absent, the pane keeps a session of its own that has no port gateway: a typed
   * `localhost:<port>` then goes to `onAttach`.
   */
  browser?: PortBrowserControl;
  /** Write the address to the clipboard. Default `navigator.clipboard`. */
  onCopy?: (text: string) => void;
  /** The Ports menu, rendered in the device row. */
  portsMenu?: ReactNode;
  /** A one-line notice above the frame ("Port 3000 is ready — Open"). */
  notice?: ReactNode;
  /**
   * The frame showing the active tab, handed out so the agent's `browser_snapshot` can read it
   * (PRD 07 §9.1).
   *
   * A ref callback rather than a prop carrying a frame: the pane owns *which* frame is on screen —
   * tabs, reloads and viewport changes all replace it — so the caller is told, rather than asked.
   * Called with `null` when the active tab has no frame, which is how a snapshot learns there is
   * nothing to look at.
   */
  onFrameReady?: (frame: HTMLIFrameElement | null) => void;
  /**
   * Who owns the tab (PRD 07 §9.3). Absent when the caller has no arbitration — the pane then
   * behaves exactly as before, with no ownership strip.
   *
   * §9.3 asks for ownership to be made *explicit*, so this is a visible control rather than a rule
   * enforced out of sight: the user hands the tab over, and sees when the agent has it.
   */
  ownership?: PreviewOwnership;
  className?: string;
}

export interface PreviewOwnership {
  owner: "user" | "agent";
  /** Why the agent has it, shown while it does. */
  grantedFor: string | null;
  /** Hand the tab to the agent. Called by the user's own click, never by a tool. */
  onGrant: () => void;
  /** Take it back. */
  onRelease: () => void;
  /**
   * The user did something to the page. §9.3's unconditional promise: the agent's claim ends
   * immediately, even mid-action. Wired to the same call as `onRelease` but kept separate, because
   * one is a deliberate hand-back and the other is an interruption that must not be refused while
   * an agent action is in flight.
   */
  onUserInput: () => void;
}

/** A pane without a port gateway answers every port check the same way: nothing to open. */
const NO_PORTS = (port: number): Promise<PortResolution> => Promise.resolve({ kind: "closed", port, listed: null });
const NO_GATEWAY: PortGatewayState = { kind: "idle" };

/** What one tab shows, as a pane state. Pure: the tab, and the build preview's own state. */
export function tabContent(tab: BrowserTab, build: PreviewState): PreviewState {
  switch (tab.kind) {
    case "blank":
      return { kind: "blank" };
    case "build":
      return build;
    case "port":
      if (tab.guest !== null) return guestPreviewState(tab.guest);
      return { kind: "connecting", address: guestAddressFor(tab.port ?? 0, tabPath(tab)) };
  }
}

/** The tab's name in the strip: the page's `<title>`, else what it shows. */
export function tabLabel(tab: BrowserTab, content: PreviewState): string {
  if (tab.title !== undefined && tab.title.length > 0) return tab.title;
  if (tab.kind === "blank") return "New tab";
  if (tab.kind === "port") return `localhost:${String(tab.port ?? 0)}`;
  return content.kind === "ready" ? (content.title ?? "Website preview") : "Preview";
}

/** Whether the tab is loading: its port is being checked, or its frame has not fired `load`. */
export function tabLoading(tab: BrowserTab, content: PreviewState): boolean {
  return content.kind === "connecting" || (content.kind === "ready" && tab.loading);
}

/** The URL Copy puts on the clipboard: what the address bar shows, as a URL that opens. */
export function copyableAddress(content: PreviewState, path: string, origin: string | null): string | null {
  if (content.kind === "connecting") return `http://${content.address}`;
  if (content.kind === "error") return content.address === undefined ? null : `http://${content.address}`;
  if (content.kind !== "ready") return null;
  const forwarded = content.forwarded ?? null;
  if (forwarded !== null) return `http://${guestAddressFor(forwarded.port, path)}`;
  return `${origin ?? ""}${addressFor(content.buildId, path)}`;
}

function defaultCopy(text: string): void {
  try {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  } catch {
    // No clipboard (an insecure context): the address is still selectable in the bar.
  }
}

function pageOrigin(): string | null {
  try {
    return typeof window === "undefined" ? null : window.location.origin;
  } catch {
    return null;
  }
}

export function PreviewPane({
  phase,
  onRefresh,
  available,
  app,
  build,
  initialViewport,

  // The same default as `defaultPreviewSettings()`: a pane rendered without the switch is a prod
  // preview, so it cannot quietly disagree with the app about which preview it is.
  prod = true,
  port = 5173,
  onAttach,
  onRefuseAddress,
  browser,
  onCopy,
  portsMenu,
  notice,
  onFrameReady,
  ownership,
  className,
}: PreviewPaneProps) {
  // The chosen frame size and the custom numbers beside it, kept together and remembered in
  // this browser: a typed `1180 × 740` is worth more than a preset the user can re-click, so it
  // must survive a reload (`viewport-preferences.ts` owns the record and its rules). The
  // `initialViewport` prop still wins on first mount, which is what lets a test or an embed open
  // the pane on the phone frame.
  const [viewportChoice, setViewportChoice] = useState<ViewportChoice>(() => {
    const stored = loadViewportChoice(previewViewportStorage());
    // The prop is an *explicit* opening frame (a test, an embed) and wins; without one the stored
    // choice is what the user last asked for. That distinction is why the prop has no default:
    // a `"desktop"` default would overwrite the stored name on every reload and the store would
    // be a write-only decoration.
    return initialViewport === undefined ? stored : withViewportName(stored, initialViewport);
  });
  useEffect(() => {
    saveViewportChoice(previewViewportStorage(), viewportChoice);
  }, [viewportChoice]);
  const viewportName = viewportChoice.name;
  const setViewportName = (name: ViewportName): void => {
    setViewportChoice((previous) => withViewportName(previous, name));
  };
  const applyCustomSize = (size: CustomSize): void => {
    setViewportChoice((previous) => withCustomSize(previous, size));
  };
  // A session of the pane's own, for a caller without one. Always created (hooks cannot be
  // conditional) and cheap: one reducer with one tab.
  const own = usePortBrowser({
    resolve: NO_PORTS,
    gateway: NO_GATEWAY,
    unavailableReason: "This preview has no port gateway.",
    workspaceId: "local",
  });
  const control = browser ?? own;
  const { session, dispatch } = control;
  const active = activeTab(session);
  const containerRef = useRef<HTMLDivElement | null>(null);
  /** The ownership strip, so a press on it is not mistaken for the user grabbing the page. */
  const ownershipStripRef = useRef<HTMLDivElement | null>(null);
  /** Every mounted frame, by tab: observation and Stop are per tab. */
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const frameRefs = useRef(new Map<string, (element: HTMLIFrameElement | null) => void>());
  const refFor = (tabId: string) => {
    let callback = frameRefs.current.get(tabId);
    if (callback === undefined) {
      callback = (element) => {
        if (element === null) frames.current.delete(tabId);
        else frames.current.set(tabId, element);
        // Only the *active* tab's frame is handed out: the agent reads the page the user is
        // looking at, never a background tab that happens to be mounted.
        if (tabId === active.id) onFrameReady?.(element);
      };
      frameRefs.current.set(tabId, callback);
    }
    return callback;
  };

  const merged = mergePreviewStates(phase, app);
  const mergedBuildId = merged.kind === "ready" ? merged.buildId : null;
  const state = tabContent(active, merged);
  // The plan is what the mode *means*, which the pane says out loud in the empty state: a user
  // who switched Prod off should be told that the preview now expects their own server, not
  // handed a hammer that builds output nobody asked for.
  const plan = previewPlan({ prod, port });
  // `false` in dev: nothing is built and nothing is served from `dist/`, so the empty pane must
  // not point at the hammer. This is the difference the switch exists to make, in one boolean.
  const builds = modeBuilds(plan);
  // Below `lg` the frame is always the pane's own width: the pane is already phone-sized, so a
  // tablet or desktop preset would only shrink the same page to fit (the toolbar hides the three
  // buttons there too). The chosen preset is kept, and applies again on a wider window. A media
  // query that is false without `matchMedia` (jsdom), so tests keep rendering the preset.
  const phone = useMediaQuery("(max-width: 1023.98px)");
  const preset = viewportFor(phone ? "desktop" : viewportName, viewportChoice.custom);
  const ready = state.kind === "ready";
  const buildId = state.kind === "ready" ? state.buildId : null;
  const url = buildId === null ? null : previewUrlFor(buildId);
  const path = tabPath(active);

  const latest = useRef({ session, merged });
  latest.current = { session, merged };

  // A different build is a different document: build tabs start again at its root, and a new
  // build is brought forward — the user asked for it after whatever else is open.
  const lastBuild = useRef(mergedBuildId);
  useEffect(() => {
    if (mergedBuildId === lastBuild.current) return;
    lastBuild.current = mergedBuildId;
    dispatch({ type: "buildChanged", open: mergedBuildId !== null });
  }, [mergedBuildId, dispatch]);

  // A typed address that names a *path* on a guest server (`localhost:1234/app`) needs one more
  // step than a typed path when the pane attaches instead of using the gateway: attaching
  // produces a new document at the session's root, so the path is replayed once the new build id
  // is on screen. A ref rather than state, because it must survive the reset without a render.
  const pendingPath = useRef<string | null>(null);
  useEffect(() => {
    if (mergedBuildId === null) return;
    const wanted = pendingPath.current;
    if (wanted === null) return;
    pendingPath.current = null;
    const tab = activeTab(latest.current.session);
    if (tab.kind === "build") dispatch({ type: "navigate", tabId: tab.id, path: wanted });
  }, [mergedBuildId, dispatch]);

  /** Read one tab's frame: its path for the address bar and its `<title>` for the strip. */
  const observeTab = useCallback(
    (tabId: string, loaded = false) => {
      const tab = findTab(latest.current.session, tabId);
      if (tab === null) return;
      const content = tabContent(tab, latest.current.merged);
      if (content.kind !== "ready") return;
      const frame = frames.current.get(tabId) ?? null;
      const href = readFrameUrl(frame);
      // A frame whose URL is the app's own page is not showing a preview document yet (an initial
      // document inherits it in some engines); it says nothing about where the page is.
      const own = typeof window !== "undefined" && href === window.location.href;
      const observed = own ? null : pathFromFrameUrl(href, content.buildId);
      // `settled` only after the document's load event: before it, the reducer ignores a path that
      // is not the one the tab was asked to load (see `visit` in `browser-tabs.ts`).
      if (observed !== null) dispatch({ type: "visit", tabId, path: observed, settled: loaded });
      const title = readFrameTitle(frame);
      if (title !== null && title !== tab.title) dispatch({ type: "title", tabId, title });
    },
    [dispatch],
  );

  const onFrameLoad = useCallback(
    (tabId: string) => {
      dispatch({ type: "loaded", tabId, title: readFrameTitle(frames.current.get(tabId) ?? null) });
      observeTab(tabId, true);
    },
    [dispatch, observeTab],
  );

  // A previewed site can navigate itself — a link, `pushState`, a hash — and none of those fire
  // an event the parent can hear. Reading every tab's frame on a slow timer keeps each address
  // and title honest; `onLoad` covers full document loads without the wait.
  const anyFrame = session.tabs.some((tab) => tabContent(tab, merged).kind === "ready");
  useEffect(() => {
    if (!anyFrame) return;
    const timer = setInterval(() => {
      for (const tab of latest.current.session.tabs) observeTab(tab.id);
    }, OBSERVE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [anyFrame, observeTab]);

  // A new blank tab puts the caret in the address bar, as every browser does.
  const focusAddress = useRef(false);
  useEffect(() => {
    if (!focusAddress.current) return;
    focusAddress.current = false;
    containerRef.current?.querySelector<HTMLInputElement>('[data-testid="preview-address"]')?.focus();
  }, [active.id]);

  const blocked = newTabBlockedReason(control.tabs);
  const newTab = () => {
    if (blocked !== null) return;
    focusAddress.current = true;
    dispatch({ type: "open" });
  };
  const closeTab = (tabId: string) => {
    const tab = findTab(session, tabId);
    if (tab === null || !canCloseTab(session, tab)) return;
    dispatch({ type: "close", tabId });
  };
  const setZoom = (zoom: number) => dispatch({ type: "zoom", tabId: active.id, zoom });

  /**
   * What the address bar's Enter key does, in one place.
   *
   * Three answers and no fourth: a path stays on the page on screen (or, in a blank tab, opens the
   * build at that path), a guest address opens the port in *this* tab through the gateway (or
   * attaches, for a pane without one), and a refusal becomes a toast with the parser's own
   * sentence. Nothing here guesses a host, a scheme or a default port — `preview-address.ts` has
   * already decided, and it refuses rather than guessing.
   */
  const navigateTo = (text: string) => {
    const target = parsePreviewAddress(text, { currentPort: port });
    if (target.kind === "refused") {
      onRefuseAddress?.(target.message);
      return;
    }
    if (target.kind === "path") {
      if (active.kind === "blank") dispatch({ type: "showBuild", tabId: active.id, path: target.path });
      else dispatch({ type: "navigate", tabId: active.id, path: target.path });
      return;
    }
    // The port gateway: every port the workspace listens on, checked before the frame moves.
    if (browser !== undefined) {
      void browser.openInTab(active.id, target.port, target.path);
      return;
    }
    // The same guest server the pane is already showing: a navigation, not a new session. That
    // keeps the page's own state and avoids re-registering a worker for an address the pane is
    // already attached to.
    if (state.kind === "ready" && state.forwarded?.port === target.port) {
      dispatch({ type: "navigate", tabId: active.id, path: target.path });
      return;
    }
    if (onAttach === undefined) {
      onRefuseAddress?.(`This preview cannot be pointed at guest port ${String(target.port)} from here.`);
      return;
    }
    if (active.kind !== "build") dispatch({ type: "showBuild", tabId: active.id });
    pendingPath.current = target.path;
    onAttach(target.port, target.path);
  };

  const stop = () => {
    // Same-origin frames can be stopped for real; `window.stop()` aborts the document's loading
    // the way the browser's own Stop does, and leaves what has arrived on screen.
    try {
      frames.current.get(active.id)?.contentWindow?.stop();
    } catch {
      // A document that cannot be reached cannot be stopped; the state still stops waiting.
    }
    control.stop(active.id);
  };

  const copyText = copyableAddress(state, path, pageOrigin());

  // The browser's own chords, honoured only while focus is inside the pane so they never take
  // Ctrl+W or Ctrl+T from the app (or the real browser) anywhere else. Keys typed into the frame's
  // document never reach here, which is the same rule seen from the other side.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || hasOpenModalLayer()) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey && (key === "tab" || key === "pagedown" || key === "pageup")) {
      dispatch({ type: "cycle", delta: key === "pageup" || (key === "tab" && event.shiftKey) ? -1 : 1 });
    } else if (key === "t" && !event.shiftKey) {
      newTab();
    } else if (key === "w" && !event.shiftKey) {
      closeTab(active.id);
    } else if (key === "=" || key === "+") {
      setZoom(stepZoom(active.zoom, 1));
    } else if (key === "-" || key === "_") {
      setZoom(stepZoom(active.zoom, -1));
    } else if (key === "0") {
      setZoom(1);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const toggleFullscreen = () => {
    const element = containerRef.current;
    if (element === null || typeof document === "undefined") return;
    if (document.fullscreenElement === null) {
      void element.requestFullscreen?.().catch(() => undefined);
    } else {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  };

  const items: TabStripItem[] = session.tabs.map((tab) => {
    const content = tabContent(tab, merged);
    return {
      id: tab.id,
      label: tabLabel(tab, content),
      kind: tab.kind,
      buildId: content.kind === "ready" ? content.buildId : null,
      loading: tabLoading(tab, content),
      closable: canCloseTab(session, tab),
    };
  });
  const tabControls = {
    tabs: items,
    activeId: active.id,
    onActivate: (tabId: string) => dispatch({ type: "activate", tabId }),
    onClose: closeTab,
    onNew: newTab,
    newTabBlockedReason: blocked,
  };

  const layers: FrameLayer[] = session.tabs.flatMap((tab): FrameLayer[] => {
    const content = tabContent(tab, merged);
    if (content.kind !== "ready") return [];
    return [
      {
        id: tab.id,
        buildId: content.buildId,
        ...(content.title !== undefined ? { title: content.title } : {}),
        path: tab.navigation.path,
        reloadKey: tab.navigation.nonce,
        pageZoom: tab.zoom,
        active: tab.id === active.id,
        frameRef: refFor(tab.id),
        onLoad: () => onFrameLoad(tab.id),
      },
    ];
  });

  return (
    <div
      ref={containerRef}
      data-testid="preview-pane"
      // Who the controller says is holding the bytes: `worker` or `guest`, or empty before there
      // is a build. An attribute and not a badge, because the worker's case is the normal one
      // (the green badge that used to say so was removed on request) while the acceptance run
      // still needs the answer to "did the worker take the build?".
      data-served={phase.kind === "ready" ? phase.served : ""}
      data-workspace={session.workspaceId}
      onKeyDown={onKeyDown}
      // Any pointer press on the preview is the user interacting with *their* tab, which §9.3 says
      // must end the agent's ownership at once. Captured on the container rather than on the strip
      // so a click anywhere in the pane counts, including inside the frame's chrome.
      onPointerDownCapture={
        ownership === undefined
          ? undefined
          : (event) => {
              // The ownership strip is chrome, not the page: pressing its button is the user
              // *deciding* about ownership, and interrupting first would take the tab back before
              // the click handler ran — so "Take back" would re-grant instead of release. Every
              // other press in the pane is real interaction with the page, and interrupts.
              if (event.target instanceof Node && ownershipStripRef.current?.contains(event.target) === true) {
                return;
              }
              ownership.onUserInput();
            }
      }
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {ownership === undefined ? null : (
        <div ref={ownershipStripRef}>
          <OwnershipStrip ownership={ownership} />
        </div>
      )}
      <PreviewPanel
        state={state}
        tabStrip={<BrowserTabStrip {...tabControls} panelId={PANEL_ID} />}
        barExtras={<PreviewTabSwitcher {...tabControls} />}
        layers={layers}
        panelId={PANEL_ID}
        labelledBy={tabDomId(active.id)}
        loading={tabLoading(active, state)}
        onStop={stop}
        {...(copyText !== null ? { onCopyUrl: () => (onCopy ?? defaultCopy)(copyText) } : {})}
        onReload={(id) => {
          if (active.kind === "port") {
            // A port is reloaded like a browser reloads a page; a refused one is checked again.
            if (active.guest?.kind === "open") dispatch({ type: "reload", tabId: active.id });
            else if (active.port !== undefined) void control.openInTab(active.id, active.port, path);
            return;
          }
          if (active.kind === "blank") return;
          dispatch({ type: "reload", tabId: active.id });
          onRefresh(id ?? undefined);
        }}
        toolbar={
          <PreviewToolbar phase={phase} app={app} />
        }
        strip={
          <>
            {notice}
            {build !== undefined ? <BuildStrip build={build} /> : null}
          </>
        }
        deviceActions={
          <>
            {portsMenu}
            {build !== undefined ? <BuildActions build={build} /> : null}
            <ZoomControls zoom={active.zoom} onZoom={setZoom} disabled={!ready} />
            {/* The frame's two ways out, side by side (user request: the popout "must be beside
                the full screen button in the Preview tab"): the popout opens this build's own URL
                in a real tab, then fullscreen puts this frame over the window. Both act on the
                frame the three width buttons just sized, which is why they are here and not in
                the row below. */}
            {url !== null ? <NewTabLink url={url} /> : null}
            <IconButton
              testId="preview-fullscreen"
              label="Fullscreen"
              hint={ready ? "Fullscreen preview" : "Publish a build before going fullscreen"}
              tone="muted"
              onClick={toggleFullscreen}
              disabled={!ready}
            >
              <Maximize2 aria-hidden="true" />
            </IconButton>
          </>
        }
        frameStyle={viewportStyle(preset)}
        path={path}
        onNavigate={navigateTo}
        framePath={active.navigation.path}
        reloads={active.navigation.nonce}
        // The empty pane points at the one control that fills it (user request: "when there is no
        // preview show that there is no preview and a hint to click on the Hammer button"). The
        // sentence lives here because this is the file that renders the hammer: `PreviewPanel`
        // owns the chrome, not the build manager. Absent when the caller has no build control, so
        // the placeholder never names a button that is not on screen.
        emptyHint={
          build === undefined
            ? undefined
            : builds
              ? // "Press", not "Click": the same sentence is read on a phone, where nothing is clicked.
                "Press the hammer above — Install & build — to build the project in the guest. The real output appears here when it finishes."
              : `Prod is off, so nothing is built here: press the reload arrow above and this pane runs the project's dev or start script in the guest, then shows what it serves on guest port ${String(port)}.`
        }
        canGoBack={tabCanGoBack(active)}
        canGoForward={tabCanGoForward(active)}
        // The bar's Reload button is what publishes a build now that the toolbar's own publish
        // control is gone: it hands the build id to `onRefresh`, which is the same call the
        // removed button made. So it is enabled when there is *something to publish*
        // (`available`), not only when a document is already on screen.
        reloadDisabled={
          active.kind === "port"
            ? state.kind === "connecting"
            : active.kind === "blank"
              ? true
              : !available || phase.kind === "starting" || phase.kind === "publishing"
        }
        // One arrow, two jobs: attach to the user's server (dev) or publish the build (prod). The
        // tooltip is the only place the difference is stated before the click.
        reloadTitle={
          active.kind === "port"
            ? `Load localhost:${String(active.port ?? 0)} again`
            : active.kind === "blank"
              ? "Nothing to reload in a new tab"
              : builds
                ? "Publish the build and load this URL again"
                : `Run the project's dev or start script in the guest, then show what it serves on guest port ${String(port)}`
        }
        onBack={() => dispatch({ type: "back", tabId: active.id })}
        onForward={() => dispatch({ type: "forward", tabId: active.id })}
        viewport={preset}
        onViewport={setViewportName}
        customViewport={viewportChoice.custom}
        onApplyCustomViewport={applyCustomSize}
      />
    </div>
  );
}

/** The tab panel's id: the strip's tabs control it. */
const PANEL_ID = "preview-tabpanel";

/**
 * Page zoom for the active tab: −, the level (which resets to 100 %), +. Per tab, like a
 * browser's, and kept with the tab's address so a reload of the app restores it.
 */
function ZoomControls({
  zoom,
  onZoom,
  disabled,
}: {
  zoom: number;
  onZoom: (zoom: number) => void;
  disabled: boolean;
}): ReactNode {
  const percent = `${String(Math.round(zoom * 100))}%`;
  return (
    <div role="group" aria-label="Page zoom" data-testid="preview-zoom" className="flex items-center">
      <IconButton
        testId="preview-zoom-out"
        label="Zoom out"
        hint="Zoom out (Ctrl −)"
        tone="nav"
        disabled={disabled || zoom <= ZOOM_LEVELS[0]!}
        onClick={() => onZoom(stepZoom(zoom, -1))}
      >
        <ZoomOut aria-hidden="true" />
      </IconButton>
      <button
        type="button"
        data-testid="preview-zoom-reset"
        aria-label={`Zoom ${percent}, reset to 100%`}
        title="Reset zoom (Ctrl 0)"
        disabled={disabled || zoom === 1}
        onClick={() => onZoom(1)}
        className="text-muted-foreground hover:text-foreground min-w-10 rounded-md px-1 font-mono text-[11px] tabular-nums disabled:opacity-60 max-lg:min-h-9 pointer-coarse:min-h-11"
      >
        {percent}
      </button>
      <IconButton
        testId="preview-zoom-in"
        label="Zoom in"
        hint="Zoom in (Ctrl +)"
        tone="nav"
        disabled={disabled || zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!}
        onClick={() => onZoom(stepZoom(zoom, 1))}
      >
        <ZoomIn aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/**
 * Install + build, as one control with one status sentence.
 *
 * The pane used to have only "Preview build", which publishes whatever `dist/` already holds
 * — so a user with no build had a button that could only fail. This strip is the other half:
 * it runs the guest's install and build (through `src/ui/build-controller.ts`, the same object
 * the agent's tools use) and says what happened in the manager's own words.
 *
 * The two buttons are never both shown: a run in flight offers Cancel, and only Cancel. A
 * disabled button states why, from `build.problem`, which is derived from the machine's own
 * status rather than from a guess.
 */
function BuildStrip({ build }: { build: BuildControl }): ReactNode {
  const { status } = build;

  // News is a toast now (see `components/toast.tsx`): the install step, the build step and the
  // success all announce themselves in colour over whichever pane the user is looking at. What is
  // left in this row is the half a toast cannot do — *stay readable after it has gone*. A failed
  // build's reason and a "you cannot build yet, because…" line are state, not news, and a person
  // debugging an install should not have to catch a sentence that leaves after eight seconds.
  if (status.kind !== "failed") return null;

  return (
    <div
      data-testid="preview-build-strip"
      data-kind={status.kind}
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-2 py-1"
    >
      {status.kind === "failed" ? (
        <p
          data-testid="preview-build-status"
          // No `aria-live` here: the danger toast already announced it, and two politeness
          // regions reading the same sentence is a stutter, not a courtesy.
          className="text-destructive min-w-0 flex-1 truncate font-mono text-[11.5px]"
        >
          {describeBuildProgress(status)}
        </p>
      ) : null}

      {/* `build.problem` ("The Linux machine is booting, so the build has nowhere to run
          yet.") used to be laid out here. It is the machine's state, which is a toast now, and
          the reason still reaches a mouse user through the disabled hammer's own tooltip
          (`hint={build.problem}` in `BuildActions`) — one sentence, one place. */}
    </div>
  );
}

/**
 * Install & build, and its Cancel while one is running: the two buttons that used to lead the
 * build strip. They are rendered into the device row, beside the three width buttons, so the row
 * that decides what the frame shows is also the row that makes a build to show.
 */
function BuildActions({ build }: { build: BuildControl }): ReactNode {
  const { status } = build;
  const running = status.kind === "running";

  return (
    <>
      <IconButton
        testId="preview-install-build"
        label={status.kind === "ok" ? "Rebuild" : "Install & build"}
        hint={
          build.problem ??
          "Run bun install and bun run build inside the guest, then publish the result"
        }
        tone="run"
        onClick={build.run}
        disabled={build.busy || build.problem !== null}
      >
        {running ? (
          <Loader2 aria-hidden="true" className="animate-spin" />
        ) : (
          <Hammer aria-hidden="true" />
        )}
      </IconButton>

      {build.busy ? (
        <IconButton
          testId="preview-cancel-build"
          label="Cancel the build"
          hint="Stop the install or build running in the guest"
          tone="stop"
          onClick={build.cancel}
        >
          <CircleStop aria-hidden="true" />
        </IconButton>
      ) : null}
    </>
  );
}

/**
 * "Open the preview in a new tab": the same build, in a tab that is not a preview.
 *
 * A real `<a href>` rather than a `window.open` call, because a popup a browser blocks looks
 * like a broken button while a link survives a middle-click, a ctrl-click and a "copy link
 * address" — and the href is the pane's own preview URL, so what opens is exactly the build on
 * screen (`/__preview__/<buildId>/`).
 *
 * It sits beside the fullscreen control in the device row (user request), not in the row below:
 * both are ways out of this frame, and the row that sizes the frame is where a user looks when
 * they want it bigger or elsewhere.
 */
function NewTabLink({ url }: { url: string }): ReactNode {
  return (
    <Button
      asChild
      size="icon"
      variant="ghost"
      data-testid="preview-new-tab"
      // The same box as the `IconButton`s beside it, phone floor included, so the row's controls
      // stay one height and one hit size (see `touch.ts`).
      className="size-8 max-lg:size-9 tap-target shrink-0"
    >
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        aria-label="Open the preview in a new tab"
        title="Open the preview in a new tab"
        className="text-muted-foreground hover:text-foreground"
      >
        <ExternalLink aria-hidden="true" className="size-4" />
      </a>
    </Button>
  );
}

export interface PreviewToolbarProps {
  phase: PreviewPhase;
  app?: AppPreviewControl;
}

/**
 * The pane's own fact: the one thing about *how* the bytes arrive that is worth a word.
 *
 * Four controls used to live in this row and each has moved to a better home: the publish button
 * (the browser bar's circling arrow publishes), "Run the app" (the same pane's chrome), the file
 * count (removed — nobody acts on it), and the popout link, which is now beside the fullscreen
 * control in the device row (user request: "must be beside the full screen button in the Preview
 * tab").
 *
 * The row's other sentence was a green `worker` badge, removed on request: a published build held
 * by the preview worker is the *normal* outcome, so the badge said "as expected" in the colour
 * reserved for news — and the debug popover's `Preview` segment already states who holds the
 * build. The `guest` badge followed it (removed on request): in dev mode every request is answered
 * by the guest, so a warning-coloured badge was the pane complaining about the mode the switch
 * exists to provide. What stays is the app server, which is a different server, not a different
 * worker. When it is not running the row is not rendered at all: an empty bordered strip is height
 * that says nothing.
 *
 * Tabs, arrows, the address bar and the device toolbar belong to `preview-chrome.tsx`, because
 * those are a browser's words for a browser's controls.
 */
export function PreviewToolbar({ phase, app }: PreviewToolbarProps) {
  if (servedByFact(phase, app) === null) return null;

  return (
    <div
      data-testid="preview-toolbar"
      // The controller's own reason for the guest answering instead of the worker. It used to be
      // the `title` of the transient sentence; the sentence is a toast now, but the note is a fact
      // about *this* preview, and the acceptance run reads it from here.
      data-note={phase.kind === "ready" ? (phase.note ?? "") : ""}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1.5"
    >
      <ServedBy phase={phase} app={app} />
    </div>
  );
}

/**
 * Which answer about the served bytes is worth showing, or null when there is nothing to add.
 *
 * `worker` is deliberately null: it is what a published build is supposed to be, so a badge for it
 * is the pane repeating the frame. `guest` is deliberately null too (removed on request): a dev
 * preview is *always* answered by the guest, so the badge appeared on every attach — a warning
 * colour for the normal state of the mode the switch is meant to make ordinary. What is left is
 * the app server, which really is a different server rather than a different worker.
 */
function servedByFact(phase: PreviewPhase, app?: AppPreviewControl): "app" | null {
  if (app?.state.kind === "running") return "app";
  return null;
}

/** How the bytes reach the iframe, stated only where the answer is not the expected one. */
function ServedBy({
  phase,
  app,
}: {
  phase: PreviewPhase;
  app?: AppPreviewControl;
}): ReactNode {
  // The app preview is a different server, not a different worker, so it keeps its own badge.
  if (servedByFact(phase, app) !== "app") return null;

  return (
    <Badge variant="success" data-testid="preview-served-by" className="gap-1 font-mono text-[10px]">
      <SquareTerminal aria-hidden="true" className="size-3" />
      app
    </Badge>
  );
}

/** Kept for callers that used the old name; the levels live in `build-state.ts`. */
export type { BuildStatus };

/**
 * Who is holding the preview tab (PRD 07 §9.3).
 *
 * A visible strip rather than a hidden rule. §9.3's requirement is "never let an agent unexpectedly
 * take over a browser tab" and "make concurrent navigation and control behaviour explicit" — a
 * control the user cannot see cannot satisfy either. So the strip always says who owns the tab, and
 * the button changes with it: hand over, or take back.
 *
 * While the agent has it the strip names what it is for. That is the difference between a takeover
 * and a delegation: the user can read *why* their page is being driven, and stop it with one click
 * (`onRelease` → `TabArbiter.release`, which the arbiter honours immediately because the agent's
 * actions check their token).
 */
export function OwnershipStrip({ ownership }: { ownership: PreviewOwnership }): ReactElement {
  const agent = ownership.owner === "agent";
  return (
    <div
      data-testid="preview-ownership"
      data-owner={ownership.owner}
      // `assertive` only while the agent holds it: losing the tab to an agent is worth interrupting
      // a screen reader for, handing it over is not.
      role="status"
      aria-live={agent ? "assertive" : "polite"}
      className={cn(
        "flex items-center gap-2 border-b px-2 py-1 text-[11px]",
        agent
          ? "border-sky-500/40 bg-sky-500/10 text-sky-200"
          : "border-slate-800 bg-slate-900/40 text-muted-foreground",
      )}
    >
      <span className="min-w-0 flex-1 truncate">
        {agent
          ? `The agent is using this tab${ownership.grantedFor === null ? "" : `: ${ownership.grantedFor}`}. Typing on the page takes it back.`
          : "You have this tab. The agent can read it but will not click or type until you hand it over."}
      </span>
      <button
        type="button"
        data-testid="preview-ownership-toggle"
        onClick={agent ? ownership.onRelease : ownership.onGrant}
        className={cn(
          "shrink-0 rounded px-1.5 py-0.5 font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-sky-400/70",
          agent
            ? "bg-slate-800 text-slate-100 hover:bg-slate-700"
            : "bg-sky-500/20 text-sky-200 hover:bg-sky-500/30",
        )}
      >
        {agent ? "Take back" : "Let the agent use it"}
      </button>
    </div>
  );
}
