/**
 * The browser chrome around the preview: a tab strip, a navigation bar with an address bar,
 * and a device toolbar.
 *
 * The point of drawing a browser here is not nostalgia. A preview is the user's only view of
 * what they built, and every real browser gives them four affordances that answer "where am I
 * and can I go back": a tab naming the page, a Back arrow, an address bar showing the URL, and
 * a reload. A bare iframe offers none of them, so a previewed site that navigated to `/about`
 * looked identical to the home page and the URL was unknowable.
 *
 * Three rules keep the imitation honest, and they are visible in the markup rather than only in
 * the prose:
 *
 * - **Nothing is invented.** The address bar is a read-only input showing the URL the frame is
 *   actually on (`/__preview__/<buildId>/<path>`), and it is a real input so the URL can be
 *   selected and copied, which is what people do with an address bar. Back and forward are
 *   `disabled` whenever the pane's history has nowhere to go, which at the start of every build
 *   is both of them.
 * - **The tab names the build.** Two publishes of the same project are two documents; the tab
 *   carries the build id in mono so a screenshot of the pane says which build it shows.
 * - **The device toolbar sizes the frame and says so.** It is not a phone: no touch events, no
 *   device pixel ratio. The size is exact (`834 × 1112`) and the note that accompanies it is the
 *   one `viewport.ts` already writes for the claim. Both now live in the *tooltip* of the button
 *   that applies them rather than in a readout of their own: the row used to print a number
 *   permanently that is only interesting while the user is choosing between the three, so it is
 *   printed exactly then — on hover, or on a keyboard focus — and the row goes back to three
 *   pictograms. `components/tooltip.tsx` owns the bubble; this file owns the words in it.
 */

import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  FileText,
  Globe,
  Loader2,
  Lock,
  Monitor,
  Plus,
  RectangleHorizontal,
  RotateCw,
  Server,
  Smartphone,
  Tablet,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { BrowserTabKind } from "@/ui/browser-tabs";
import { Popover } from "@/ui/components/popover";

import { Input } from "@/ui/components/input";
import {
  DEFAULT_CUSTOM_SIZE,
  MAX_VIEWPORT_SIDE,
  MIN_VIEWPORT_SIDE,
  VIEWPORTS,
  customSizeProblem,
  parseCustomSize,
  viewportLimit,
  viewportSize,
  type CustomSize,
  type ViewportName,
  type ViewportPreset,
} from "@/ui/viewport";
import { IconButton } from "@/ui/components/icon-button";
import { TOOLTIP_ANCHOR, Tooltip } from "@/ui/components/tooltip";
import { cn } from "@/lib/utils";

/**
 * One tab, naming what is loaded.
 *
 * The single-document form, drawn by a bare `PreviewPanel` that has no tab session (static
 * renders, tests). The preview pane itself passes `BrowserTabStrip` below, which has real tabs, a
 * `+` and close buttons. `role="tab"`/`aria-selected` rather than a div with a class, so the
 * strip reads as a tab strip to a screen reader.
 */
