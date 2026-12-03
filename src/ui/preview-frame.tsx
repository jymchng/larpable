/**
 * The preview pane: a sandboxed iframe pointed at the guest's build, wrapped in browser chrome.
 *
 * The iframe is not decoration. Everything before this file is a decision about bytes;
 * this is where those bytes become a document that runs someone else's JavaScript. So the
 * two things that matter here are the `sandbox` attribute and the honesty of the states.
 *
 * ## The sandbox, and the one grant that is not optional
 *
 * Preview URLs live on the app's own origin (`/__preview__/<buildId>/…`), which is what
 * makes relative imports and an SPA router behave exactly as they will on Netlify. The
 * sandbox string itself is `preview/sandbox.ts`, and it *does* include `allow-same-origin`
 * — measured, not preferred: Chromium does not hand a sandboxed iframe's requests to a
 * service worker unless the frame's origin matches the worker's scope, so without it
 * `/__preview__/<id>/` is answered by the dev server with the app's own `index.html` and the
 * frame goes blank. The rationale and the accepted cost (a previewed site shares this
 * origin's storage) live there, with the measurement that forced it.
 *
 * Deliberately still absent: `allow-top-navigation`, `allow-popups`, `allow-modals` and
 * `allow-downloads` — a preview must never be able to leave, freeze or download from the app.
 *
 * The matching change is in `public/preview-sw.js`: the worker sends
 * `access-control-allow-origin: *` on build bytes, because module requests from an opaque
 * origin are cross-origin requests.
 *
 * ## Why the frame's `src` does not follow the address bar
 *
 * The chrome's address follows what the frame is showing, including an SPA's own
 * `history.pushState`. If the frame's `src` were derived from that value, React would rewrite
 * the attribute half a second after the site navigated and the browser would reload the
 * document — throwing away the user's client-side state and looking like a crash. So `src` is
 * derived from `PreviewNavigation` alone ("what we last asked the frame to load"), which only
 * an explicit back/forward/reload/new-build changes. The address bar reads the observed path;
 * the frame's URL comes from the navigation. `src` also never changes on its own: the `key`
 * carries the navigation nonce, so a reload is a fresh document at the URL on screen.
 */

