/**
 * The application shell: sidebar on the left, one surface on the right.
 *
 * The shell owns *layout*, not facts. Every surface arrives as an already-rendered node,
 * because its state belongs to App and its hooks; what the shell adds is the frame around
 * them — which surface is on screen, how the sidebar is sized, and the phone's surface
 * switcher.
 *
 * Surfaces stay mounted and the CSS picks the visible one (`globals.css`, keyed on
 * `data-surface`), which is what makes "navigate without losing state" true by
 * construction: the workspace's chat, terminal and build are the same mounted elements
 * before and after a visit to Projects, Settings or System Status.
 *
 * The phone's switcher carries the three surfaces a thumb navigates between — Home,
 * Projects and Workspace. Settings, the command palette and Login live in the sidebar — the
 * desktop column, or on a phone the sheet the header's sidebar toggle opens (and, inside the
 * workspace, its own drawer);
 * System Status is deliberately *not* a switcher tab: it is a diagnostic destination reached
 * from the workspace's status chip, the Settings link or the command palette, exactly where
 * the IA remediation places its entry points. Inside
 * the workspace surface, the phone navigates further with the workspace's own bottom
 * navigation and drawer (`workspace-nav.tsx`, `workspace-drawer.tsx`).
 */

import { FolderKanban, LayoutDashboard, PanelLeftClose, PanelLeftOpen, Plug } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { AppSidebar } from "@/ui/app-sidebar";
import { TOUCH_TARGET_BLOCK, TOUCH_TARGET_ICON } from "@/ui/touch";
import { SURFACE_LABEL, type SurfaceKind } from "@/ui/surface";
import { cn } from "@/lib/utils";
import { useAppHeight, useSoftKeyboardOpen } from "@/ui/use-app-height";
import { Sheet } from "@/ui/components/sheet";

export interface AppShellProps {
  /** The surface on screen. All of them stay mounted regardless. */
  surface: SurfaceKind;
  /** Navigate to a surface — the sidebar's and the phone switcher's shared verb. */
  onNavigate: (surface: SurfaceKind) => void;
  /** The sidebar's inputs, passed through to `AppSidebar`. */
  sidebar: ReactNode;
  landing: ReactNode;
  projects: ReactNode;
  workspace: ReactNode;
  settings: ReactNode;
  /** The Connectors surface. Optional so a shell without a connector service still renders. */
  connectors?: ReactNode;
  /**
   * The sidebar for a phone or tablet, where the desktop column is hidden: rendered inside a
   * start-side sheet that the header's sidebar toggle opens (below `lg` only). A function of
   * the sheet's close so every row can close it before it acts. Settings, the command
   * palette and Login live in the sidebar, not the header, so without this a phone outside
   * the workspace would have no way to Settings.
   */
  phoneSidebar?: (close: () => void) => ReactNode;
}