export function PreviewTabStrip({
  title,
  buildId,
}: {
  /** The pane's name for the document: "Website preview", "App preview". */
  title: string;
  /** The build the frame is showing, or null when there is nothing loaded. */
  buildId: string | null;
}): ReactNode {
  const loaded = buildId !== null;

  return (
    <div
      data-testid="preview-tab-strip"
      role="tablist"
      aria-label="Preview tabs"
      // Not painted below `lg`: a phone's preview stage has no other tabs, and this one only
      // repeats the build the address bar shows — 29 px of a short pane, and a 24 px "tab" that
      // looks pressable and is not.
      className="bg-muted/40 flex h-7 items-end gap-0.5 border-b px-1 max-lg:hidden"
    >
      <div
        role="tab"
        aria-selected="true"
        aria-label={loaded ? `${title}, ${buildId}` : title}
        data-testid="preview-tab"
        data-build-id={buildId ?? ""}
        data-loaded={loaded ? "true" : "false"}
        className={cn(
          "flex h-6 max-w-full min-w-0 items-center gap-1 rounded-t-md border border-b-0 px-1.5 sm:max-w-[22rem]",
          loaded ? "bg-background" : "bg-muted/60 text-muted-foreground",
        )}
      >
        <Globe aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
        <span className="truncate text-[12px] font-medium">{title}</span>
        {buildId !== null ? (
          <span
            data-testid="preview-tab-build"
            // The build id is exact and long; on a phone it would push the tab past the pane's
            // right edge, so it is dropped from the painted strip (the aria-label keeps it).
            className="text-muted-foreground hidden shrink-0 font-mono text-[10.5px] sm:inline"
            title={`Build ${buildId}`}
          >
            {buildId}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** One tab as the strip draws it. The pane derives these from `browser-tabs.ts`. */
export interface TabStripItem {
  id: string;
  /** The page's `<title>` when it could be read, else the address, else "New tab". */
  label: string;
  kind: BrowserTabKind;
  /** The build a build tab shows, or null. */
  buildId: string | null;
  loading: boolean;
  closable: boolean;
}

/** The DOM id of a tab button, for `aria-labelledby` on the panel. */
export function tabDomId(tabId: string): string {
  return `preview-tab-${tabId}`;
}

function TabIcon({ kind, loading }: { kind: BrowserTabKind; loading: boolean }): ReactNode {
  if (loading) {
    return (
      <Loader2
        aria-hidden="true"
        data-testid="preview-tab-spinner"
        className="text-muted-foreground size-3.5 shrink-0 animate-spin"
      />
    );
  }
  const Icon = kind === "port" ? Server : kind === "build" ? Globe : FileText;
  return <Icon aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />;
}

export interface BrowserTabStripProps {
  tabs: readonly TabStripItem[];
  activeId: string;
  /** The panel the tabs control (`role="tabpanel"`). */
  panelId: string;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onNew: () => void;
  /** Why New tab is disabled (the tab limit), or null. */
  newTabBlockedReason: string | null;
}

/**
 * The browser's tab strip (PRD 07 §6.1, §6.3): one tab per document, a close button on each, and
 * `+` for a new tab.
 *
 * A real ARIA tab list: `role="tab"` buttons with `aria-selected` and `aria-controls`, and roving
 * focus — only the active tab is in the Tab order, and the arrow keys, Home and End move between
 * tabs (activating as they go, because switching a tab is cheap: its frame is already mounted).
 * Delete closes the focused tab. The close buttons are left out of the Tab order (Delete is their
 * keyboard path) so a keyboard user crosses the strip in one stop, as the pattern asks.
 *
 * Hidden below `lg`: a phone's pane has no width for a strip, so `PreviewTabSwitcher` stands in.
 */
export function BrowserTabStrip({
  tabs,
  activeId,
  panelId,
  onActivate,
  onClose,
  onNew,
  newTabBlockedReason,
}: BrowserTabStripProps): ReactNode {
  const moveFocus = (from: HTMLElement, tabId: string) => {
    onActivate(tabId);
    // The tab exists already; focusing it now keeps the focus ring with the selection.
    from.ownerDocument.getElementById(tabDomId(tabId))?.focus();
  };

  return (
    <div
      data-testid="preview-tab-strip"
      className="bg-muted/40 flex h-7 items-end gap-0.5 border-b px-1 max-lg:hidden pointer-coarse:h-11"
    >
      <div
        role="tablist"
        aria-label="Preview tabs"
        className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto"
      >
        {tabs.map((tab, index) => {
          const selected = tab.id === activeId;
          return (
            <div
              key={tab.id}
              role="presentation"
              data-testid="preview-tab-item"
              className={cn(
                "flex h-6 max-w-[14rem] min-w-[6rem] shrink items-center rounded-t-md border border-b-0 pointer-coarse:h-10",
                selected ? "bg-background" : "bg-muted/60 text-muted-foreground hover:bg-muted",
              )}
            >
              <button
                type="button"
                role="tab"
                id={tabDomId(tab.id)}
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                title={tab.label}
                data-testid="preview-tab"
                data-tab-id={tab.id}
                data-kind={tab.kind}
                data-build-id={tab.buildId ?? ""}
                data-loaded={tab.buildId !== null ? "true" : "false"}
                data-loading={tab.loading ? "true" : "false"}
                onClick={() => onActivate(tab.id)}
                onKeyDown={(event) => {
                  let target: number | null = null;
                  if (event.key === "ArrowRight") target = (index + 1) % tabs.length;
                  else if (event.key === "ArrowLeft") target = (index - 1 + tabs.length) % tabs.length;
                  else if (event.key === "Home") target = 0;
                  else if (event.key === "End") target = tabs.length - 1;
                  else if (event.key === "Delete" && tab.closable) {
                    event.preventDefault();
                    onClose(tab.id);
                    return;
                  }
                  if (target === null) return;
                  event.preventDefault();
                  moveFocus(event.currentTarget, tabs[target]!.id);
                }}
                className="flex h-full min-w-0 flex-1 items-center gap-1 px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-t-md"
              >
                <TabIcon kind={tab.kind} loading={tab.loading} />
                <span className="truncate text-[12px] font-medium">{tab.label}</span>
                {tab.kind === "build" && tab.buildId !== null ? (
                  <span
                    data-testid="preview-tab-build"
                    className="text-muted-foreground hidden shrink-0 font-mono text-[10.5px] xl:inline"
                    title={`Build ${tab.buildId}`}
                  >
                    {tab.buildId}
                  </span>
                ) : null}
              </button>
              {tab.closable ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Close ${tab.label}`}
                  title="Close tab (Ctrl+W)"
                  data-testid="preview-tab-close"
                  onClick={() => onClose(tab.id)}
                  className="outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 text-muted-foreground hover:bg-accent hover:text-foreground mr-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm pointer-coarse:size-10"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        data-testid="preview-tab-new"
        aria-label="New tab"
        title={newTabBlockedReason ?? "New tab (Ctrl+T)"}
        disabled={newTabBlockedReason !== null}
        onClick={onNew}
        className="outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 text-muted-foreground hover:bg-accent hover:text-foreground mb-0.5 flex size-6 shrink-0 items-center justify-center rounded-md disabled:opacity-40 pointer-coarse:size-10"
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * The tab strip's phone form: a "2 tabs" button that opens the list (below `lg`, where the strip
 * is hidden). Each row activates its tab or closes it, and the list ends with New tab, so a phone
 * reaches everything the strip offers.
 */
export function PreviewTabSwitcher({
  tabs,
  activeId,
  onActivate,
  onClose,
  onNew,
  newTabBlockedReason,
}: Omit<BrowserTabStripProps, "panelId">): ReactNode {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  const count = tabs.length;

  return (
    <div ref={anchor} className="relative lg:hidden">
      <button
        type="button"
        data-testid="preview-tab-switcher"
        aria-label={`${String(count)} ${count === 1 ? "tab" : "tabs"}, show the list`}
        aria-expanded={open}
        aria-controls="preview-tab-switcher-list"
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        className="outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 text-foreground/80 hover:bg-accent flex h-11 min-w-11 items-center justify-center rounded-md border px-2 font-mono text-xs"
      >
        {count}
      </button>
      <Popover
        id="preview-tab-switcher-list"
        title="Tabs"
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        className="right-0 w-[min(20rem,calc(100vw-1.5rem))]"
      >
        <ul className="flex flex-col gap-0.5" data-testid="preview-tab-switcher-list">
          {tabs.map((tab) => (
            <li key={tab.id} className="flex items-center gap-1">
              <button
                type="button"
                data-testid="preview-tab-switcher-item"
                data-tab-id={tab.id}
                aria-current={tab.id === activeId ? "page" : undefined}
                onClick={() => {
                  onActivate(tab.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm",
                  tab.id === activeId ? "bg-accent font-medium" : "hover:bg-accent/60",
                )}
              >
                <TabIcon kind={tab.kind} loading={tab.loading} />
                <span className="truncate">{tab.label}</span>
              </button>
              {tab.closable ? (
                <button
                  type="button"
                  aria-label={`Close ${tab.label}`}
                  title={`Close ${tab.label}`}
                  data-testid="preview-tab-switcher-close"
                  onClick={() => onClose(tab.id)}
                  className="outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 text-muted-foreground hover:bg-accent flex size-11 shrink-0 items-center justify-center rounded-md"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        <button
          type="button"
          data-testid="preview-tab-switcher-new"
          disabled={newTabBlockedReason !== null}
          title={newTabBlockedReason ?? undefined}
          onClick={() => {
            onNew();
            setOpen(false);
          }}
          className="hover:bg-accent mt-1 flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-sm disabled:opacity-40"
        >
          <Plus aria-hidden="true" className="size-4" />
          New tab
        </button>
        {newTabBlockedReason !== null ? (
          <p className="text-muted-foreground px-2 pt-1 text-xs">{newTabBlockedReason}</p>
        ) : null}
      </Popover>
    </div>
  );
}

/**
 * One arrow or the reload control: a pictogram that moves the user, so `tone="nav"`.
 *
 * The wrapper stays because the title is not the label: an enabled arrow explains where it
 * goes ("Back to the previous page in this build") while a disabled one explains why it cannot
 * ("No earlier page in this build to go back to"). That difference is the honesty rule the
 * whole bar is built on, so it is passed as `hint`.
 */
function NavButton({
  testId,
  label,
  title,
  disabled,
  onClick,
  children,
}: {
  testId: string;
  label: string;
  title: string;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <IconButton
      testId={testId}
      label={label}
      hint={title}
      tone="nav"
      disabled={disabled ?? false}
      onClick={onClick}
      // A disabled arrow must look disabled, not merely be unclickable: the whole point of
      // the two arrows here is that the user can see there is no history yet.
      className="text-foreground/80 hover:bg-accent hover:text-foreground disabled:text-muted-foreground/50"
    >
      {children}
    </IconButton>
  );
}

export interface PreviewBrowserBarProps {
  /** The URL shown in the address bar. Empty when nothing is loaded. */
  address: string;
  /** The frame's origin, when the caller knows it; the address bar shows the path otherwise. */
  origin?: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  /** True while there is no document to re-navigate (nothing published). */
  reloadDisabled?: boolean;
  /**
   * What the Reload arrow will do, in the caller's words.
   *
   * A prod preview reloads a published build; a dev preview runs the project's own server (or
   * attaches to one already answering) and shows what it serves. One arrow, two meanings, so
   * the sentence comes from whoever knows which preview this is.
   */
  reloadTitle?: string;
  /**
   * Called with what the user typed, on Enter.
   *
   * Absent means the bar cannot be typed into: a caller with no way to act on an address gets a
   * read-only field rather than a field whose Enter key does nothing.
   */
  onNavigate?: (address: string) => void;
  /**
   * The document is loading (PRD 07 §6.1): a progress line runs under the bar and, when the caller
   * can stop it, a Stop button stands beside Reload.
   */
  loading?: boolean;
  onStop?: () => void;
  /** Copy the address. Absent (or nothing loaded) hides the button. */
  onCopyUrl?: () => void;
  /** Right-hand controls, e.g. "New tab" and fullscreen. */
  children?: ReactNode;
}

/**
 * Back, forward, reload, and the address.
 *
 * The three arrows are where the honesty lives. Back and forward are `disabled` from the pane's
 * own history (`preview-browser.ts`), and reload is disabled only when there is no document at
 * all \u2014 a browser with an empty tab cannot reload one either.
 */
export function PreviewBrowserBar({
  address,
  origin = null,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onReload,
  reloadDisabled = false,
  reloadTitle,
  onNavigate,
  loading = false,
  onStop,
  onCopyUrl,
  children,
}: PreviewBrowserBarProps): ReactNode {
  const empty = address.length === 0;
  const editable = onNavigate !== undefined;

  // The draft is what the user is typing; it follows the frame's address whenever the user is
  // not in the field, so an SPA's pushState still moves the bar under their eyes.
  const [draft, setDraft] = useState(address);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(address);
  }, [address, editing]);

  // "Copied" for a moment after a copy, on the button itself rather than as a toast over the page.
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <div className="relative border-b">
      <div
        data-testid="preview-browser-bar"
        className="bg-muted/40 flex items-center gap-1 px-1 py-0.5"
      >
        <NavButton
          testId="preview-back"
          label="Back"
          title={canGoBack ? "Back to the previous page in this build" : "No earlier page in this build to go back to"}
          disabled={!canGoBack}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
        </NavButton>

        <NavButton
          testId="preview-forward"
          label="Forward"
          title={canGoForward ? "Forward to the next page in this build" : "Nothing to go forward to"}
          disabled={!canGoForward}
          onClick={onForward}
        >
          <ArrowRight aria-hidden="true" className="size-4" />
        </NavButton>

        <NavButton
          testId="preview-reload"
          label="Reload"
          title={
            reloadDisabled
              ? "Publish a build before reloading it"
              : (reloadTitle ?? "Load this URL again from the published build")
          }
          disabled={reloadDisabled}
          onClick={onReload}
        >
          <RotateCw aria-hidden="true" className="size-3.5" />
        </NavButton>

        {loading && onStop !== undefined ? (
          <NavButton
            testId="preview-stop"
            label="Stop"
            title="Stop loading this page"
            onClick={onStop}
          >
            <X aria-hidden="true" className="size-4" />
          </NavButton>
        ) : null}

        {/* A pill, like every browser's omnibox, so it reads as an address rather than a field the
            user is expected to fill in. It is a real input now: `localhost:1234/app` is an address
            the preview can be pointed at, and `/about` stays on the page on screen. What is typed is
            a draft until Enter — see `preview-address.ts` for what each answer means. */}
        <div
          data-testid="preview-address-pill"
          className={cn(
            "bg-background mx-0.5 flex h-6 min-w-0 flex-1 items-center gap-1 rounded-full border px-1.5 max-lg:h-11 max-lg:px-3",
            empty && "text-muted-foreground",
          )}
        >
          <Lock aria-hidden="true" className="text-muted-foreground/70 size-3 shrink-0" />
          {origin !== null ? (
            <span
              data-testid="preview-address-origin"
              // An origin plus a path does not fit in a 390 px omnibox; the path is the part that
              // changes, so the origin is the part that goes.
              // It yields to the input: in a narrow pane (desktop with the inspector open) a fixed
              // origin squeezed the field to zero width, so nothing could be typed.
              className="text-muted-foreground hidden max-w-[45%] min-w-0 shrink truncate font-mono text-[11px] sm:inline max-lg:text-xs"
            >
              {origin}
            </span>
          ) : null}
          <input
            data-testid="preview-address"
            aria-label="Preview address"
            aria-readonly={editable ? "false" : "true"}
            readOnly={!editable}
            value={draft}
            placeholder="Nothing loaded yet"
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              onNavigate?.(draft);
            }}
            // 16 px below `lg` and on a coarse pointer: the address is typed into, and iOS zooms
            // the whole app into any field with smaller text. `self-stretch` makes the whole pill
            // height (44 px on a phone) the field's own hit area.
            className="min-w-16 flex-1 self-stretch bg-transparent font-mono text-[11.5px] outline-none max-lg:text-base pointer-coarse:text-base"
          />
          {onCopyUrl !== undefined && !empty ? (
            <button
              type="button"
              data-testid="preview-copy-url"
              aria-label={copied ? "Address copied" : "Copy the address"}
              title={copied ? "Copied" : "Copy the address"}
              onClick={() => {
                onCopyUrl();
                setCopied(true);
              }}
              className="outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 text-muted-foreground hover:text-foreground -mr-0.5 flex size-5 shrink-0 items-center justify-center rounded-full max-lg:size-9 pointer-coarse:size-9"
            >
              {copied ? <Check aria-hidden="true" className="size-3" /> : <Copy aria-hidden="true" className="size-3" />}
            </button>
          ) : null}
        </div>

        {children}
      </div>
      {/* An indeterminate line, because a frame cannot report its progress: it says "not done"
          until the document's load event (or Stop), and never a percentage nobody measured. */}
      <div
        data-testid="preview-loading-bar"
        data-loading={loading ? "true" : "false"}
        aria-hidden="true"
        className={cn("bg-primary/70 pointer-events-none absolute inset-x-0 -bottom-px h-0.5 animate-pulse", !loading && "invisible")}
      />
    </div>
  );
}

/**
 * The custom size, as a bubble with two fields.
 *
 * A popover and not a fourth segment of the control: the three presets are one press each and
 * these are typed, and a pair of text inputs sitting permanently in a 29 px toolbar would double
 * the row's height to serve the one user in ten who wants a size of their own.
 *
 * The honesty rule is not suspended because the size is the user's: the bubble repeats
 * `viewportLimit`'s sentence, because `1180 × 740` is exactly as much of a device claim as
 * `834 × 1112` is, and a size the user *chose* does not make the frame a phone.
 *
 * Typed text is a draft until the form is submitted (Enter or Apply) — see
 * `customSizeProblem` for why an unusable field must not silently keep an old frame size.
 */
function CustomViewportButton({
  viewport,
  custom,
  onApply,
}: {
  viewport: ViewportPreset;
  custom: CustomSize;
  onApply: ((size: CustomSize) => void) | undefined;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(String(custom.width));
  const [height, setHeight] = useState(String(custom.height));

  // Seeded on the way in, and only then. An effect on `custom` would re-seed the fields the
  // moment the applied size changed, which is every keystroke away from undoing itself; seeding
  // on open keeps a half-typed draft alive until the surface is closed, and what the next open
  // starts from is the size the user last *applied*, not the draft they abandoned.
  const toggle = (): void => {
    setOpen((value) => {
      if (!value) {
        setWidth(String(custom.width));
        setHeight(String(custom.height));
      }
      return !value;
    });
  };

  const selected = viewport.name === "custom";
  const problem = customSizeProblem(width, height);
  const disabled = onApply === undefined || problem !== null;

  const apply = (): void => {
    const size = parseCustomSize(width, height);
    if (size === null) return;
    onApply?.(size);
  };

  return (
    <>
      <div ref={anchor} className="relative inline-flex">
        <IconButton
          testId="preview-viewport-custom"
          label="Custom size"
          // A native title, unlike the three presets: this button has no bubble of its own to
          // describe, and a pictogram with no words at all is a riddle. The surface it opens
          // carries the disclosure and the range.
          hint="Set the width and height yourself"
          tone="nav"
          aria-pressed={selected}
          aria-expanded={open}
          aria-controls="preview-viewport-custom-popover"
          data-selected={selected ? "true" : "false"}
          onClick={toggle}
          className={cn(
            "rounded-none rounded-r-md border-l",
            selected ? "bg-primary/10 text-foreground" : "text-muted-foreground",
          )}
        >
          <RectangleHorizontal aria-hidden="true" className="size-3.5" />
        </IconButton>
      </div>
      <Popover
        id="preview-viewport-custom-popover"
        title="Custom size"
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        className="right-auto left-0 w-[min(15rem,calc(100vw-1.5rem))]"
      >
        <form
          data-testid="preview-viewport-custom-form"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
          className="flex flex-col gap-1.5"
        >
          <div className="flex items-end gap-1.5">
            <label className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-muted-foreground text-[9.5px] font-semibold tracking-[0.12em] uppercase">
                Width
              </span>
              <Input
                data-testid="preview-viewport-custom-width"
                inputMode="numeric"
                value={width}
                onChange={(event) => setWidth(event.target.value)}
                spellCheck={false}
                aria-invalid={problem !== null}
                className="h-7 font-mono text-[12px] tabular-nums"
              />
            </label>
            <span aria-hidden="true" className="text-muted-foreground pb-1.5 font-mono text-[12px]">
              ×
            </span>
            <label className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-muted-foreground text-[9.5px] font-semibold tracking-[0.12em] uppercase">
                Height
              </span>
              <Input
                data-testid="preview-viewport-custom-height"
                inputMode="numeric"
                value={height}
                onChange={(event) => setHeight(event.target.value)}
                spellCheck={false}
                aria-invalid={problem !== null}
                className="h-7 font-mono text-[12px] tabular-nums"
              />
            </label>
          </div>
          <button
            type="submit"
            data-testid="preview-viewport-custom-apply"
            disabled={disabled}
            className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 rounded-md text-[11px] font-semibold disabled:opacity-40"
          >
            Apply
          </button>
          {/* The same sentence the three presets carry, and the range, because it is the one
              thing a typed number gets wrong that a preset cannot. */}
          <p
            data-testid="preview-viewport-custom-note"
            className="text-muted-foreground text-[10.5px] leading-snug"
          >
            {problem ??
              `${String(MIN_VIEWPORT_SIDE)}–${String(MAX_VIEWPORT_SIDE)} CSS px. Sizes the frame only — no touch events or device pixel ratio.`}
          </p>
        </form>
      </Popover>
    </>
  );
}

export interface PreviewDeviceToolbarProps {
  /** The preset that is sizing the frame. */
  viewport: ViewportPreset;
  /** Absent when the caller has no viewport state: the buttons then render unpressable. */
  onChange?: (name: ViewportName) => void;
  /**
   * The size the custom fields open at, and the size the pressed custom button stands for.
   *
   * Defaulted rather than required so a caller that has not wired the custom control yet — a
   * static render — still draws the row, with the fields showing the size they would apply.
   */
  custom?: CustomSize;
  /**
   * Apply a typed size: the caller stores it *and* selects `custom`. Absent leaves the fields and
   * Apply disabled, which is the same honesty the three presets keep when `onChange` is absent:
   * an input that cannot change anything is not offered as one.
   */
  onApplyCustom?: (size: CustomSize) => void;
  /**
   * The factor the frame is drawn at when the preset is wider than the pane. `1` (the default)
   * means "not scaled", and the tooltip says nothing extra.
   */
  zoom?: number;
  /**
   * Extra controls for this row, when the pane has them: install & build, cancel, fullscreen.
   * They sit beside the three width buttons on request, so the row that decides what the frame
   * shows is also the row that makes a build to show.
   */
  actions?: ReactNode;
}

/**
 * The pictogram a preset button paints.
 *
 * A function with a fallback rather than a `Record<ViewportName, …>`: `custom` is a name whose
 * button is the popover above, so it has no pictogram in this row, and a lookup table would have
 * to invent one to be exhaustive.
 */
function PresetIcon({ name }: { name: ViewportName }): ReactNode {
  if (name === "tablet") return <Tablet aria-hidden="true" className="size-3.5" />;
  if (name === "mobile") return <Smartphone aria-hidden="true" className="size-3.5" />;
  return <Monitor aria-hidden="true" className="size-3.5" />;
}

/**
 * What the bubble over one preset button says: the preset's name, the exact size it applies, and
 * the limit of that claim.
 *
 * Three lines and a caption, because each answers a different question. The name is what the
 * user is choosing (*tablet*), the number is what they get (`834 × 1112`), and the caption is
 * what they must not conclude from the number (a frame, not a device). The preset that fills the
 * pane says so in words instead, since it has no size to be exact about.
 */
function ViewportHint({ preset, zoom }: { preset: ViewportPreset; zoom: number }): ReactNode {
  const size = viewportSize(preset);

  return (
    <>
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-muted-foreground text-[9.5px] font-semibold tracking-[0.14em] uppercase">
          {preset.label}
        </span>
        {/* The unit rides on the same line as the label so the number below is bare: a mono
            `390 × 844` with `CSS px` glued to it is read as one token. */}
        <span className="text-muted-foreground/70 text-[9px] font-medium tracking-[0.1em] uppercase">
          {size === null ? "pane" : "CSS px"}
        </span>
      </span>
      <span
        data-testid={`preview-viewport-size-${preset.name}`}
        className="text-foreground mt-1 block font-mono text-[13px] leading-none font-medium tabular-nums"
      >
        {size ?? "Fills the pane"}
      </span>
      <span className="text-muted-foreground mt-1.5 block text-[10.5px] leading-snug">
        {viewportLimit(preset)}
      </span>
      {zoom < 1 ? (
        // The frame is narrower than the number above says it is, so the bubble admits it:
        // `834 × 1112` printed over a frame drawn at 45 % would be the lie this row exists to
        // avoid. Only the *pressed* preset can be scaled, which is why the caller passes `zoom`
        // for that one and `1` for the others.
        <span className="text-muted-foreground mt-1 block text-[10.5px] leading-snug">
          {`Drawn at ${String(Math.round(zoom * 100))} % to fit this pane.`}
        </span>
      ) : null}
    </>
  );
}

/**
 * Desktop / tablet / mobile, as the device toolbar of a devtools pane.
 *
 * `aria-pressed` and not a `<select>`: the three choices are visible at once and the current one
 * has to be readable by a screen reader. The size is the *claim* — exact CSS pixels for a preset,
 * "Fills the pane" for the one that follows the window — and the caption under it is the limit:
 * no touch events, no device pixel ratio. Both are painted in a tooltip rather than in a readout
 * of their own, so a dense row stays three buttons wide; the bubble is `aria-describedby` on the
 * button, so the same sentence reaches a screen reader on focus without being on screen.
 */
export function PreviewDeviceToolbar({
  viewport,
  onChange,
  custom = DEFAULT_CUSTOM_SIZE,
  onApplyCustom,
  zoom = 1,
  actions,
}: PreviewDeviceToolbarProps): ReactNode {

  return (
    <div
      data-testid="preview-device-toolbar"
      role="group"
      aria-label="Preview device"
      className="bg-muted/20 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 border-b px-1.5 py-0.5"
    >
      <div
        data-testid="preview-viewports"
        role="group"
        aria-label="Preview viewport"
        // No `overflow-hidden` here, and it is not an oversight: a bubble nested inside this
        // row would be clipped by it, so the rounded end is put on the first and last *button*
        // instead. The clipping that was doing that job is now those two radii.
        // Not offered below `lg`: on a phone the pane *is* a phone-width frame, so desktop and
        // tablet would only be the same page shrunk to fit; the pane draws the frame at its own
        // width there (`PreviewPane` ignores the preset) and this row keeps its actions.
        className="border-border bg-background flex items-center rounded-md border max-lg:hidden"
      >
        {VIEWPORTS.map((preset) => {
          const selected = preset.name === viewport.name;
          // Deterministic, and derived from the preset rather than from a `useId`: one toolbar
          // per pane, and a test can name the bubble it means without reading the DOM twice.
          const hintId = `preview-viewport-hint-${preset.name}`;
          return (
            // The anchor is what the pointer hovers and what the bubble is measured against;
            // the button inside it is unchanged. `TOOLTIP_ANCHOR` carries `group/tip`, which is
            // the half of that contract the bubble names.
            <span
              key={preset.name}
              // `[&:first-child>button]`: the segmented control's outer corners, which used to
              // be an `overflow-hidden` on the row. Written against the child button because
              // this span is the row's child, and the radius has to land on the painted box.
              // No right-hand radius on the last span any more: the custom button sits after
              // it and owns that edge.
              className={cn(TOOLTIP_ANCHOR, "[&:first-child>button]:rounded-l-md")}
            >
              <IconButton
                testId={`preview-viewport-${preset.name}`}
                // The pictogram is the monitor, the tablet or the phone; the preset's name is
                // the accessible name, and the size it applies is the description below rather
                // than a native `title` — `hint={null}` is what keeps the browser from drawing
                // a second, greyer tooltip a second later on top of this one.
                label={preset.label}
                hint={null}
                aria-describedby={hintId}
                tone="nav"
                aria-pressed={selected}
                data-selected={selected ? "true" : "false"}
                onClick={onChange === undefined ? undefined : () => onChange(preset.name)}
                className={cn(
                  "rounded-none",
                  selected ? "bg-primary/10 text-foreground" : "text-muted-foreground",
                )}
              >
                <PresetIcon name={preset.name} />
              </IconButton>
              <Tooltip
                id={hintId}
                testId={hintId}
                side="bottom"
                align="start"
                // One width for all three bubbles, so moving along the row does not make the
                // tooltip jump; bounded by the viewport so a 360 px phone cannot clip it.
                className="w-[min(13.5rem,calc(100vw-1.5rem))]"
              >
                <ViewportHint preset={preset} zoom={selected ? zoom : 1} />
              </Tooltip>
            </span>
          );
        })}
        {/* The fourth way to size the frame, and the only one that is typed. It lives inside
            this group so the four read as one control: the row decides what the frame is, and
            "custom" is a choice like the other three, not a settings page. */}
        <CustomViewportButton viewport={viewport} custom={custom} onApply={onApplyCustom} />
      </div>

      {/* The row used to carry two more spans — the current width ("full width" for the preset
          that follows the window, "390 × 844" for the others) and the note from `describeViewport`
          — and the second one became the tooltips above. Nothing is lost: the pressed preset is
          still the one with `aria-pressed="true"`, and its size is a hover away. */}
      {actions}
    </div>
  );
}