import { Globe, Hammer, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";

import { PREVIEW_IFRAME_SANDBOX } from "@/preview/sandbox";
import { guestAddressFor } from "@/ui/preview-address";
import { addressFor, previewUrlFor } from "@/ui/preview-browser";
import {
  PreviewBrowserBar,
  PreviewDeviceToolbar,
  PreviewTabStrip,
} from "@/ui/preview-chrome";
import {
  frameZoom,
  viewportFor,
  type CustomSize,
  type ViewportName,
  type ViewportPreset,
} from "@/ui/viewport";
import { cn } from "@/lib/utils";

// The sandbox string lives in `preview/sandbox.ts` so that the browser acceptance run
// applies the product's own policy rather than a copy of it. Re-exported here because
// callers and tests have always imported it from this module.
export { PREVIEW_IFRAME_SANDBOX };

/**
 * The URL a build is previewed at.
 *
 * Defined in `preview-browser.ts` — the module that owns every URL decision — and re-exported
 * here because this is where callers and tests have always imported it from.
 */
export { previewUrlFor };

/** What the pane is showing. Absence of a build is a state, not an error. */
export type PreviewState =
  | { kind: "idle" }
  | { kind: "building"; buildId: string | null }
  | {
      kind: "ready";
      buildId: string;
      title?: string;
      /**
       * The guest port a *forwarded* preview is attached to, when it is one.
       *
       * The address bar then prints the user's own address (`localhost:1234/app`) instead of the
       * pane's URL space (`/__preview__/dev-1/app`): they typed the former, and a bar that
       * answered with the latter would be telling them they are somewhere they are not.
       */
      forwarded?: { port: number } | null;
    }
  /**
   * A failure, with the status the server sent — or null when no server was reached at all
   * (an empty publish directory, a guest with no HTTP door, an unconfirmed publish). A null
   * status is printed as the message alone rather than as a made-up code.
   */
  | {
      kind: "error";
      status: number | null;
      message: string;
      /** The headline, when the failure has a better one than "The preview could not load." */
      title?: string;
      /** What the address bar shows, for a failure that has an address (`localhost:3999/`). */
      address?: string;
    }
  /** Checking a workspace port before the frame is pointed at it. */
  | { kind: "connecting"; address: string }
  /** A new tab with nothing in it yet (PRD 07 §6.1): it waits for an address. */
  | { kind: "blank" };

export interface PreviewFrameProps {
  buildId: string;
  title?: string;
  /** The path inside the build the frame is told to load. Default the build's root. */
  path?: string;
  /**
   * Bumped by the caller to force a fresh document at the same URL.
   *
   * The `key` is the reload mechanism: React keeps the element and would otherwise reuse the
   * loaded page, so a reload has to be a new element.
   */
  reloadKey?: number;
  /**
   * The frame's own size, for a device preset. Null/absent fills the pane.
   *
   * The size is applied to the *iframe* rather than to a wrapper so the document inside it
   * sees the viewport the preset names (`100vw` in the page is the frame's width).
   */
  style?: CSSProperties | null;
  /**
   * The factor the frame is drawn at when the preset is wider than the pane (see
   * `frameZoom` in `viewport.ts`). `1`/absent means no scaling.
   */
  zoom?: number;
  /**
   * Page zoom, as a browser's Ctrl +/−: the document is laid out in a viewport `1/pageZoom` as
   * wide and drawn `pageZoom` times larger, so the frame's box on screen does not change.
   */
  pageZoom?: number;
  /** For watching where the frame navigates: the address bar reads this element. */
  frameRef?: RefObject<HTMLIFrameElement> | ((element: HTMLIFrameElement | null) => void);
  /** Fired on every document load, so the address bar updates without waiting for a poll. */
  onLoad?: () => void;
  /** -1 for a frame in a hidden tab: only the active tab's document takes focus. */
  tabIndex?: number;
  className?: string;
}

/** A `px` length divided by the page zoom; anything else (`100%`, `auto`) is left alone. */
function unzoomLength(value: unknown, pageZoom: number): unknown {
  if (typeof value !== "string" || !value.endsWith("px")) return value;
  const pixels = Number(value.slice(0, -2));
  if (!Number.isFinite(pixels)) return value;
  return `${String(Math.round((pixels / pageZoom) * 100) / 100)}px`;
}

/**
 * The frame's style for a device preset, a fit-to-pane factor and a page zoom, combined.
 *
 * One CSS `zoom` carries both factors. A preset's fixed size is divided by the page zoom so the
 * box on screen stays the preset's (times the fit), while the document inside sees a viewport
 * that is `1/pageZoom` as wide — which is what page zoom *is* in a browser. A frame that fills
 * the pane is sized in percentages, which `zoom` does not scale, so it keeps filling the pane.
 */
export function frameStyleFor(
  style: CSSProperties | null | undefined,
  fit: number,
  pageZoom: number,
): CSSProperties | undefined {
  const total = fit * pageZoom;
  const base: CSSProperties | undefined =
    style === null || style === undefined
      ? undefined
      : pageZoom === 1
        ? style
        : ({
            ...style,
            width: unzoomLength(style.width, pageZoom),
            height: unzoomLength(style.height, pageZoom),
          } as CSSProperties);
  if (total === 1) return base;
  return { ...base, zoom: pageZoom === 1 ? fit : Math.round(total * 1000) / 1000 };
}

/**
 * The iframe itself. Pure: it renders one URL and nothing else, so a test can assert the
 * sandbox policy and the URL without a browser.
 */
export function PreviewFrame({
  buildId,
  title,
  path = "",
  reloadKey = 0,
  style,
  zoom = 1,
  pageZoom = 1,
  frameRef,
  onLoad,
  tabIndex,
  className,
}: PreviewFrameProps) {
  return (
    <iframe
      key={`${buildId}:${String(reloadKey)}`}
      ref={frameRef}
      data-testid="preview-iframe"
      data-build-id={buildId}
      data-path={path}
      title={title ?? "Website preview"}
      src={previewUrlFor(buildId, path)}
      sandbox={PREVIEW_IFRAME_SANDBOX}
      // No credentials or referrer for guest code, and no permission grants beyond the
      // sandbox: a previewed page is untrusted content, not part of the app.
      referrerPolicy="no-referrer"
      allow=""
      onLoad={onLoad}
      {...(tabIndex === undefined ? {} : { tabIndex })}
      // `zoom` keeps the frame's own layout width (the preset's CSS pixels) while shrinking the
      // box it occupies, so a 834-px tablet preview is legible on a 390-px phone instead of
      // forcing the pane to scroll sideways. The page zoom rides on the same factor.
      style={frameStyleFor(style, zoom, pageZoom)}
      // White, like a browser's default canvas: a page that sets no background must not show
      // the app's dark theme through the (transparent) frame — black text on near-black.
      className={cn("size-full border-0 bg-white", className)}
    />
  );
}

/**
 * The scale the frame should be drawn at, measured from the box it lives in.
 *
 * Measured rather than derived from the viewport width: the pane's own width is what matters, and
 * on a phone the pane is narrower than the window (padding, the switcher, a scrollbar). One
 * ResizeObserver on the box is enough — the pane resizes when the device toolbar changes preset,
 * when the split is dragged, and when the window is rotated.
 *
 * A desktop preset has no fixed width (`viewport.width === null`) and fills the pane, so it is
 * never scaled; `frameZoom` decides the rest, including the floor below which a scrollbar is the
 * more honest answer than an illegible page.
 */
function useFitZoom(
  box: RefObject<HTMLDivElement | null>,
  viewport: ViewportPreset,
): number {
  const [zoom, setZoom] = useState(1);
  const frameWidth = viewport.width;

  useEffect(() => {
    const element = box.current;
    if (element === null || frameWidth === null) {
      setZoom(1);
      return;
    }
    const measure = (): void => {
      setZoom(frameZoom(element.clientWidth, frameWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [box, frameWidth]);

  return zoom;
}

/** The frame's origin, when this code is running in a browser. Null in a static render. */
function browserOrigin(): string | null {
  try {
    const host = typeof window === "undefined" ? "" : window.location.host;
    return host.length === 0 ? null : host;
  } catch {
    return null;
  }
}

export interface PreviewPanelProps {
  state: PreviewState;
  /**
   * Called when the user asks for a fresh document of the same build.
   *
   * The build id is passed so the caller can re-publish *that* build rather than re-reading
   * whatever happens to be in `dist/`; a browser's reload loads the page you are on, not the
   * next one.
   */
  onReload?: (buildId: string | null) => void;
  /** The pane's own controls, e.g. install/build, "Run the app", the guest's served-by badge. */
  toolbar?: ReactNode;
  /** A strip rendered under the chrome and above the frame, e.g. the build progress line. */
  strip?: ReactNode;
  /**
   * A device preset's size for the frame, or null to fill the pane.
   *
   * The pane centres a sized frame instead of stretching it, because a 390-px "phone" pinned
   * to the left edge of a 900-px pane reads as a broken layout rather than as a device.
   */
  frameStyle?: CSSProperties | null;
  /** The path inside the build the frame is on. Drives the address bar. */
  path?: string;
  /**
   * Called when the user types an address and presses Enter.
   *
   * Absent leaves the field read-only — a caller with nowhere to send an address (a static
   * render) must not offer a field whose Enter key does nothing.
   */
  onNavigate?: (address: string) => void;
  /**
   * The path the frame is *told* to load, when that differs from the one it is on.
   *
   * They differ in exactly one situation, and it is the reason this prop exists: the frame
   * navigated itself (a link, an SPA push) so the address bar moved, but nobody asked it to
   * load anything. Writing `src` from the observed path there would reload the user's page.
   */
  framePath?: string;
  /** The navigation nonce: bumping it is a reload. */
  reloads?: number;
  /**
   * Whether the bar's Reload is unavailable. Defaults to "there is no document yet" — the old
   * rule — but the pane now publishes through that same button, so it passes `false` whenever a
   * build *can* be published.
   */
  reloadDisabled?: boolean;
  /**
   * What the Reload arrow will do, when the caller knows better than "publish a build".
   *
   * In dev mode the same arrow *attaches* to the server the user runs (`src/preview/mode.ts`), so
   * a tooltip promising a published build would describe a thing that is not going to happen.
   * Absent keeps the published-build wording, which is right for a prod preview.
   */
  reloadTitle?: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  /** The preset that sizes the frame. Default desktop, so a bare panel still shows chrome. */
  viewport?: ViewportPreset;
  onViewport?: (name: ViewportName) => void;
  /**
   * The size the toolbar's custom fields show, and what applying them does.
   *
   * Passed straight through: the panel draws the device row but does not own the choice, and a
   * second copy of the numbers here would be a second place they could disagree.
   */
  customViewport?: CustomSize;
  onApplyCustomViewport?: (size: CustomSize) => void;
  /**
   * Controls that belong in the device row — install & build, cancel, fullscreen. Passed as a node
   * rather than as booleans because the pane owns their state and their handlers.
   */
  deviceActions?: ReactNode;
  /**
   * What to say under "No preview yet.", when the caller has a way to make one.
   *
   * The pane cannot name the control that starts a build — `PreviewPanel` knows nothing about the
   * build manager — so the caller that renders the hammer supplies the sentence that points at it.
   * Absent, the placeholder says only that there is no preview, which is all a caller without a
   * build control can honestly say.
   */
  emptyHint?: ReactNode;
  frameRef?: RefObject<HTMLIFrameElement>;
  onFrameLoad?: () => void;
  /**
   * The tab strip, when the caller has tabs (`preview-pane.tsx`). Absent draws the single tab
   * that names `state`, which is what a panel with one document is.
   */
  tabStrip?: ReactNode;
  /**
   * Every tab's frame, when the caller has tabs. Each stays mounted while its tab is hidden, so a
   * dev server's page, its HMR socket and its scroll position survive a tab switch; only the
   * active one is visible and focusable. Absent, the panel draws one frame from `state`.
   */
  layers?: readonly FrameLayer[];
  /** The panel's id and the active tab's id, for `role="tabpanel"`/`aria-labelledby`. */
  panelId?: string;
  labelledBy?: string;
  /** Page zoom of the single frame, when there are no `layers`. */
  pageZoom?: number;
  /** The active document is loading: the bar shows Stop and a progress line. */
  loading?: boolean;
  onStop?: () => void;
  /** Copy the address on screen. Absent hides the button. */
  onCopyUrl?: () => void;
  /** Extra controls at the right end of the address row (the phone's tab switcher). */
  barExtras?: ReactNode;
  className?: string;
}

/** One tab's frame, as the panel draws it. */
export interface FrameLayer {
  /** The tab id: the layer's React key, so a switch never remounts a frame. */
  id: string;
  buildId: string;
  title?: string;
  /** What the frame was told to load. */
  path: string;
  reloadKey: number;
  pageZoom: number;
  active: boolean;
  frameRef?: (element: HTMLIFrameElement | null) => void;
  onLoad?: () => void;
}

/**
 * The pane: browser chrome, the caller's controls, and then the routing module's message when a
 * request failed or the frame once a build is published.
 *
 * The error case exists because the alternative — a blank iframe — is indistinguishable
 * from a site that renders nothing. `routing.ts` already writes those messages in plain
 * language ("No preview build has been published yet…"); showing them is what makes them
 * worth writing. The chrome stays visible in every state: a browser with no page still shows
 * its tab strip and its address bar, and hiding them would make the pane's state harder to
 * read, not easier.
 *
 * The *idle* case is the one the pane used to leave blank on purpose, and it was a dead end: a
 * first-time user saw chrome and nothing else, with no sentence saying a preview does not exist
 * yet and no pointer at the hammer that makes one (user request: "when there is no preview show
 * that there is no preview and a hint to click on the Hammer button"). So it has a placeholder
 * too — a headline, and the caller's own hint about the control to press.
 */
export function PreviewPanel({
  state,
  onReload,
  toolbar,
  strip,
  frameStyle,
  path = "/",
  onNavigate,
  framePath,
  reloads = 0,
  reloadDisabled,
  reloadTitle,
  canGoBack = false,
  canGoForward = false,
  onBack,
  onForward,
  viewport = viewportFor("desktop"),
  onViewport,
  customViewport,
  onApplyCustomViewport,
  deviceActions,
  emptyHint,
  frameRef,
  onFrameLoad,
  pageZoom = 1,
  tabStrip,
  layers,
  panelId,
  labelledBy,
  loading = false,
  onStop,
  onCopyUrl,
  barExtras,
  className,
}: PreviewPanelProps) {
  const ready = state.kind === "ready";
  // A fixed-preset frame (tablet, mobile) can be wider than a phone's pane. Measuring the box
  // lets the frame be drawn at a factor that fits, and the toolbar prints the factor.
  const frameBox = useRef<HTMLDivElement | null>(null);
  const zoom = useFitZoom(frameBox, viewport);
  const buildId = state.kind === "ready" ? state.buildId : null;
  const forwarded = state.kind === "ready" ? (state.forwarded ?? null) : null;
  const address =
    state.kind === "connecting"
      ? state.address
      : state.kind === "error" && state.address !== undefined
        ? state.address
        : buildId === null
      ? ""
      : forwarded === null
        ? addressFor(buildId, path)
        : guestAddressFor(forwarded.port, path);
  const title = ready ? (state.title ?? "Website preview") : "Preview";
  const sized = frameStyle !== undefined && frameStyle !== null;

  // Without tabs, the one frame `state` names; with tabs, every tab's frame, keyed by tab.
  const frames: readonly (FrameLayer & { ref?: PreviewFrameProps["frameRef"] })[] =
    layers ??
    (state.kind === "ready"
      ? [
          {
            id: "single",
            buildId: state.buildId,
            ...(state.title !== undefined ? { title: state.title } : {}),
            path: framePath ?? path,
            reloadKey: reloads,
            pageZoom,
            active: true,
            ...(frameRef !== undefined ? { ref: frameRef } : {}),
            ...(onFrameLoad !== undefined ? { onLoad: onFrameLoad } : {}),
          },
        ]
      : []);

  return (
    <div
      data-testid="preview-browser"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {tabStrip ?? <PreviewTabStrip title={title} buildId={buildId} />}

      <PreviewBrowserBar
        address={address}
        // A workspace port's address (`localhost:3000/`) is the whole URL: prefixing it with this
        // app's origin would name a host the page is not on.
        origin={
          forwarded !== null ||
          state.kind === "connecting" ||
          state.kind === "blank" ||
          (state.kind === "error" && state.address !== undefined)
            ? null
            : browserOrigin()
        }
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onBack={() => onBack?.()}
        onForward={() => onForward?.()}
        onReload={() => onReload?.(buildId)}
        // A browser with no document cannot reload one either; and a reload while a publish is
        // in flight would ask two questions of the same guest at once. When the caller owns the
        // decision (the pane publishes through this button), its answer wins.
        reloadDisabled={reloadDisabled ?? !ready}
        loading={loading}
        {...(onStop !== undefined ? { onStop } : {})}
        {...(onCopyUrl !== undefined ? { onCopyUrl } : {})}
        {...(reloadTitle !== undefined ? { reloadTitle } : {})}
        {...(onNavigate !== undefined ? { onNavigate } : {})}
      >
        {barExtras}
      </PreviewBrowserBar>

      <PreviewDeviceToolbar
        viewport={viewport}
        onChange={onViewport}
        {...(customViewport !== undefined ? { custom: customViewport } : {})}
        {...(onApplyCustomViewport !== undefined ? { onApplyCustom: onApplyCustomViewport } : {})}
        zoom={zoom}
        actions={deviceActions}
      />

      {toolbar}
      {strip}

      <div
        data-testid="preview-stage"
        role={panelId === undefined ? undefined : "tabpanel"}
        id={panelId}
        aria-labelledby={labelledBy}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        {/* Always mounted, so hidden tabs keep their documents while the active one shows a
            placeholder; and so the fit measurement has a box before the first frame arrives. */}
        <div
          data-testid="preview-frame-box"
          ref={frameBox}
          data-sized={sized ? "true" : "false"}
          data-zoom={zoom < 1 ? zoom.toFixed(2) : "1"}
          aria-hidden={ready ? undefined : "true"}
          className={cn("absolute inset-0", !ready && "invisible")}
        >
          {frames.map((layer) => (
            <div
              key={layer.id}
              data-testid="preview-frame-layer"
              data-tab-id={layer.id}
              data-active={layer.active ? "true" : "false"}
              data-page-zoom={String(layer.pageZoom)}
              // `invisible` (visibility: hidden) rather than `display: none` or an unmount: the
              // document keeps its layout, scroll position and sockets, and a hidden element is
              // neither focusable nor in the accessibility tree.
              aria-hidden={layer.active ? undefined : "true"}
              className={cn(
                "absolute inset-0",
                sized && "flex items-center justify-center overflow-auto",
                !layer.active && "pointer-events-none invisible",
              )}
            >
              <PreviewFrame
                buildId={layer.buildId}
                {...(layer.title !== undefined ? { title: layer.title } : {})}
                path={layer.path}
                reloadKey={layer.reloadKey}
                // `zoom` rather than a transform: the layout box shrinks with it, so a scaled frame
                // neither scrolls the pane nor overflows it, and the iframe still lays its document
                // out at the preset's width (which is the whole point of the preset).
                style={frameStyle ?? null}
                zoom={zoom}
                pageZoom={layer.pageZoom}
                {...(layer.active ? {} : { tabIndex: -1 })}
                {...(layer.ref !== undefined
                  ? { frameRef: layer.ref }
                  : layer.frameRef !== undefined
                    ? { frameRef: layer.frameRef }
                    : {})}
                {...(layer.onLoad !== undefined ? { onLoad: layer.onLoad } : {})}
                className={sized ? "h-full w-full" : "absolute inset-0 h-full w-full"}
              />
            </div>
          ))}
        </div>
      {ready ? null : (
        <div
          data-testid="preview-placeholder"
          data-kind={state.kind}
          /*
            `min-h-0 overflow-y-auto`: in landscape at 844 x 390 this pane is about 196 px tall
            once the tab strip, address bar and device toolbar have taken theirs, and this
            placeholder is ~163 px of icon and copy. A plain `flex-1` child keeps its content's
            min-height, so the pane grew to 574 px inside a 390 px window and — `body` is
            `overflow: hidden` — the explanation at the bottom was clipped, not scrolled.
          */
          className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-1 overflow-y-auto px-1.5 py-1.5 text-center"
        >
          {state.kind === "error" ? (
            <>
              <TriangleAlert aria-hidden="true" className="text-destructive/70 size-6" />
              <p data-testid="preview-error-title" className="text-sm font-medium">
                {state.title ?? "The preview could not load."}
              </p>
              <p className="text-muted-foreground max-w-[46ch] font-mono text-[12px]">
                {/* A null status is a failure that never reached HTTP. Printing "null —"
                    would be a number no server sent, so it is the message alone. */}
                {state.status === null ? state.message : `${String(state.status)} — ${state.message}`}
              </p>
            </>
          ) : state.kind === "connecting" ? (
            <>
              <Loader2 aria-hidden="true" className="text-muted-foreground/60 size-6 animate-spin" />
              <p className="text-sm font-medium">Connecting to {state.address}…</p>
              <p className="text-muted-foreground max-w-[42ch] text-[13px]">
                Checking that a server is listening on this port inside the workspace.
              </p>
            </>
          ) : state.kind === "blank" ? (
            <>
              <Globe aria-hidden="true" className="text-muted-foreground/60 size-6" />
              <p className="text-sm font-medium">New tab</p>
              <p className="text-muted-foreground max-w-[46ch] text-[13px]">
                Type <span className="font-mono">localhost:3000</span> in the address bar to open a
                server running in this workspace, or <span className="font-mono">/</span> to show the
                build preview.
              </p>
            </>
          ) : state.kind === "building" ? (
            <>
              <TriangleAlert aria-hidden="true" className="text-muted-foreground/60 size-6" />
              <p className="text-sm font-medium">Building the site…</p>
              <p className="text-muted-foreground max-w-[42ch] text-[13px]">
                The preview shows the real output as soon as the build finishes.
              </p>
            </>
          ) : (
            <>
              {/* The hammer, because that is the control the hint names: an icon-only button is
                  easier to find by shape than by reading the row.

                  No `aria-live`: this is a state, not an announcement — the build's own progress
                  and its result are toasts (`docs/toast.md`). */}
              <Hammer aria-hidden="true" className="text-muted-foreground/60 size-6" />
              <p className="text-sm font-medium">No preview yet.</p>
              <p className="text-muted-foreground max-w-[46ch] text-[13px]">
                {emptyHint ?? "A preview appears here once a build has been published."}
              </p>
            </>
          )}
        </div>
      )}
      </div>
    </div>
  );
}

/**
 * The pane's own controls, kept as a slot type.
 *
 * `PreviewPanel` receives them as a node so this module never has to know about the agent,
 * the build manager or the netlify verdict — the same reason it has always taken `toolbar`.
 */
export type PreviewToolbarSlot = ReactNode;
