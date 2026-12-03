/**
 * The application shell: sidebar on the left, one surface on the right.
 *
 * The shell owns *layout*, not facts. Every surface arrives as an already-rendered node,
 * because its state belongs to App and its hooks; what the shell adds is the frame around
 * them — which surface is on screen and where the one sidebar is presented.
 *
 * Surfaces stay mounted and the CSS picks the visible one (`globals.css`, keyed on
 * `data-surface`), which is what makes "navigate without losing state" true by
 * construction: the workspace's chat, terminal and build are the same mounted elements
 * before and after a visit to Projects, Settings or System Status.
 *
 * Navigation is the sidebar's alone (`app-sidebar.tsx`): the desktop column from `lg` up,
 * and below `lg` the same component in a start-side sheet. The header's toggle opens that
 * sheet; inside the workspace (whose phone layout hides this header) the workspace's own
 * floating toggle opens the very same sheet, through `sidebarSheetOpen`. There is no
 * switcher strip and no header shortcut — every destination is listed once, in the sidebar.
 */

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { TOUCH_TARGET_ICON } from "@/ui/touch";
import type { SurfaceKind } from "@/ui/surface";
import { cn } from "@/lib/utils";
import { useAppHeight, useSoftKeyboardOpen } from "@/ui/use-app-height";
import { Sheet } from "@/ui/components/sheet";

export interface AppShellProps {
  /** The surface on screen. All of them stay mounted regardless. */
  surface: SurfaceKind;
  /** Navigate to a surface (closing Settings returns to the last one through this). */
  onNavigate: (surface: SurfaceKind) => void;
  /**
   * The one sidebar, rendered per presentation: `rail` is the desktop column, `sheet` the
   * start-side sheet below `lg`, whose rows call `close` before they act.
   */
  sidebar?: (presentation: "rail" | "sheet", close: () => void) => ReactNode;
  /**
   * Whether the sidebar sheet is open, when the caller owns that state (so the workspace's
   * floating toggle opens the same sheet as this header's). Uncontrolled when omitted.
   */
  sidebarSheetOpen?: boolean;
  onSidebarSheetOpenChange?: (open: boolean) => void;
  landing: ReactNode;
  projects: ReactNode;
  workspace: ReactNode;
  settings: ReactNode;
  /** The Connectors surface. Optional so a shell without a connector service still renders. */
  connectors?: ReactNode;
}

