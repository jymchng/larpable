import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { GripVertical, PanelLeftClose, PanelLeftOpen, Terminal } from "lucide-react";

import type { ProjectMetadata } from "@/projects/store";
import type { EnvironmentSnapshot } from "@/env/status";
import { describeEnvironment } from "@/env/status";
import { IconButton } from "@/ui/components/icon-button";
import { MIN_SPLIT, clampSplit, splitAfterKey, splitFromPointer } from "@/ui/split";
import { DEFAULT_STAGE, type PaneStage } from "@/ui/stage";
import { WorkspaceBottomNav } from "@/ui/workspace-nav";
import type { WorkspaceNavState, WorkspaceTarget, WorkspaceToolsView } from "@/ui/app-sidebar";
import { ToolsBackBar, ToolsMenu } from "@/ui/tools-menu";
import type { InspectorTabKind } from "@/ui/preferences";
import { useAppHeight, useSoftKeyboardOpen, viewportRoom } from "@/ui/use-app-height";
import { useWorkspaceIntents } from "@/workspace/intents";
import { cn } from "@/lib/utils";

export interface DashboardProps {
  version: string;
  environment: EnvironmentSnapshot;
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
   * The process manager (PRD 08 §6): the agent's commands, listed and stoppable.
   *
   * Injected like the terminal and the preview, and for the same reason — the dashboard shows it
   * without owning a guest. It is the Tools stage's `processes` view on a phone, and its own row
   * in the launcher; a laptop reaches it through `ToolsMenu` too.
   */
  processes?: ReactNode;
  /**
   * How many processes are running, for the Tools menu badge (PRD 08 §6.2).
   *
   * Passed in rather than counted here because the registry lives with the agent chat: the
   * dashboard renders on a phone with no guest of its own, and counting in two places is how the
   * badge and the list come to disagree.
   */
  runningProcesses?: number;
  /**
   * The pane a phone opens on. A prop (and a `?pane=` link) so the layout is a pure function of
   * its inputs: the navigation's state lives here, but every branch of it can be rendered in a
   * static-markup test.
   */
  initialStage?: PaneStage;
  /** Increment to focus the live terminal pane from an application-level command. */
  terminalRequest?: number;
  // -- v0.4: the workspace as a place, not just two panes --------------------------
  /**
   * The projects the selector lists, newest first (the caller's shared sort). The
   * workspace header says which project it is working on and switches without leaving.
   */
  projects?: readonly ProjectMetadata[];
  activeProjectId?: string | null;
  projectsBusy?: boolean;
  projectsUnavailable?: boolean;
  onOpenProject?: (id: string) => void;
  /** The app's Home: the header's wordmark navigates there in place. */
  onOpenHome?: () => void;
  /**
   * Collapse or expand the application sidebar's desktop column (`AppSidebar`,
   * `preferences.sidebarCollapsed`): the header's toggle from `lg` up.
   */
  onToggleSidebar?: () => void;
  /** Whether `AppSidebar` is collapsed, for the desktop toggle's state and label. */
  sidebarCollapsed?: boolean;
  /**
   * Open the sidebar's sheet — the shell's one sidebar, below `lg` (the workspace hides the
   * shell's header there, so this floating toggle is the way in).
   */
  onOpenSidebar?: () => void;
  /** Whether that sheet is open, for the toggle's `aria-expanded`. */
  sidebarOpen?: boolean;
  /**
   * Show one of the workspace's places — the sidebar's Workspace segment. A counter in `seq`
   * so asking for the same place twice still acts (the `terminalRequest` pattern).
   */
  navigationRequest?: { target: WorkspaceTarget; seq: number } | null;
  /** Reports the stage and the Tools view, so the sidebar can mark where the user is. */
  onNavigationChange?: (state: WorkspaceNavState) => void;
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
}

/** What the Tools stage is showing: its launcher menu, or the tool the launcher opened. */
type ToolsView = WorkspaceToolsView;

