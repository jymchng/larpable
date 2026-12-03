/**
 * The application sidebar (UI PRD §3.1, IA remediation §Navigation).
 *
 * The shell's navigation: the wordmark, the new-project action, the surfaces (Home,
 * Projects, Templates, Workspace, Settings) and the recent projects, plus the theme toggle
 * and the help link at the foot. Its contracted behaviours are the PRD's own list, each
 * with where it lives:
 *
 * - **Expanded and collapsed modes** — collapsed is a 48 px icon rail; the state is a
 *   preference, so it is remembered (`preferences.ts`), and the collapse control sits at
 *   the rail's bottom so the target does not move between modes.
 * - **Tooltips when collapsed** — the existing `Tooltip` component, anchored per control;
 *   the trigger drops its native `title` so a screen reader reads one description, not two.
 * - **Keyboard navigation** — everything here is a real `<button>` in DOM order; no
 *   roving tabindex, no custom focus arithmetic.
 * - **Active navigation is unambiguous** — `aria-current="page"` on the current surface,
 *   with colour as the second channel and never the only one.
 *
 * The recent-projects section is a *navigation shortcut*, not a second project manager:
 * it is the Projects page's same data (newest first, five here, no CRUD controls), and its
 * footer link hands over to the canonical directory. Opening one from the sidebar does
 * exactly what its card does on Projects: open the project, then show the workspace.
 */

import {
  Command,
  ExternalLink,
  FolderKanban,
  HelpCircle,
  LayoutDashboard,
  LogIn,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
} from "lucide-react";
import type { ReactNode } from "react";

import type { ProjectMetadata } from "@/projects/store";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Tooltip, TOOLTIP_ANCHOR } from "@/ui/components/tooltip";
import type { ThemeKind } from "@/ui/preferences";
import { relativeTime } from "@/ui/project-time";
import { SURFACE_HINT, SURFACE_LABEL, type SurfaceKind } from "@/ui/surface";
import { LOGIN_UNAVAILABLE_HINT, PALETTE_SHORTCUT } from "@/ui/workspace-drawer";
import { cn } from "@/lib/utils";

export interface SidebarNavItem {
  kind: SurfaceKind | "templates";
  label: string;
  hint: string;
}

/** The sidebar's fixed navigation, exported so tests and the shell agree on the order. */
export const SIDEBAR_NAV: readonly SidebarNavItem[] = [
  { kind: "landing", label: SURFACE_LABEL.landing, hint: SURFACE_HINT.landing },
  { kind: "projects", label: SURFACE_LABEL.projects, hint: SURFACE_HINT.projects },
  { kind: "workspace", label: SURFACE_LABEL.workspace, hint: SURFACE_HINT.workspace },
  { kind: "templates", label: "Templates", hint: "Start from a template" },
  { kind: "connectors", label: SURFACE_LABEL.connectors, hint: SURFACE_HINT.connectors },
  { kind: "settings", label: SURFACE_LABEL.settings, hint: SURFACE_HINT.settings },
];

export interface AppSidebarProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  surface: SurfaceKind;
  /** Navigating to "templates" means: show the landing page scrolled to the gallery. */
  onNavigate: (surface: SurfaceKind | "templates") => void;
  onNewProject: () => void;
  onOpenProject: (id: string) => void;
  /** Newest first, the caller's sort. Five are shown. */
  projects: readonly ProjectMetadata[];
  activeProjectId?: string | null;
  projectsUnavailable?: boolean;
  theme: ThemeKind;
  onToggleTheme: () => void;
  version: string;
  /** The docs URL the help control opens. Real, or the control is not rendered. */
  helpUrl?: string | null;
  /** Injectable clock so the projects' relative times are fixed sentences in tests. */
  now?: () => number;
  /** The gallery's create action, for the collapsed rail's quick-create menu. */
  onOpenTemplates?: () => void;
  /**
   * Open the command palette. The workspace header no longer carries a palette button, so
   * the sidebar lists it beside Settings and Login (with the Ctrl+K hint).
   */
  onOpenPalette?: () => void;
  /**
   * `rail` (default): the desktop column, collapsible. `sheet`: the same content inside the
   * phone's start-side sheet (`AppShell`'s sidebar toggle) — always expanded, full width,
   * and without a collapse control, because the sheet's own close button is the way out.
   */
  presentation?: "rail" | "sheet";
}

