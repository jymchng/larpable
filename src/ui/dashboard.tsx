import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Cog, Ellipsis, GripVertical, Menu, Moon, RotateCcw, Sun, Terminal, TriangleAlert } from "lucide-react";

import type { ProjectMetadata } from "@/projects/store";
import type { EnvironmentSnapshot } from "@/env/status";
import { describeEnvironment } from "@/env/status";
import type { SupportReport } from "@/env/support";
import { StatusDot, type StatusTone } from "@/ui/components/status-dot";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Popover } from "@/ui/components/popover";
import { Sheet } from "@/ui/components/sheet";
import { MIN_SPLIT, clampSplit, splitAfterKey, splitFromPointer } from "@/ui/split";
import { DEFAULT_STAGE, type PaneStage } from "@/ui/stage";
import { WorkspaceBottomNav } from "@/ui/workspace-nav";
import { WorkspaceDrawer } from "@/ui/workspace-drawer";
import { ToolsBackBar, ToolsMenu } from "@/ui/tools-menu";
import { ProjectSelector } from "@/ui/project-selector";
import type { InspectorTabKind } from "@/ui/preferences";
import { useAppHeight } from "@/ui/use-app-height";
import { cn } from "@/lib/utils";

export interface DashboardProps {
  version: string;
  support: SupportReport;
  environment: EnvironmentSnapshot;
  /**
   * The workspace's compact status chip: machine state while the machine is in motion,
   * the overall verdict once it has settled, a press away from System Status either way.
   * Injected, like every other body, so the dashboard renders state without owning it —
   * and so there is exactly one status indicator in the header, not one for the machine
   * plus a second for everything else.
   */
  statusIndicator?: ReactNode;
  /**
   * Open the canonical System Status surface. The debug popover keeps a summary and this
   * link, and nothing more: the full status list is rendered once, on its own page.
   */
  onOpenStatus?: () => void;
  /**
   * Open Settings (the cog's whole job now). The cog no longer renders its own copy of
   * the provider and preview forms beside it: one settings destination, one form.
   */
  onOpenSettings?: () => void;
  /**
   * The agent conversation. Injected for the same reason as the boot card: the dashboard
   * renders a transcript without owning a provider, a session or a guest.
   */
  chat?: ReactNode;
  /**
   * The guest terminal. Injected for the same reason as the boot card: the dashboard
   * renders it without knowing there is a Linux machine behind it.
   */
  terminal?: ReactNode;
  /**
   * The preview pane. Injected for the same reason again: the dashboard shows whatever
   * state the container derived (no build, building, ready, failed) without owning a
   * guest connection or a service worker.
   */
  preview?: ReactNode;
  /** The starting split, in percent. A prop so a test can render a non-default layout. */
  initialSplit?: number;
  /**
   * A split to apply when it changes — the layout presets write the preset's chat basis
   * here. While it stays undefined the dashboard owns the split alone, so dragging still
   * works and a preset only moves the handle when the user asks for one.
   */
  splitOverride?: number;
  /**
   * The inspector column (files, changes). Injected whenever the caller can render one —
   * it stays mounted on a phone too, where the Files and Tools stages show it — and its
   * desktop visibility is `inspectorVisible`, from the shell's preferences. Keeping it
   * mounted while hidden is the same rule the surfaces follow: a hidden pane must not
   * lose its state, only its pixels.
   */
  inspector?: ReactNode;
  /** Whether the inspector column is open on the desktop layout. */
  inspectorVisible?: boolean;
  /** A control that toggles the inspector, rendered beside the settings cog. */
  inspectorButton?: ReactNode;
  /**
   * The workspace's bottom panel (build output), below the two panes. Same mounting rule
   * as the inspector: present whenever the caller has one, visible per
   * `bottomPanelVisible` on the desktop and on the phone's Tools stage's build view.
   */
  bottomPanel?: ReactNode;
  /** Whether the bottom panel is open on the desktop layout. */
  bottomPanelVisible?: boolean;
  /**
   * The pane a phone opens on. A prop (and a `?pane=` link) so the layout is a pure function of
   * its inputs: the navigation's state lives here, but every branch of it can be rendered in a
   * static-markup test.
   */
  initialStage?: PaneStage;
  // -- v0.4: the workspace as a place, not just two panes --------------------------
  /**
   * The projects the selector lists, newest first (the caller's shared sort). The
   * workspace header says which project it is working on and switches without leaving.
   */
  projects?: readonly ProjectMetadata[];
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  projectsBusy?: boolean;
  projectsUnavailable?: boolean;
  onOpenProject?: (id: string) => void;
  /** Start a new project (the landing surface's composer, the one creation flow). */
  onNewProject?: () => void;
  /** The Projects directory — the canonical manager. */
  onOpenProjects?: () => void;
  /** The appearance preference, for the drawer's and overflow sheet's theme rows. */
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
  /**
   * Reload the preview, when there is one to reload. The mobile overflow sheet's row;
   * the desktop's reload lives in the preview pane's own toolbar, where it always has.
   */
  onReloadPreview?: () => void;
  previewAvailable?: boolean;
  /** Whether the preview currently shows a published build (the nav's quiet dot). */
  previewReady?: boolean;
  /**
   * The inspector tab the caller should select — the Tools screen's Changes row and the
   * Files stage both route through it, because the tab is the caller's preference, not
   * the dashboard's state.
   */
  onInspectorTab?: (tab: InspectorTabKind) => void;
  /** How many file changes the run has produced (the Tools screen's count). */
  changesCount?: number;
  /** The build's verdict word for the Tools screen's readout, or null before a build. */
  buildLabel?: string | null;
  /** The overall health verdict, for the Tools screen's System Status row. */
  healthLabel?: string;
  healthTone?: StatusTone;
}