export function AppShell({
  surface,
  onNavigate,
  sidebar,
  landing,
  projects,
  workspace,
  settings,
  connectors,
  phoneSidebar,
}: AppShellProps): ReactNode {
  const [settingsOpen, setSettingsOpen] = useState(surface === "settings");
  const [phoneSidebarOpen, setPhoneSidebarOpen] = useState(false);
  const phoneSidebarTrigger = useRef<HTMLSpanElement>(null);
  const lastSurface = useRef<SurfaceKind>(surface === "settings" ? "workspace" : surface);
  useEffect(() => {
    if (surface === "settings") setSettingsOpen(true);
    else lastSurface.current = surface;
  }, [surface]);
  const navigate = (next: SurfaceKind) => next === "settings" ? setSettingsOpen(true) : onNavigate(next);
  const closeSettings = () => {
    setSettingsOpen(false);
    if (surface === "settings") onNavigate(lastSurface.current);
  };
  // While a phone's keyboard is up the switcher steps aside so the field keeps the room
  // (`globals.css`, `[data-keyboard]`).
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
      {/* The sidebar is a desktop affordance; a phone uses the switcher strip below. */}
      <div className="hidden lg:flex">{sidebar}</div>

      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-clip"
      >
        {/* `data-shell-chrome`: the workspace has its own header on a phone, so this bar and the
            switcher step aside there (`globals.css`) — one header bar, not three stacked.
            `data-top-chrome`: measured for the toast stack's offset (`useTopChromeVariable`). */}
        <header data-shell-chrome="" data-top-chrome="" className="flex min-h-12 shrink-0 items-center justify-between border-b px-3 pt-[var(--safe-top)]">
          <div className="flex items-center gap-1">
            {/* The sidebar toggle below `lg` (the desktop has the column itself). Settings,
                the palette and Login moved out of this header into the sidebar. */}
            {phoneSidebar !== undefined ? (
              <span ref={phoneSidebarTrigger} className="inline-flex lg:hidden">
                <button
                  type="button"
                  data-testid="shell-sidebar-toggle"
                  aria-label="Toggle sidebar"
                  title="Show the sidebar"
                  aria-haspopup="dialog"
                  aria-expanded={phoneSidebarOpen}
                  onClick={() => setPhoneSidebarOpen(true)}
                  className={cn(TOUCH_TARGET_ICON, "rounded-md text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring")}
                >
                  {phoneSidebarOpen ? <PanelLeftClose aria-hidden="true" className="size-4" /> : <PanelLeftOpen aria-hidden="true" className="size-4" />}
                </button>
              </span>
            ) : null}
            <a href="/" aria-label="Larpable home" className="inline-flex items-center font-semibold tracking-tight max-lg:min-h-11 max-lg:px-1">Larpable</a>
          </div>
          <div className="flex items-center gap-1">
            {/* A phone has no sidebar, and the switcher strip keeps to the thumb's two
                destinations, so Connectors gets a header icon below `lg`. */}
            {connectors !== undefined ? (
              <button
                type="button"
                data-testid="header-connectors"
                aria-label={SURFACE_LABEL.connectors}
                aria-current={surface === "connectors" ? "page" : undefined}
                onClick={() => onNavigate("connectors")}
                className={cn(TOUCH_TARGET_ICON, "rounded-md text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring lg:hidden", surface === "connectors" && "bg-muted text-foreground")}
              >
                <Plug aria-hidden="true" className="size-4" />
              </button>
            ) : null}
          </div>
        </header>
        <SurfaceSwitcher surface={surface} onNavigate={navigate} />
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
      {phoneSidebar !== undefined ? (
        <Sheet title="Menu" side="start" open={phoneSidebarOpen} onClose={() => setPhoneSidebarOpen(false)} anchorRef={phoneSidebarTrigger}>
          {phoneSidebar(() => setPhoneSidebarOpen(false))}
        </Sheet>
      ) : null}
      {/* No `anchorRef`: Settings opens from several places (the sidebar's nav item, the
          workspace drawer's row, the phone sidebar, the palette), so focus returns to
          whichever control held it when the sheet opened — the modal layer's invoker rule. */}
      <Sheet title="Settings" open={settingsOpen} onClose={closeSettings}>{settings}</Sheet>
    </div>
  );
}

/**
 * The phone's surface switcher: Projects, Workspace.
 *
 * The same pressed-button pattern the stage switcher uses (`stage-switcher.tsx`) — a tab
 * list would promise panels that exist only while selected, and here all the surfaces are
 * always alive. Hidden from `lg` up, where the sidebar takes over.
 */
export function SurfaceSwitcher({
  surface,
  onNavigate,
}: {
  surface: SurfaceKind;
  onNavigate: (surface: SurfaceKind) => void;
}): ReactNode {
  const items: { kind: SurfaceKind; label: string; icon: ReactNode }[] = [
    { kind: "projects", label: SURFACE_LABEL.projects, icon: <FolderKanban aria-hidden="true" /> },
    { kind: "workspace", label: SURFACE_LABEL.workspace, icon: <LayoutDashboard aria-hidden="true" /> },
  ];
  return (
    <div
      data-testid="surface-switcher"
      data-shell-chrome=""
      data-top-chrome=""
      role="group"
      aria-label="Which surface to show"
      // Above the panes (`relative z-10`): each tab's invisible hit margin (`tap-target`'s
      // ::after) extends 4 px past its box, and the pane container below is painted later —
      // without the elevation the pane's own boxes would win those 2–4 px and the tab's
      // inflated target would be dispatch-short at its bottom edge (found by
      // `scripts/touch-dispatch-evidence.ts`, which probes where presses actually land).
      className="bg-card/60 relative z-10 flex items-stretch gap-0.5 border-b p-0.5 pt-[max(0.35rem,var(--safe-top))] lg:hidden"
    >
      {items.map((item) => {
        const selected = item.kind === surface;
        return (
          <button
            key={item.kind}
            type="button"
            data-testid={`surface-tab-${item.kind}`}
            data-selected={selected ? "true" : "false"}
            aria-pressed={selected}
            onClick={() => onNavigate(item.kind)}
            className={cn(
              TOUCH_TARGET_BLOCK,
              "flex min-h-9 flex-1 items-center justify-center gap-1 rounded-md px-1 text-[12px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4 [&_svg]:shrink-0",
              selected
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            {item.icon}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Publishes `--top-chrome` on the root element: the bottom edge, in CSS px, of the lowest
 * visible top bar (the shell header, the switcher, the workspace header — whichever the
 * surface shows). The phone's toast stack sits just below it (`globals.css`), so a toast never
 * covers the controls that navigate the app, however many bars the current surface has.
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