/**
 * Does jumping to this target need the bottom band open?
 *
 * A pure decision, so it can be tested without mounting the whole `App` — the branch used to live
 * inline in `App.tsx` and nothing covered it: removing `|| target === "processes"` left 44 tests
 * green, and on a laptop that line is the difference between clicking Processes and seeing the
 * panel, and clicking it and seeing nothing happen. Build output and Processes both render into
 * the band; Files and Changes open the inspector through `onInspectorTab` instead.
 *
 * `open` says whether the preferences already have the band open, so the caller can skip a write
 * that would change nothing.
 */
export function targetNeedsBottomBand(
  target: string,
  open: boolean,
): { needsBand: boolean; shouldOpen: boolean } {
  const needsBand = target === "build" || target === "processes";
  return { needsBand, shouldOpen: needsBand && !open };
}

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
  environment,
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
  processes,
  runningProcesses,
  initialStage = DEFAULT_STAGE,
  terminalRequest = 0,
  onOpenHome,
  onToggleSidebar,
  sidebarCollapsed = false,
  onOpenSidebar,
  sidebarOpen = false,
  navigationRequest = null,
  onNavigationChange,
  previewReady = false,
  onInspectorTab,
  changesCount = 0,
  buildLabel = null,
}: DashboardProps) {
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
  const splitContainer = useRef<HTMLDivElement | null>(null);
  // Publishes `--app-height` (the visual viewport, keyboard included) for the shell to read.
  const visibleHeight = useAppHeight();
  // How much room the phone layout has (a landscape phone is `short`; one with the keyboard
  // up too is `tiny`), and whether the keyboard is up (a focused text field *and* a visible
  // area that shrank for it). Together they decide how much chrome is worth its pixels.
  const room = viewportRoom(visibleHeight);
  const keyboardOpen = useSoftKeyboardOpen(visibleHeight);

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

  // An `openFile` / `revealDirectory` intent (a file link in the chat, a Composer chip, /files)
  // means "show me the Explorer": on a phone that is the Files stage (PRD 06 §7.4);
  // `focusComposer` brings back the Agent stage.
  const intents = useWorkspaceIntents();
  const onInspectorTabRef = useRef(onInspectorTab);
  onInspectorTabRef.current = onInspectorTab;
  useEffect(() => {
    if (intents === null) return undefined;
    return intents.subscribe((intent) => {
      if (intent.type === "openPreview" || intent.type === "openPorts") {
        // A port opened from the Ports panel or a terminal link: show the browser.
        setStage("preview");
        return;
      }
      if (intent.type === "focusComposer") {
        // "Ask AI" from the Explorer: on a phone the Composer lives on the Agent stage.
        setStage("agent");
        return;
      }
      if (intent.type !== "openFile" && intent.type !== "revealDirectory") return;
      onInspectorTabRef.current?.("files");
      setStage("files");
    });
  }, [intents]);
  const previousTerminalRequest = useRef(terminalRequest);
  useEffect(() => {
    if (terminalRequest === previousTerminalRequest.current) return;
    previousTerminalRequest.current = terminalRequest;
    setStage("terminal");
  }, [terminalRequest]);

  const openChanges = () => {
    onInspectorTab?.("changes");
    setToolsView("inspector");
    setStage("tools");
  };

  const openBuild = () => {
    setToolsView("build");
    setStage("tools");
  };

  const openProcesses = () => {
    setToolsView("processes");
    setStage("tools");
  };

  // The sidebar's Workspace segment asks for a place through `navigationRequest`; each new
  // `seq` is one request, so the same place asked twice still lands.
  const handledNavigation = useRef(navigationRequest?.seq ?? 0);
  const navigateTo = useRef<(target: WorkspaceTarget) => void>(() => undefined);
  navigateTo.current = (target) => {
    if (target === "changes") openChanges();
    else if (target === "build") openBuild();
    else if (target === "processes") openProcesses();
    else gotoStage(target);
  };
  useEffect(() => {
    if (navigationRequest === null || navigationRequest.seq === handledNavigation.current) return;
    handledNavigation.current = navigationRequest.seq;
    navigateTo.current(navigationRequest.target);
  }, [navigationRequest]);
  const onNavigationChangeRef = useRef(onNavigationChange);
  onNavigationChangeRef.current = onNavigationChange;
  useEffect(() => {
    onNavigationChangeRef.current?.({ stage, toolsView });
  }, [stage, toolsView]);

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
      data-room={room}
      data-keyboard={keyboardOpen ? "true" : "false"}
      className="bg-background text-foreground relative flex min-h-0 flex-col overflow-x-clip"
    >
      {/*
        On a phone this is the one header bar: the shell's own header steps aside on the
        workspace (`globals.css`, `[data-shell-chrome]`); the sidebar sheet this header's
        toggle opens carries every destination. A short viewport compacts it; a tiny one (a landscape
        phone with the keyboard up) puts it away while the user types, so the field and the
        conversation it answers keep the 176 px there are.
      */}
      <header
        data-testid="workspace-header"
        data-top-chrome=""
        // No bar: the sidebar toggle and the wordmark float over the panes' top-left corner and
        // the inspector toggle over the top-right. The header itself lets presses through
        // (`pointer-events-none`); only its controls take them.
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center gap-1 px-1 pt-[max(0.35rem,var(--safe-top))] [&>*]:pointer-events-auto",
          keyboardOpen && room === "tiny" && "max-lg:hidden",
        )}
      >
        {/*
          The sidebar toggle. There is one sidebar (`AppSidebar`), presented per layout, so
          the one control has two targets, split by CSS rather than by a measured breakpoint
          (both buttons render; SSR and tests see both):

          - Below `lg` the sidebar is the shell's start-side sheet, and the shell's own header
            (which carries its toggle) steps aside in the workspace — so
            `workspace-menu-toggle` opens that same sheet.
          - From `lg` up the sidebar is the desktop column, so `workspace-sidebar-toggle`
            collapses and expands it (the same verb as its own rail control and Ctrl+B).
        */}
        {onOpenSidebar !== undefined ? (
          <div className="flex items-center lg:hidden">
            <IconButton
              testId="workspace-menu-toggle"
              label="Toggle sidebar"
              hint="Show the sidebar — destinations, workspace, project and app controls"
              tone="nav"
              aria-haspopup="dialog"
              aria-expanded={sidebarOpen}
              // Opens only: while the sheet is up its backdrop covers this button, and a press
              // there already dismisses — toggling here too would reopen it on the same click.
              onClick={onOpenSidebar}
            >
              {sidebarOpen ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
            </IconButton>
          </div>
        ) : null}
        {onToggleSidebar !== undefined ? (
          <div className="hidden items-center lg:flex">
            <IconButton
              testId="workspace-sidebar-toggle"
              label="Toggle sidebar"
              hint={sidebarCollapsed ? "Show the sidebar (Ctrl+B)" : "Hide the sidebar (Ctrl+B)"}
              tone="nav"
              aria-controls="app-sidebar"
              aria-expanded={!sidebarCollapsed}
              aria-keyshortcuts="Control+B Meta+B"
              onClick={onToggleSidebar}
            >
              {sidebarCollapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
            </IconButton>
          </div>
        ) : null}

        {/* The Larpable wordmark is the way back to the landing page (it replaced the project
            dropdown; projects are switched from the sidebar's Projects). A real link, so it
            also opens in a new tab; a plain click navigates in place through `onOpenHome`. */}
        <a
          href="/"
          data-testid="workspace-home-link"
          aria-label="Larpable home"
          onClick={(event) => {
            if (onOpenHome === undefined || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            onOpenHome();
          }}
          className="inline-flex min-h-9 items-center rounded-md px-1.5 text-xs font-semibold tracking-[0.14em] uppercase hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11"
        >
          Larpable
        </a>

        {/* The right edge: the inspector toggle (a desktop column, so desktop only). The
            command palette, Settings and Login live in the sidebar (`AppSidebar`). */}
        <div className="relative ml-auto flex items-center">
          <span className="hidden lg:contents">{inspectorButton}</span>
        </div>
      </header>

      <main
        ref={splitContainer}
        data-stage={stage}
        data-tools-view={toolsView}
        data-inspector-open={inspectorVisible ? "true" : "false"}
        data-testid="main-panes"
        // Below `lg` the floating header controls sit over this top padding, not over content.
        //
        // A column at every width, with the side-by-side panes in the row below. This used to be
        // `lg:flex-row` with the bottom panel as one of its children, which made the "bottom"
        // panel a *column* of the row: measured at 1500x950 it sat at x=1131 with a content width
        // of 369 px and 240 px of height beside the panes, and with Build output open it squeezed
        // the preview pane to 0 px. The panel's own docs say "below the two panes", so the row is
        // now the thing that is a row, and the bottom panel is a band under it.
        className="flex min-h-0 flex-1 flex-col pt-[calc(2.75rem+var(--safe-top))] lg:pt-0"
      >
        <div
          data-testid="panes-row"
          // The side-by-side panes. A phone stacks them (the stage rules in `globals.css` decide
          // which is painted); a laptop runs them across. The bottom panel and the phone's Tools
          // menu are its siblings, not its children, so neither can steal the row's height.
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
          <div className="hidden min-h-11 items-center justify-between gap-1.5 border-b py-0.5 pr-1.5 pl-[9.5rem] sm:pr-2 lg:flex">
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
            <div data-region="terminal" className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain p-1 sm:p-1.5">
              {stage === "terminal" ? <ToolsBackBar onBack={() => gotoStage("tools")} /> : null}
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
            className="text-muted-foreground hidden min-h-11 shrink-0 items-center border-b py-0.5 pr-12 pl-1.5 text-[11px] font-semibold tracking-[0.1em] uppercase sm:pl-2 lg:flex"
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
                "hidden min-h-0 w-full shrink-0 flex-col lg:w-[clamp(19rem,36vw,46rem)]",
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
        </div>

        {/*
         * The bottom panel: a band below the panes, mounted whenever given. Visible per the
         * preferences on the desktop, and on the phone's Tools stage when the view that needs it
         * is showing (`build` or `processes`) — the stylesheet's job, same as the panes.
         *
         * It is a sibling of the panes' row, not a child of it. As a child it was a *column* of
         * the row: measured at 1500x950 it sat at x=1131, 369 px wide and 240 px tall beside the
         * panes, and opening Build output shrank the preview pane to 0 px. A band under the panes
         * is what the panel's own docs promise, and at `lg` it now spans the row it sits under.
         */}
        {bottomPanel ? (
          <div
            data-pane="bottom"
            data-testid="bottom-panel-region"
            // Below `lg` the region is a stage pane (one thing on screen, full height). From `lg`
            // up it is the band the docs describe: the row's width, 10-15rem of height, and only
            // when the preference says so.
            className={cn(
              "flex min-h-0 min-w-0 flex-col",
              "max-lg:hidden",
              bottomPanelVisible ? "lg:flex lg:max-h-[15rem] lg:min-h-[10rem] lg:shrink-0 lg:border-t" : "lg:hidden",
            )}
          >
            {/* The build view and the process manager share this band: both answer "what is
                happening in the guest", and on a phone both are one tap from the launcher. */}
            {stage === "tools" && (toolsView === "build" || toolsView === "processes") ? (
              <ToolsBackBar onBack={() => setToolsView("menu")} />
            ) : null}
            {toolsView === "processes" && processes !== undefined ? processes : bottomPanel}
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
            onTerminal={() => gotoStage("terminal")}
            onChanges={openChanges}
            onBuild={openBuild}
            onProcesses={openProcesses}
            runningCount={runningProcesses}
            {...(intents === null ? {} : { onPorts: () => intents.dispatch({ type: "openPorts" }) })}
          />
        </section>
      </main>

      {/*
       * The bottom navigation: the phone's four primary destinations, in the thumb zone.
       * In flow, not fixed — the composer sits above it by construction, and the measured
       * visual-viewport height already keeps the whole column above the keyboard.
       */}
      <WorkspaceBottomNav
        stage={stage}
        onChange={gotoStage}
        previewReady={previewReady}
        compact={room !== "roomy"}
        concealed={keyboardOpen}
      />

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