/** What the Tools stage is showing: its launcher menu, or the tool the launcher opened. */
type ToolsView = "menu" | "inspector" | "build";

/**
 * The presentational shell. It takes every value it shows as a prop, so it renders
 * identically in tests (no fetch, no VM) and can never display state the caller
 * did not supply.
 *
 * The split is resizable with a real separator: `role="separator"` with
 * `aria-orientation="vertical"`, arrow keys, Home/End, and a pointer drag. The arithmetic is
 * in `src/ui/split.ts` (clamped to 20-80 %) and the state lives here, because a layout
 * preference is not a fact about the machine and nothing else needs to read it.
 */
export function Dashboard({
  version,
  support,
  environment,
  statusIndicator,
  onOpenStatus,
  onOpenSettings,
  chat,
  terminal,
  preview,
  initialSplit = 50,
  splitOverride,
  inspector,
  inspectorVisible = false,
  inspectorButton,
  bottomPanel,
  bottomPanelVisible = false,
  initialStage = DEFAULT_STAGE,
  projects = [],
  activeProjectId = null,
  activeProjectName = null,
  projectsBusy = false,
  projectsUnavailable = false,
  onOpenProject,
  onNewProject,
  onOpenProjects,
  theme = "dark",
  onToggleTheme,
  onReloadPreview,
  previewAvailable = false,
  previewReady = false,
  onInspectorTab,
  changesCount = 0,
  buildLabel = null,
  healthLabel,
  healthTone = "green",
}: DashboardProps) {
  // The browser report is debugging, not product: it starts closed at every width now that it
  // lives behind the `d` glyph in the header instead of occupying a band above the footer.
  const [debugOpen, setDebugOpen] = useState(false);
  const [split, setSplit] = useState(() => clampSplit(initialSplit));
  // A preset that arrives while the workspace is open moves the handle; the effect runs
  // only when the override *changes*, so a drag afterwards is still the user's.
  useEffect(() => {
    if (splitOverride !== undefined) setSplit(clampSplit(splitOverride));
  }, [splitOverride]);
  // Which pane a phone shows. All panes stay mounted below, so a run keeps streaming while
  // the user looks at the preview; the media query in `globals.css` is what hides the rest.
  const [stage, setStage] = useState<PaneStage>(initialStage);
  // What the Tools stage shows: its launcher, or the tool the launcher opened. The state
  // lives here and survives stage changes (the component is never unmounted), so the
  // user who left Changes to check the preview comes back to Changes.
  const [toolsView, setToolsView] = useState<ToolsView>("menu");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const splitContainer = useRef<HTMLDivElement | null>(null);
  // Anchors for the overlays' focus return: the drawer's hamburger and the ellipsis.
  const menuAnchor = useRef<HTMLDivElement | null>(null);
  const overflowAnchor = useRef<HTMLDivElement | null>(null);
  // The `d` and its popover: the trigger is the anchor for dismissal and for focus returning,
  // while the *surface* hangs off the header (which is `relative`) so it can align to the
  // window's edge instead of to a button that sits 120 px from it.
  const debugAnchor = useRef<HTMLDivElement | null>(null);
  // Publishes `--app-height` (the visual viewport, keyboard included) for the shell to read.
  const visibleHeight = useAppHeight();

  const passed = [
    support.probe.jspi,
    support.probe.crossOriginIsolated,
    support.probe.sharedArrayBuffer,
  ].filter(Boolean).length;

  /**
   * The one stage-changing verb. Navigating to a stage also puts the pane it promises in
   * the right state: Files promises the file tree (not whatever tab was last open), and
   * the Tools stage promises its launcher. Everything else leaves the preferences alone.
   */
  const gotoStage = (next: PaneStage) => {
    if (next === "files") onInspectorTab?.("files");
    if (next === "tools") setToolsView("menu");
    setStage(next);
  };

  const openChanges = () => {
    onInspectorTab?.("changes");
    setToolsView("inspector");
    setStage("tools");
  };

  const openBuild = () => {
    setToolsView("build");
    setStage("tools");
  };

  const startDrag = (event: { preventDefault(): void; clientX: number }) => {
    const element = splitContainer.current;
    if (element === null) return;
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    const move = (pointer: PointerEvent) => {
      setSplit(splitFromPointer(pointer.clientX, rect.left, rect.width));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  return (
    <div
      // `h-dvh` is the stylesheet's answer; a measured visual viewport (which on iOS shrinks
      // when the keyboard opens, and `dvh` often does not) replaces it once there is one.
      style={{ height: visibleHeight === null ? "100dvh" : `${String(visibleHeight)}px` }}
      // The shell's own box, named so the spacing audit (`scripts/spacing-evidence.ts`) can
      // measure the inset between the window edge and the first pane without guessing at a CSS
      // path. It is the one element whose padding *is* the app's outer margin.
      data-testid="app-shell"
      className="bg-background text-foreground flex min-h-0 flex-col overflow-x-clip"
    >
      <header className="relative flex items-center gap-1 border-b px-1.5 pt-[max(0.35rem,var(--safe-top))] pb-1 sm:px-2">
        {/* The hamburger: the drawer's trigger, a phone-only control. The drawer carries
            the full map; the header's other controls are the shortcuts worth the ink. */}
        <div ref={menuAnchor} className="flex items-center lg:hidden">
          <IconButton
            testId="workspace-menu-toggle"
            label="Open the workspace menu"
            hint="Destinations, project and app controls"
            tone="nav"
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
          >
            <Menu aria-hidden="true" />
          </IconButton>
        </div>

        <div className="hidden items-center gap-1.5 lg:flex">
          <span
            aria-hidden="true"
            className="bg-primary size-3.5 rounded-[4px]"
          />
          <span className="text-xs font-semibold tracking-[0.14em] uppercase">Larpable</span>
        </div>

        {/* Which project the workspace is working on — and the way to change it without
            leaving. The chip truncates, so a long project name cannot push the status
            and the overflow off a 320 px bar. */}
        <ProjectSelector
          projects={projects}
          activeProjectId={activeProjectId}
          activeProjectName={activeProjectName}
          busy={projectsBusy}
          unavailable={projectsUnavailable}
          onOpenProject={onOpenProject ?? (() => undefined)}
          onNewProject={onNewProject ?? (() => undefined)}
          onOpenProjects={onOpenProjects ?? (() => undefined)}
        />

        {/*
          The one status indicator. While the machine is in motion it says so (and offers a
          retry on failure); once it has settled it shows the app's overall verdict, and a
          press opens System Status — the page that owns the full report. Nothing else in
          the header repeats a status fact.
        */}
        {statusIndicator}
        {/*
          The machine report is a debugging aid, not a feature of the product: a person who
          wants to write a website should never have to scroll past requirement rows and a
          boot card to find the prompt box. It lives behind a `d` in a circle beside the
          wordmark — the one glyph that means "diagnostics" without spending a word — and
          since the user asked for it to *be* a popover it is a real one: Escape, a press
          outside, focus in on open and focus back to this button are `Popover`'s job, and a
          hand-rolled sheet could only reimplement them. What it shows is a *summary* — the
          environment sentence, the requirements verdict, and the way to the full report —
          because the full report's home is System Status, and a second copy here would be
          the duplication the IA remediation exists to delete. Every width gets it: a phone
          is the *likeliest* place to meet a missing requirement (mobile browsers lag on
          JSPI), so the summary and its retry path stay one press away there too.
        */}
        <div ref={debugAnchor} className="ml-1 flex items-center">
          <IconButton
            testId="diagnostics-toggle"
            // One name in both states: `aria-expanded` says whether it is open, and a name
            // that changes under a screen reader cannot be asked for twice.
            label="Debug: this browser"
            hint="Status summary, requirements, and the full System Status page"
            tone="nav"
            aria-expanded={debugOpen}
            aria-controls={DEBUG_POPOVER_ID}
            onClick={() => setDebugOpen((open) => !open)}
          >
            <DebugGlyph />
          </IconButton>
        </div>
        {/* The tagline is a laptop-luxury sentence: the workspace header's mobile bar has
            a project name and a status to fit, and the panes below say what the product
            does far better than a sentence about it. */}
        <p className="text-muted-foreground hidden text-xs lg:block lg:text-[13px]">
          Websites, built inside a Linux machine in your browser.
        </p>

        {/*
          The popover is a child of the header, not of the trigger. The header is `relative` and
          spans the window, so `right-0` puts the surface's right edge at the window's edge and
          its 22rem width still fits 390 px; anchored to the `d` itself it would hang off the
          left. `anchorRef` still points at the `d` alone, so a press on the trigger is not a
          dismissal and focus returns to the control that opened it. The surface is always in
          the DOM (hidden when closed), so `aria-controls` always names something that exists.
        */}
        <Popover
          id={DEBUG_POPOVER_ID}
          title="Debug"
          open={debugOpen}
          onClose={() => setDebugOpen(false)}
          anchorRef={debugAnchor}
        >
          <div className="space-y-1.5">
            <DebugSection label="Status">
              {/*
               * The sentence (`Linux: Ready | Distro: debian | …`) is the shape the user
               * quoted when they asked for it here — "Linux: Ready | Distro: debian | Runtime:
               * node (guest shim) | CPUs: 2 | Memory: 1024 MiB … put all these into the debug
               * popover" — so it is rendered for real rather than only living in the shell's
               * `sr-only` live region. The seven-row facts list it used to be followed by is
               * *not* here anymore: the list is rendered once, on System Status, which this
               * popover links to.
               */}
              <EnvironmentVerdict sentence={describeEnvironment(environment)} support={support} />
            </DebugSection>
            <DebugSection label="Requirements">
              <RequirementsLine support={support} passed={passed} />
              {/* The problems, and only when there are some: with everything met the line
                  above is the whole answer, and with something missing this is where the
                  support probe's own explanation (browser versions included) is spelled out. */}
              {support.problems.length > 0 && (
                <ul data-testid="requirement-problems" className="space-y-1 pt-1">
                  {support.problems.map((problem) => (
                    <li key={problem} className="text-muted-foreground flex gap-1.5 text-[11.5px]">
                      <TriangleAlert
                        aria-hidden="true"
                        className="text-destructive mt-0.5 size-3 shrink-0"
                      />
                      <span>{problem}</span>
                    </li>
                  ))}
                </ul>
              )}
            </DebugSection>
            {onOpenStatus !== undefined ? (
              <div className="border-t pt-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  className="w-full"
                  data-testid="debug-open-system-status"
                  onClick={() => {
                    setDebugOpen(false);
                    onOpenStatus();
                  }}
                >
                  Open System Status
                </Button>
              </div>
            ) : null}
            {/*
             * Which build this app is — the one thing the header used to carry that nothing else on
             * the surface says.
             */}
            <div
              data-testid="debug-footer"
              className="text-muted-foreground flex items-center justify-end border-t pt-1 font-mono text-[10.5px]"
            >
              <span data-testid="app-version">v{version}</span>
            </div>
          </div>
        </Popover>

        {/* Desktop's right edge: the inspector toggle and the settings cog. On a phone
            both have clearer homes — the inspector is the Files stage, settings are in
            the overflow sheet — and the compact bar does not carry them. */}
        <div className="relative ml-auto hidden items-center lg:flex">
          {inspectorButton}
          {onOpenSettings !== undefined ? (
            <IconButton
              testId="settings-toggle"
              label="Open settings"
              hint="Providers, preview and appearance — the settings page"
              tone="nav"
              onClick={onOpenSettings}
            >
              <Cog aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>

        {/* The phone's right edge: one ellipsis for the utilities that have no row of
            their own. The sheet it opens is the mobile counterpart of the desktop's
            always-visible controls, not a second settings surface. */}
        <div ref={overflowAnchor} className="relative ml-auto flex items-center lg:hidden">
          <IconButton
            testId="workspace-overflow-toggle"
            label="More workspace actions"
            hint="Settings, reload the preview, switch appearance"
            tone="nav"
            aria-haspopup="dialog"
            aria-expanded={overflowOpen}
            onClick={() => setOverflowOpen(true)}
          >
            <Ellipsis aria-hidden="true" />
          </IconButton>
        </div>
      </header>

      <main
        ref={splitContainer}
        data-stage={stage}
        data-tools-view={toolsView}
        data-inspector-open={inspectorVisible ? "true" : "false"}
        data-testid="main-panes"
        className="flex min-h-0 flex-1 flex-col lg:flex-row"
      >
        <section
          id="agent-pane"
          data-pane="agent"
          aria-labelledby="agent-heading"
          data-testid="agent-pane"
          data-basis={split.toFixed(2)}
          style={
            {
              "--agent-basis": `${split.toFixed(2)}%`,
              // The same split as a unitless share, for the desktop rule that measures
              // the agent pane against the room the other columns leave (globals.css).
              "--agent-share": split / 100,
            } as CSSProperties
          }
          className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-none lg:basis-[var(--agent-basis)]"
        >
          {/*
            The heading row is a strip of chrome, not a banner: `Agent` names the pane at `lg`,
            where the panes are columns and need naming. A phone's bottom bar already names
            the surface it is showing.
          */}
          <div className="hidden items-center justify-between gap-1.5 border-b px-1.5 py-0.5 sm:px-2 sm:py-0.5 lg:flex">
            <h2
              id="agent-heading"
              className="text-muted-foreground hidden text-[11px] font-semibold tracking-[0.1em] uppercase lg:block"
            >
              Agent
            </h2>
          </div>
          {/*
            Two regions, one parent. The conversation and the terminal never move between
            DOM parents — the terminal is a live pty, and moving it would tear the session
            down — so the phone's focused stages are the stylesheet's work: the agent
            stage shows the chat region, the terminal stage shows the terminal region,
            and a laptop shows both, stacked, as it always has.
          */}
          <div data-region="chat" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {chat}
          </div>
          {terminal ? (
            <div data-region="terminal" className="flex min-h-0 flex-1 flex-col p-1 sm:p-1.5">
              {terminal}
            </div>
          ) : (
            <div className="flex max-h-full min-h-0 flex-1 flex-col items-center justify-center gap-1 overflow-y-auto px-1.5 py-1.5 text-center">
              <Terminal aria-hidden="true" className="text-muted-foreground/60 size-6" />
              <p className="text-sm font-medium">The agent has nothing to work with yet.</p>
              <p className="text-muted-foreground max-w-[42ch] text-[12px]">
                Describe a website here once the Linux environment reports ready.
              </p>
            </div>
          )}
        </section>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the agent and preview panes"
          aria-valuenow={Math.round(split)}
          aria-valuemin={MIN_SPLIT}
          aria-valuemax={100 - MIN_SPLIT}
          data-testid="split-handle"
          tabIndex={0}
          onPointerDown={startDrag}
          onKeyDown={(event) => {
            const next = splitAfterKey(split, event.key, { shift: event.shiftKey });
            if (next === null) return;
            event.preventDefault();
            setSplit(next);
          }}
          className="group hidden w-1.5 cursor-col-resize items-center justify-center border-x bg-border/40 transition-colors hover:bg-primary/30 focus-visible:bg-primary/40 lg:flex"
        >
          <GripVertical aria-hidden="true" className="text-muted-foreground/70 size-3" />
          <span className="sr-only">Drag or use the arrow keys to resize</span>
        </div>

        <section
          id="preview-pane"
          data-pane="preview"
          aria-labelledby="preview-heading"
          className="flex min-h-0 min-w-0 flex-1 flex-col lg:min-w-0"
        >
          <h2
            id="preview-heading"
            className="text-muted-foreground hidden border-b px-1.5 py-0.5 text-[11px] font-semibold tracking-[0.1em] uppercase sm:px-2 lg:block"
          >
            Preview
          </h2>
          {preview ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{preview}</div>
          ) : null}
        </section>

        {/*
         * The inspector stays mounted whenever it is given — the phone's Files and Tools
         * stages show it, and the desktop shows it when the preferences say so. Visibility
         * is classes, not a React conditional, so switching stages or toggling the column
         * never remounts the file tree and never loses the scroll the user had.
         */}
        {inspector ? (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the preview and inspector panes"
              className={cn(
                "hidden w-px shrink-0 bg-border/40",
                inspectorVisible ? "lg:block" : "lg:hidden",
              )}
            />
            <section
              id="inspector-pane"
              data-pane="inspector"
              aria-label="Inspector"
              data-testid="inspector-pane"
              className={cn(
                "hidden min-h-0 w-full shrink-0 flex-col lg:w-[19rem]",
                inspectorVisible ? "lg:flex" : "lg:hidden",
              )}
            >
              {stage === "tools" && toolsView === "inspector" ? (
                <ToolsBackBar onBack={() => setToolsView("menu")} />
              ) : null}
              {inspector}
            </section>
          </>
        ) : null}

        {/*
         * The bottom panel follows the inspector's rule: mounted whenever given, visible
         * per the preferences on the desktop and on the Tools stage's build view on a
         * phone. Its back bar is the launcher's way out on a phone; a laptop never sees it.
         */}
        {bottomPanel ? (
          <div
            data-pane="bottom"
            data-testid="bottom-panel-region"
            className={cn(
              "hidden max-h-[15rem] min-h-[10rem] shrink-0 flex-col",
              bottomPanelVisible ? "lg:flex" : "lg:hidden",
            )}
          >
            {stage === "tools" && toolsView === "build" ? (
              <ToolsBackBar onBack={() => setToolsView("menu")} />
            ) : null}
            {bottomPanel}
          </div>
        ) : null}

        {/*
         * The Tools stage's launcher. A phone opening Tools sees this menu first — one
         * tap more than v0.3's stacked panels, in exchange for named, described choices
         * with their facts attached. The rows' destinations are the same mounted panes
         * and surfaces the desktop uses; nothing here is a second home for a tool.
         */}
        <section
          data-pane="tools-menu"
          aria-label="Workspace tools"
          data-testid="tools-menu-pane"
          className="flex min-h-0 w-full flex-1 flex-col lg:hidden"
        >
          <ToolsMenu
            changeCount={changesCount}
            buildLabel={buildLabel}
            healthLabel={healthLabel ?? "System health"}
            healthTone={healthTone}
            onTerminal={() => gotoStage("terminal")}
            onChanges={openChanges}
            onBuild={openBuild}
            onStatus={onOpenStatus ?? (() => undefined)}
          />
        </section>
      </main>

      {/*
       * The bottom navigation: the phone's four primary destinations, in the thumb zone.
       * In flow, not fixed — the composer sits above it by construction, and the measured
       * visual-viewport height already keeps the whole column above the keyboard.
       */}
      <WorkspaceBottomNav stage={stage} onChange={gotoStage} previewReady={previewReady} />

      {/*
       * The drawer: the hamburger's full map of the workspace. Rendered here so its
       * rows can drive this component's own stage state; presented by `Sheet`, which
       * owns focus, escape, the backdrop and the safe areas.
       */}
      <WorkspaceDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        anchorRef={menuAnchor}
        stage={stage}
        toolsView={toolsView}
        onStage={gotoStage}
        onOpenChanges={openChanges}
        onOpenBuild={openBuild}
        onOpenStatus={onOpenStatus ?? (() => undefined)}
        onOpenSettings={onOpenSettings ?? (() => undefined)}
        onNewProject={onNewProject ?? (() => undefined)}
        onOpenProjects={onOpenProjects ?? (() => undefined)}
        activeProjectName={activeProjectName}
        theme={theme}
        onToggleTheme={onToggleTheme ?? (() => undefined)}
        version={version}
      />

      {/*
       * The overflow sheet: the utilities a compact mobile header cannot carry. Rows
       * that would do nothing are simply not rendered — a sheet of dead controls is
       * worse than no sheet.
       */}
      <Sheet
        title="More actions"
        open={overflowOpen}
        onClose={() => setOverflowOpen(false)}
        anchorRef={overflowAnchor}
      >
        <div className="space-y-0.5">
          {onOpenSettings !== undefined ? (
            <OverflowRow
              testId="overflow-open-settings"
              icon={<Cog aria-hidden="true" />}
              label="Open settings"
              detail="Providers, preview and appearance"
              onClick={() => {
                setOverflowOpen(false);
                onOpenSettings();
              }}
            />
          ) : null}
          {previewAvailable && onReloadPreview !== undefined ? (
            <OverflowRow
              testId="overflow-reload-preview"
              icon={<RotateCcw aria-hidden="true" />}
              label="Reload the preview"
              detail="Fetch the published build again"
              onClick={() => {
                setOverflowOpen(false);
                onReloadPreview();
              }}
            />
          ) : null}
          {onToggleTheme !== undefined ? (
            <OverflowRow
              testId="overflow-toggle-theme"
              icon={theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
              label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}
              detail="The whole app, every surface"
              onClick={() => {
                onToggleTheme();
              }}
            />
          ) : null}
        </div>
      </Sheet>

      {/*
       * The footer band is gone (user request: "put all these into the debug popover"), but its
       * sentence is not: boot progress is the one status a screen reader has to hear without
       * opening anything, so it stays in the DOM as a polite live region. `sr-only` is what
       * keeps it out of the layout while leaving it announced, and `data-testid` is what lets
       * the acceptance scripts read the same text a person's assistive tech gets — one stable
       * selector instead of a CSS path into chrome that keeps moving.
       */}
      <span data-testid="environment-summary" aria-live="polite" className="sr-only">
        {describeEnvironment(environment)}
      </span>
    </div>
  );
}

/** One row of the overflow sheet: icon, verb, one line of why. */
function OverflowRow({
  icon,
  label,
  detail,
  onClick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  detail: string;
  onClick: () => void;
  testId: string;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="hover:bg-accent/60 flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium leading-tight">{label}</span>
        <span className="text-muted-foreground block truncate text-[11px] leading-tight">{detail}</span>
      </span>
    </button>
  );
}

/**
 * The `d` in a circle: diagnostics.
 *
 * Drawn rather than borrowed, because no icon set ships a letter-in-a-circle for an arbitrary
 * letter and the letter is the whole point: `d` has meant "debugger" since `dbx`, while a cog
 * would say "settings" — which is what the header's cog says, a few pixels away. Hand-drawn SVG
 * for the same reason the app uses `lucide` everywhere else: it inherits `currentColor` and the
 * button's size class, so a theme or a density change moves it too.
 */
function DebugGlyph(): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9.25" />
      <text
        x="12"
        y="12"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="12"
        fontWeight="600"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fill="currentColor"
        stroke="none"
      >
        d
      </text>
    </svg>
  );
}

/**
 * The id the `d` trigger's `aria-controls` names and the popover's surface carries.
 *
 * Exported because an acceptance run and a static-markup test both have to point at the same
 * string: a hand-copied id in a script is a check that passes after the surface was renamed.
 */
export const DEBUG_POPOVER_ID = "diagnostics-popover";

/**
 * How many of the three requirements are met, as a dot colour.
 *
 * Exported so the rule is testable on its own: 3 → green, 1-2 → amber (partly there, which
 * is a warning and not a success). The dot is not the only place the answer lives: System
 * Status lists each of the three requirements by name with `available`/`missing`, and the
 * dot's label and tooltip spell out the count.
 */
export function requirementsTone(passed: number): StatusTone {
  if (passed >= 3) return "green";
  if (passed > 0) return "amber";
  return "red";
}

/** The one-line requirements answer, plus the detail a single line cannot paint. */
export function requirementsSummary(support: SupportReport): string {
  const checks: readonly { label: string; ok: boolean; good: string; bad: string }[] = [
    { label: "WebAssembly JSPI", ok: support.probe.jspi, good: "available", bad: "missing" },
    {
      label: "Cross-origin isolation",
      ok: support.probe.crossOriginIsolated,
      good: "isolated",
      bad: "not isolated",
    },
    {
      label: "SharedArrayBuffer",
      ok: support.probe.sharedArrayBuffer,
      good: "available",
      bad: "missing",
    },
  ];
  const passed = checks.filter((check) => check.ok).length;
  const detail = checks
    .map((check) => `${check.label}: ${check.ok ? check.good : check.bad}`)
    .join(" · ");
  return `Requirements: ${String(passed)}/3 met — ${detail}`;
}

/**
 * Requirements as one line.
 *
 * Three rows with a tick, a label and a status each was the largest block in the report for the
 * common case where all three pass. The line still says the count, and `requirementsSummary`
 * carries every check's name and result into the row's `title` and the dot's accessible label —
 * so the facts are one hover away rather than one row taller. When something *is* missing the
 * probe's problems are listed below the line, and System Status carries the same verdict with
 * the machine's own state beside it.
 */
function RequirementsLine({ support, passed }: { support: SupportReport; passed: number }) {
  const detail = requirementsSummary(support);
  return (
    <div
      data-testid="requirements-summary"
      title={detail}
      className="flex min-w-0 items-center gap-1.5 text-[11.5px]"
    >
      {/*
       * The dot that used to sit beside the `d` in the header (user request: "put the green dot
       * status in the debug popover"). It is the same component, the same tone rule and the same
       * accessible name — the count is the one status whose *colour* matters at a glance, and the
       * popover is where a person looks when they want to know why it is not green.
       */}
      <StatusDot
        testId="requirements-status"
        tone={requirementsTone(passed)}
        label={`Requirements: ${String(passed)}/3 met`}
      />
      <span className="font-mono">{passed}/3 met</span>
      {/* The verdict itself ("Kernel can boot" / "this browser cannot boot the kernel") is the
          Support row at the top of the Status section: one owner, so a failing browser reads it
          once instead of twice in the same popover. */}
      {support.simulated && (
        <span className="text-muted-foreground italic">(simulated probe)</span>
      )}
    </div>
  );
}

/**
 * The environment sentence and the support verdict, as the two labelled rows that replaced the
 * footer band and the header's `Kernel can boot` badge.
 *
 * The sentence is *also* the shell's `sr-only` live region (`environment-summary`), and that is
 * not a duplicate to be tidied away: the row is what an eye reads once the popover is open, the
 * live region is what a screen reader hears while it is closed, and a boot failure has to be
 * announced without anyone pressing anything. Two copies, in the two places that answer two
 * questions — and no third: the row carries no `title`, because the `dd` below wraps rather
 * than truncating, so a native tooltip could only repeat what is already on screen (and would
 * put a third copy of the sentence in the markup, which is the count
 * `tests/debug-popover.test.tsx` uses to prove nothing else is rendering it).
 */
function EnvironmentVerdict({ sentence, support }: { sentence: string; support: SupportReport }) {
  return (
    <dl data-testid="environment-verdict" className="font-mono text-[11px] leading-tight">
      <div data-testid="environment-sentence" className="flex min-w-0 gap-1.5">
        <dt className="text-muted-foreground w-[4.75rem] shrink-0">Environment</dt>
        {/* `break-words`, not `truncate`: the sentence is the whole status, so a narrow popover
            wraps it rather than hiding the memory figure behind an ellipsis. */}
        <dd className="text-foreground min-w-0 flex-1 break-words">{sentence}</dd>
      </div>
      <div
        data-testid="support-verdict"
        data-ok={support.ok ? "true" : "false"}
        className="flex min-w-0 gap-1.5"
      >
        <dt className="text-muted-foreground w-[4.75rem] shrink-0">Support</dt>
        <dd
          className={cn(
            "min-w-0 flex-1",
            support.ok ? "text-emerald-300" : "text-destructive",
          )}
        >
          {support.ok ? "Kernel can boot" : "this browser cannot boot the kernel"}
        </dd>
      </div>
    </dl>
  );
}

/** A named block inside the debug popover: one caption, then the thing it names. */
function DebugSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <h3 className="text-muted-foreground text-[10px] font-semibold tracking-[0.1em] uppercase">
        {label}
      </h3>
      {children}
    </div>
  );
}