export function AppShell({
  surface,
  onNavigate,
  sidebar,
  sidebarSheetOpen,
  onSidebarSheetOpenChange,
  landing,
  projects,
  workspace,
  settings,
  connectors,
}: AppShellProps): ReactNode {
  const [settingsOpen, setSettingsOpen] = useState(surface === "settings");
  const [ownSheetOpen, setOwnSheetOpen] = useState(false);
  const sheetOpen = sidebarSheetOpen ?? ownSheetOpen;
  const setSheetOpen = (open: boolean): void => {
    if (sidebarSheetOpen === undefined) setOwnSheetOpen(open);
    onSidebarSheetOpenChange?.(open);
  };
  const lastSurface = useRef<SurfaceKind>(surface === "settings" ? "workspace" : surface);
  useEffect(() => {
    if (surface === "settings") setSettingsOpen(true);
    else lastSurface.current = surface;
  }, [surface]);
  const closeSettings = () => {
    setSettingsOpen(false);
    if (surface === "settings") onNavigate(lastSurface.current);
  };
  // Whether a phone's keyboard is up, for the stylesheet (`globals.css`, `[data-keyboard]`).
  const keyboardOpen = useSoftKeyboardOpen(useAppHeight());
  const frame = useRef<HTMLDivElement>(null);
  useTopChromeVariable(frame);
  return (
    <div
      ref={frame}
      data-surface={surface}
      data-keyboard={keyboardOpen ? "true" : "false"}
      data-testid="app-frame"
      className="flex min-h-0 w-full"
      style={{ height: "100%" }}
    >
      {/* The desktop column; below `lg` the same sidebar is the sheet the toggles open. */}
      {sidebar !== undefined ? <div className="hidden lg:flex">{sidebar("rail", noop)}</div> : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-clip">
        {/* `data-shell-chrome`: the workspace has its own header on a phone, so this bar steps
            aside there (`globals.css`) — one header bar, not two stacked.
            `data-top-chrome`: measured for the toast stack's offset (`useTopChromeVariable`). */}
        <header
          data-shell-chrome=""
          data-top-chrome=""
          className="flex min-h-12 shrink-0 items-center border-b px-3 pt-[var(--safe-top)]"
        >
          <div className="flex items-center gap-1">
            {/* The sidebar toggle below `lg` (the desktop has the column itself). */}
            {sidebar !== undefined ? (
              <span className="inline-flex lg:hidden">
                <button
                  type="button"
                  data-testid="shell-sidebar-toggle"
                  aria-label="Toggle sidebar"
                  title="Show the sidebar"
                  aria-haspopup="dialog"
                  aria-expanded={sheetOpen}
                  // Opens only: while the sheet is up its backdrop covers this button, and a
                  // press there already dismisses it.
                  onClick={() => setSheetOpen(true)}
                  className={cn(TOUCH_TARGET_ICON, "rounded-md text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring")}
                >
                  {sheetOpen ? <PanelLeftClose aria-hidden="true" className="size-4" /> : <PanelLeftOpen aria-hidden="true" className="size-4" />}
                </button>
              </span>
            ) : null}
            <a href="/" aria-label="Larpable home" className="inline-flex items-center font-semibold tracking-tight max-lg:min-h-11 max-lg:px-1">Larpable</a>
          </div>
        </header>
        {/*
         * The panes. `data-surface-pane` names each one; the stylesheet shows the pane the
         * shell's `data-surface` names and hides the others.
         */}
        <div data-surface-pane="landing" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {landing}
        </div>
        <div data-surface-pane="projects" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {projects}
        </div>
        <div data-surface-pane="workspace" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {workspace}
        </div>
        {connectors !== undefined ? (
          <div data-surface-pane="connectors" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {connectors}
          </div>
        ) : null}
        {/* Settings is rendered only in the sheet below; keep its pane marker for surface styling. */}
        <div data-surface-pane="settings" className="hidden" />
      </div>
      {/* No `anchorRef` on either sheet: the sidebar sheet opens from two toggles (this
          header's and the workspace's) and Settings from several places, so focus returns to
          whichever control held it when the sheet opened — the modal layer's invoker rule. */}
      {sidebar !== undefined ? (
        <Sheet title="Menu" side="start" open={sheetOpen} onClose={() => setSheetOpen(false)}>
          {sidebar("sheet", () => setSheetOpen(false))}
        </Sheet>
      ) : null}
      <Sheet title="Settings" open={settingsOpen} onClose={closeSettings}>{settings}</Sheet>
    </div>
  );
}

const noop = (): void => undefined;

/**
 * Publishes `--top-chrome` on the root element: the bottom edge, in CSS px, of the lowest
 * visible top bar (the shell header or the workspace header — whichever the surface shows).
 * The phone's toast stack sits just below it (`globals.css`), so a toast never covers the
 * controls that navigate the app.
 */
function useTopChromeVariable(frame: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = frame.current;
    if (element === null || typeof ResizeObserver === "undefined") return undefined;
    const root = document.documentElement;
    const bars = Array.from(element.querySelectorAll<HTMLElement>("[data-top-chrome]"));
    const measure = (): void => {
      let bottom = 0;
      for (const bar of bars) {
        const rect = bar.getBoundingClientRect();
        if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
      }
      root.style.setProperty("--top-chrome", `${String(Math.round(bottom))}px`);
    };
    const observer = new ResizeObserver(measure);
    for (const bar of bars) observer.observe(bar, { box: "border-box" });
    measure();
    return () => {
      observer.disconnect();
      root.style.removeProperty("--top-chrome");
    };
  }, [frame]);
}