const NAV_ICONS: Record<SidebarNavItem["kind"], ReactNode> = {
  landing: <Sparkles aria-hidden="true" />,
  projects: <FolderKanban aria-hidden="true" />,
  workspace: <LayoutDashboard aria-hidden="true" />,
  templates: <Plus aria-hidden="true" />,
  connectors: <Plug aria-hidden="true" />,
  settings: <SettingsIcon aria-hidden="true" />,
};

export function AppSidebar({
  collapsed: collapsedPreference,
  onToggleCollapsed,
  surface,
  onNavigate,
  onNewProject,
  onOpenProject,
  projects,
  activeProjectId = null,
  projectsUnavailable = false,
  theme,
  onToggleTheme,
  version,
  helpUrl = null,
  now = Date.now,
  onOpenPalette,
  presentation = "rail",
}: AppSidebarProps): ReactNode {
  const recent = projects.slice(0, 5);
  const inSheet = presentation === "sheet";
  // A sheet is never an icon rail: the preference belongs to the desktop column.
  const collapsed = inSheet ? false : collapsedPreference;

  return (
    <nav
      // The workspace header's desktop sidebar toggle points here (`aria-controls`). Only the
      // rail carries the id, so the phone sheet's copy can never duplicate it.
      id={inSheet ? undefined : "app-sidebar"}
      data-testid={inSheet ? "app-sidebar-sheet" : "app-sidebar"}
      data-collapsed={collapsed ? "true" : "false"}
      aria-label="Application"
      className={cn(
        "text-sidebar-foreground flex shrink-0 flex-col",
        inSheet
          ? "min-h-0 w-full flex-1"
          : "bg-sidebar border-r transition-[width] duration-200 ease-out",
        !inSheet && (collapsed ? "w-12" : "w-[13.5rem]"),
      )}
    >
      {/* Wordmark: the shell's brand. Collapsed, the mark alone. The mark is one
          accent — solid, no gradient — and the word is set in the display face. */}
      <div className={cn("flex items-center gap-1.5 px-2 pb-1 pt-2", collapsed && "justify-center px-0", inSheet && "hidden")}>
        <span
          aria-hidden="true"
          className="size-4 shrink-0 rounded-md"
          style={{ background: "var(--primary)" }}
        />
        {collapsed ? null : (
          <span className="d-display text-[15px]" style={{ letterSpacing: "0.01em" }}>
            Larpable
          </span>
        )}
      </div>

      <div className={cn("px-2 pb-2", collapsed && "flex justify-center px-0")}>
        {collapsed ? (
          <span className={TOOLTIP_ANCHOR}>
            <IconButton
              testId="sidebar-new-project"
              label="New project"
              hint={null}
              tone="run"
              onClick={onNewProject}
            >
              <Plus aria-hidden="true" />
            </IconButton>
            <Tooltip id="sidebar-new-project-tip">New project</Tooltip>
          </span>
        ) : (
          <Button className="w-full" data-testid="sidebar-new-project" onClick={onNewProject}>
            <Plus aria-hidden="true" />
            New project
          </Button>
        )}
      </div>

      <ul className={cn("space-y-0.5 px-2", collapsed && "flex flex-col items-center px-0")}>
        {SIDEBAR_NAV.map((item) => {
          // "Templates" is a view of the landing page, so only the landing itself is
          // aria-current for it; the item still highlights when asked for.
          const isCurrent = item.kind === surface;
          const button = (
            <button
              key={item.kind}
              type="button"
              data-testid={`sidebar-nav-${item.kind}`}
              aria-current={isCurrent ? "page" : undefined}
              aria-label={collapsed ? item.label : undefined}
              // Connectors live in the browser, not the guest: they work before the machine boots.
              disabled={projectsUnavailable && item.kind !== "settings" && item.kind !== "landing" && item.kind !== "connectors"}
              onClick={() => onNavigate(item.kind)}
              className={cn(
                "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
                collapsed ? "justify-center px-0" : "justify-start",
                isCurrent
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
              )}
            >
              {NAV_ICONS[item.kind]}
              {collapsed ? null : <span className="truncate">{item.label}</span>}
            </button>
          );
          if (!collapsed) return <li key={item.kind}>{button}</li>;
          return (
            <li key={item.kind} className={TOOLTIP_ANCHOR}>
              {button}
              <Tooltip id={`sidebar-nav-${item.kind}-tip`}>{item.label}</Tooltip>
            </li>
          );
        })}
      </ul>

      {/* The app controls the headers used to carry: the command palette (its chord as the
          hint) and Login, which stays inert — there are no accounts to sign in to. Settings
          is the nav item above. */}
      <ul
        data-testid="sidebar-app-controls"
        className={cn("mt-1 space-y-0.5 border-t px-2 pt-1", collapsed && "flex flex-col items-center px-0")}
      >
        {onOpenPalette !== undefined ? (
          <SidebarControl
            testId="sidebar-open-palette"
            label="Command palette"
            shortcut={PALETTE_SHORTCUT}
            icon={<Command aria-hidden="true" />}
            collapsed={collapsed}
            onClick={onOpenPalette}
          />
        ) : null}
        <SidebarControl
          testId="sidebar-login"
          label="Login"
          hint={LOGIN_UNAVAILABLE_HINT}
          icon={<LogIn aria-hidden="true" />}
          collapsed={collapsed}
          disabled
        />
      </ul>

      {/* Recent projects: the landing's own list, five deep. Collapsed, the section is a
          single tooltip-less row of dots — the full list is one click away on the landing. */}
      {collapsed ? null : (
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-2" data-testid="sidebar-recent">
          <h2 className="text-muted-foreground px-2 pb-1 text-[10px] font-semibold tracking-[0.1em] uppercase">
            Recent projects
          </h2>
          <ul className="space-y-0.5">
            {recent.map((project) => (
              <li key={project.id}>
                <button
                  type="button"
                  data-testid={`sidebar-project-${project.id}`}
                  aria-current={activeProjectId === project.id ? "true" : undefined}
                  disabled={projectsUnavailable}
                  onClick={() => onOpenProject(project.id)}
                  className={cn(
                    "flex w-full items-baseline justify-between gap-1 rounded-md px-2 py-1 text-left text-[12.5px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
                    activeProjectId === project.id
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                  )}
                  title={project.name}
                >
                  <span className="truncate">{project.name}</span>
                  <span className="shrink-0 font-mono text-[10px]">
                    {relativeTime(project.updatedAt, now())}
                  </span>
                </button>
              </li>
            ))}
            {recent.length === 0 ? (
              <li className="text-muted-foreground px-2 py-1 text-[11.5px]">
                Nothing yet — create one above.
              </li>
            ) : null}
          </ul>
          {/* The hand-off, not a second list: the directory owns CRUD, the sidebar points at it. */}
          <button
            type="button"
            data-testid="sidebar-all-projects"
            onClick={() => onNavigate("projects")}
            className="text-muted-foreground hover:text-foreground mt-1 inline-flex min-h-7 w-full items-center rounded-md px-2 text-left text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            All projects
          </button>
        </div>
      )}

      <div className={cn("mt-auto border-t px-2 py-2", collapsed && "flex flex-col items-center gap-1 px-0")}>
        <div className={cn("flex items-center gap-1", collapsed ? "flex-col" : "justify-between")}>
          <span className={TOOLTIP_ANCHOR}>
            <IconButton
              testId="sidebar-theme-toggle"
              label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}
              hint={null}
              tone="nav"
              onClick={onToggleTheme}
            >
              {theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
            </IconButton>
            <Tooltip id="sidebar-theme-tip">
              {theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}
            </Tooltip>
          </span>
          {helpUrl !== null ? (
            <span className={TOOLTIP_ANCHOR}>
              <IconButton
                testId="sidebar-help"
                label="Help and documentation"
                hint={null}
                tone="nav"
                onClick={() => window.open(helpUrl, "_blank", "noreferrer")}
              >
                <HelpCircle aria-hidden="true" />
              </IconButton>
              <Tooltip id="sidebar-help-tip">Help and documentation</Tooltip>
            </span>
          ) : (
            <span className={TOOLTIP_ANCHOR}>
              <IconButton testId="sidebar-help" label="Help and documentation" hint={null} tone="nav" disabled>
                <HelpCircle aria-hidden="true" />
              </IconButton>
              <Tooltip id="sidebar-help-tip">Help and documentation</Tooltip>
            </span>
          )}
          {inSheet ? null : (
            <span className={TOOLTIP_ANCHOR}>
              <IconButton
                testId="sidebar-collapse-toggle"
                label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
                hint="Ctrl+B"
                tone="nav"
                onClick={onToggleCollapsed}
              >
                {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
              </IconButton>
              <Tooltip id="sidebar-collapse-tip">
                {collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
              </Tooltip>
            </span>
          )}
        </div>
        {collapsed ? null : (
          <div className="text-muted-foreground flex items-center gap-1 px-2 pt-1.5 font-mono text-[10px]">
            <span data-testid="sidebar-version">v{version}</span>
            {helpUrl !== null ? (
              <a
                href={helpUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:text-foreground ml-auto inline-flex items-center gap-0.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                aria-label="Open the project repository"
              >
                <ExternalLink aria-hidden="true" className="size-3" />
              </a>
            ) : null}
          </div>
        )}
      </div>
    </nav>
  );
}

/** One app-control row: a labelled button expanded, an icon with a tooltip collapsed. */
function SidebarControl({
  testId,
  label,
  hint,
  shortcut,
  icon,
  collapsed,
  disabled = false,
  onClick,
}: {
  testId: string;
  label: string;
  hint?: string;
  shortcut?: string;
  icon: ReactNode;
  collapsed: boolean;
  disabled?: boolean;
  onClick?: () => void;
}): ReactNode {
  const tip = hint ?? (shortcut === undefined ? label : `${label} (${shortcut})`);
  const button = (
    <button
      type="button"
      data-testid={testId}
      aria-label={collapsed ? label : undefined}
      aria-keyshortcuts={shortcut === undefined ? undefined : "Control+K Meta+K"}
      // Expanded, the hint rides as a native title (the label is visible); collapsed, the
      // tooltip below says it, so the title is dropped to avoid two descriptions.
      title={collapsed ? undefined : hint}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        collapsed ? "justify-center px-0" : "justify-start",
        "text-muted-foreground enabled:hover:bg-sidebar-accent/60 enabled:hover:text-sidebar-accent-foreground",
      )}
    >
      {icon}
      {collapsed ? null : <span className="min-w-0 flex-1 truncate text-left">{label}</span>}
      {collapsed || shortcut === undefined ? null : (
        <kbd className="font-mono text-[10px]">{shortcut}</kbd>
      )}
    </button>
  );
  if (!collapsed) return <li>{button}</li>;
  return (
    <li className={TOOLTIP_ANCHOR}>
      {button}
      <Tooltip id={`${testId}-tip`}>{tip}</Tooltip>
    </li>
  );
}
