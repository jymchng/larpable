/**
 * The application sidebar — the one navigation component (UI PRD §3.1, IA remediation
 * §Navigation).
 *
 * There used to be three: this desktop column, its copy in the phone's "Menu" sheet, and the
 * workspace's own drawer, each with an overlapping subset of rows. Now there is one
 * component and one set of segments, rendered in two presentations:
 *
 * - `rail` — the desktop column on every surface (collapsible to a 48 px icon rail; Ctrl+B).
 * - `sheet` — the same content inside the shell's start-side sheet, below `lg`. Both the
 *   shell header's toggle and the workspace's floating toggle open that one sheet.
 *
 * The segments, top to bottom — each destination appears exactly once:
 *
 * 1. **Navigate** — Home, Projects (with its `+` New project button), Workspace, Templates,
 *    Connectors.
 * 2. **Workspace** — the workspace's own places: Agent, Preview, Files, Terminal, Tools,
 *    Changes, Build output. Rendered everywhere: from another surface a row opens the
 *    workspace at that place; on a phone it is the workspace's stage navigation (the
 *    current stage is `aria-current="location"`); on the desktop, where every pane is on
 *    screen, it jumps (Files and Changes open the inspector, Build output the bottom panel).
 * 3. **Project** — the project the workspace is working on (read-only; switching is the
 *    Projects directory's job).
 * 4. **App** — Command palette, Settings, and the account row: "Login" while signed out, and
 *    the person's own record once signed in (see below). The foot holds the theme toggle,
 *    help, the collapse control and the version.
 *
 * The account row is the only row whose identity changes with state, and it keeps one
 * `data-testid` (`sidebar-login`) across both so anything looking for the entry point finds it:
 *
 * - **Signed out** — a real, enabled button labelled "Login" whenever the shell supplies
 *   `onSignIn`, including when `signInUnavailable` says no provider is usable yet: the row opens
 *   the sign-in screen, which is where there is room to explain why and to offer a retry. The
 *   reason travels in the hint, so the row is honest without being a dead control. It is
 *   disabled only when there is no sign-in to open at all (no `onSignIn`), with a hint saying so.
 * - **Signed in** — the same row becomes the account: the person's short name (or the
 *   email's local part), their photo as an avatar, `data-signed-in="true"`. Pressing it opens
 *   Settings, where the account lives; signing out is the separate `sidebar-sign-out` control
 *   in the row's trailing slot (its own row when the rail is collapsed, because a 48 px row
 *   has no room for a second target), so it is always one press and always reachable.
 *
 * Contracted behaviours: everything is a real `<button>` in DOM order (no roving tabindex);
 * the current surface carries `aria-current="page"` with colour as the second channel only;
 * collapsed controls keep their accessible names and gain tooltips; rows are 44 px on a
 * coarse pointer (and always in the sheet); every row in the sheet dismisses it before it
 * acts (`onDismiss`), so focus returns to whichever toggle opened it.
 */

import {
  Boxes,
  Command,
  ExternalLink,
  FolderKanban,
  Hammer,
  HelpCircle,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  LogIn,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { IconButton } from "@/ui/components/icon-button";
import { Tooltip, TOOLTIP_ANCHOR } from "@/ui/components/tooltip";
import type { ThemeKind } from "@/ui/preferences";
import { STAGE_HINT, STAGE_LABEL, type PaneStage } from "@/ui/stage";
import { SURFACE_HINT, SURFACE_LABEL, type SurfaceKind } from "@/ui/surface";
import { STAGE_ICON } from "@/ui/workspace-nav";
import { cn } from "@/lib/utils";

/** The palette's chord as `use-shortcuts.ts` binds it (Ctrl or Cmd + K). */
export const PALETTE_SHORTCUT = "Ctrl+K";

/**
 * Why the Login row can still be disabled: the shell did not pass `onSignIn`, so this build has
 * no account service wired in. Distinct from the old, now false, "accounts do not exist" — the
 * service is real; this *render* simply has nothing to call.
 */
export const LOGIN_UNAVAILABLE_HINT = "Sign-in is not wired into this build — your work stays in this browser";

/** What the row says when it can sign people in. */
export const LOGIN_HINT = "Sign in to open the workspace";

/** The account as the auth client reports it. Mirrors `GET /auth/me`'s `user`. */
export interface SidebarAccount {
  /** The person's full name, when the provider gave one. */
  name: string | null;
  email: string;
  /** A URL to their photo, when the provider gave one. */
  picture: string | null;
}

/** A primary destination. "templates" is a view of the landing page (scrolled to the gallery). */
export type SidebarNavKind = Exclude<SurfaceKind, "settings"> | "templates";

export interface SidebarNavItem {
  kind: SidebarNavKind;
  label: string;
  hint: string;
}

/** The Navigate segment, exported so tests and the shell agree on the order. */
export const SIDEBAR_NAV: readonly SidebarNavItem[] = [
  { kind: "landing", label: SURFACE_LABEL.landing, hint: SURFACE_HINT.landing },
  { kind: "projects", label: SURFACE_LABEL.projects, hint: SURFACE_HINT.projects },
  { kind: "workspace", label: SURFACE_LABEL.workspace, hint: SURFACE_HINT.workspace },
  { kind: "templates", label: "Templates", hint: "Start from a template" },
  { kind: "connectors", label: SURFACE_LABEL.connectors, hint: SURFACE_HINT.connectors },
];

/** A place inside the workspace: a pane stage, or one of the Tools stage's views. */
export type WorkspaceTarget = PaneStage | "changes" | "build" | "processes";

/** What the Tools stage is showing: its launcher, or the tool the launcher opened. */
export type WorkspaceToolsView = "menu" | "inspector" | "build" | "processes";

/** The workspace's navigation state, as the dashboard reports it. */
export interface WorkspaceNavState {
  stage: PaneStage;
  toolsView: WorkspaceToolsView;
}

interface WorkspaceItem {
  target: WorkspaceTarget;
  label: string;
  hint: string;
  icon: LucideIcon;
}

/** The Workspace segment, in the bottom bar's order with the secondary tools after it. */
export const SIDEBAR_WORKSPACE: readonly WorkspaceItem[] = [
  { target: "agent", label: STAGE_LABEL.agent, hint: STAGE_HINT.agent, icon: STAGE_ICON.agent },
  { target: "preview", label: STAGE_LABEL.preview, hint: STAGE_HINT.preview, icon: STAGE_ICON.preview },
  { target: "files", label: STAGE_LABEL.files, hint: STAGE_HINT.files, icon: STAGE_ICON.files },
  { target: "terminal", label: STAGE_LABEL.terminal, hint: STAGE_HINT.terminal, icon: STAGE_ICON.terminal },
  { target: "tools", label: STAGE_LABEL.tools, hint: STAGE_HINT.tools, icon: STAGE_ICON.tools },
  { target: "changes", label: "Changes", hint: "Files the agent created, edited or deleted", icon: ListChecks },
  { target: "build", label: "Build output", hint: "Status, history and the log of the last build", icon: Hammer },
  { target: "processes", label: "Processes", hint: "Commands running in the guest, and what they printed", icon: Boxes },
];

/** Is `target` the place the workspace is showing right now? One answer per state. */
export function isCurrentWorkspaceTarget(target: WorkspaceTarget, nav: WorkspaceNavState): boolean {
  if (target === "changes") return nav.stage === "tools" && nav.toolsView === "inspector";
  if (target === "build") return nav.stage === "tools" && nav.toolsView === "build";
  if (target === "processes") return nav.stage === "tools" && nav.toolsView === "processes";
  if (target === "tools") return nav.stage === "tools" && nav.toolsView === "menu";
  return nav.stage === target;
}

export interface AppSidebarProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  surface: SurfaceKind;
  /** Navigating to "templates" means: show the landing page scrolled to the gallery. */
  onNavigate: (target: SidebarNavKind) => void;
  onNewProject: () => void;
  onOpenSettings: () => void;
  /** Open the workspace at one of its places (the Workspace segment). */
  onWorkspaceTarget: (target: WorkspaceTarget) => void;
  /** The workspace's current stage, for the sheet's `aria-current`. */
  workspaceNav?: WorkspaceNavState;
  /** The project the workspace is working on, or null before one is open. */
  activeProjectName?: string | null;
  projectsUnavailable?: boolean;
  theme: ThemeKind;
  onToggleTheme: () => void;
  version: string;
  /** The docs URL the help control opens. Real, or the control renders disabled. */
  helpUrl?: string | null;
  /** Open the command palette (listed with its Ctrl+K hint). */
  onOpenPalette?: () => void;
  /**
   * Start the provider round trip (`/auth/google/start`). The account row is enabled only when
   * this is supplied: a build without auth wiring shows the row disabled with an honest hint
   * instead of a button that leads nowhere.
   */
  onSignIn?: () => void;
  /**
   * Why sign-in cannot start *right now*, in the user's words — the account service reported no
   * usable provider (`/auth/providers` → `available: false`), or it could not be reached. A
   * non-empty string disables the row and becomes its hint, which is the difference between
   * "the button is disabled" and "the button is disabled and here is who can fix it". Leave it
   * absent and the row is enabled whenever `onSignIn` is.
   */
  signInUnavailable?: string | null;
  /** The signed-in person, or null/absent while signed out. */
  account?: SidebarAccount | null;
  /** Revoke the session. The `sidebar-sign-out` control is offered only when this is supplied. */
  onSignOut?: () => void;
  /**
   * Called before any row acts. The sheet passes its close here, so navigating from the
   * sheet closes it — a sheet that stays open after a tap must be dismissed twice.
   */
  onDismiss?: () => void;
  /**
   * `rail` (default): the desktop column, collapsible. `sheet`: the same content inside the
   * phone's start-side sheet — always expanded, full width, 44 px rows, and without a
   * collapse control, because the sheet's own close button is the way out.
   */
  presentation?: "rail" | "sheet";
}

const NAV_ICONS: Record<SidebarNavKind, LucideIcon> = {
  landing: Sparkles,
  projects: FolderKanban,
  workspace: LayoutDashboard,
  templates: LayoutTemplate,
  connectors: Plug,
};

export function AppSidebar({
  collapsed: collapsedPreference,
  onToggleCollapsed,
  surface,
  onNavigate,
  onNewProject,
  onOpenSettings,
  onWorkspaceTarget,
  workspaceNav,
  activeProjectName = null,
  projectsUnavailable = false,
  theme,
  onToggleTheme,
  version,
  helpUrl = null,
  onOpenPalette,
  onSignIn,
  signInUnavailable = null,
  account = null,
  onSignOut,
  onDismiss,
  presentation = "rail",
}: AppSidebarProps): ReactNode {
  const inSheet = presentation === "sheet";
  // A sheet is never an icon rail: the preference belongs to the desktop column.
  const collapsed = inSheet ? false : collapsedPreference;
  const act = (go: () => void) => () => {
    onDismiss?.();
    go();
  };
  const inWorkspace = surface === "workspace";
  // Stages are a phone layout's notion: the desktop shows every pane at once, so only the
  // sheet marks one as where the user is.
  const showStageCurrent = inSheet && inWorkspace && workspaceNav !== undefined;
  const row = { collapsed, inSheet };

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
        inSheet ? "min-h-0 w-full flex-1" : "bg-sidebar border-r transition-[width] duration-200 ease-out",
        !inSheet && (collapsed ? "w-12" : "w-[13.5rem]"),
      )}
    >
      {/* Wordmark: the shell's brand. Collapsed, the mark alone; the sheet has its own title. */}
      {inSheet ? null : (
        <div className={cn("flex items-center gap-1.5 px-2 pb-1 pt-2", collapsed && "justify-center px-0")}>
          <span aria-hidden="true" className="size-4 shrink-0 rounded-md" style={{ background: "var(--primary)" }} />
          {collapsed ? null : (
            <span className="d-display text-[15px]" style={{ letterSpacing: "0.01em" }}>
              Larpable
            </span>
          )}
        </div>
      )}

      {/* `overflow-x-hidden` is not cosmetic: `overflow-y: auto` computes `overflow-x` to `auto`
          as well, which makes this column a horizontal scroller too. Nothing in it is wider than
          it — but the collapsed rail's tooltips are `position: absolute` *inside* it, and an
          absolutely-positioned box still counts toward its scrollable overflow: at 47 px wide the
          bubbles pushed the scroll width to 281 px, so a sideways gesture dragged the whole rail
          and left it there. The bubbles are already clipped at the rail's edge (that is what a
          scroll container does in x), so hiding x removes the dead scroll and changes nothing
          that was visible. */}
      <div className={cn("min-h-0 flex-1 overflow-y-auto overflow-x-hidden", !collapsed && "pb-1")}>
        <SidebarSegment testId="sidebar-segment-navigate" label="Navigate" collapsed={collapsed} first>
          {SIDEBAR_NAV.map((item) => {
            const isCurrent = item.kind === surface;
            // Connectors live in the browser, not the guest: they work before the machine boots.
            const disabled = projectsUnavailable && item.kind !== "landing" && item.kind !== "connectors";
            const nav = (
              <SidebarRow
                key={item.kind}
                {...row}
                testId={`sidebar-nav-${item.kind}`}
                label={item.label}
                icon={NAV_ICONS[item.kind]}
                current={isCurrent ? "page" : undefined}
                disabled={disabled}
                onClick={act(() => onNavigate(item.kind))}
                trailing={
                  item.kind === "projects" && !collapsed ? (
                    <NewProjectButton onClick={act(onNewProject)} />
                  ) : undefined
                }
              />
            );
            // Collapsed, the `+` cannot share the icon's 48 px row: it gets its own, right
            // below Projects, so the creation action is still one press away.
            if (item.kind === "projects" && collapsed) {
              return [
                nav,
                <li key="new-project" className={TOOLTIP_ANCHOR}>
                  <NewProjectButton onClick={act(onNewProject)} align="start" />
                </li>,
              ];
            }
            return nav;
          })}
        </SidebarSegment>

        <SidebarSegment testId="sidebar-segment-workspace" label="Workspace" collapsed={collapsed}>
          {SIDEBAR_WORKSPACE.map((item) => (
            <SidebarRow
              key={item.target}
              {...row}
              testId={`sidebar-workspace-${item.target}`}
              label={item.label}
              hint={item.hint}
              icon={item.icon}
              current={
                showStageCurrent && isCurrentWorkspaceTarget(item.target, workspaceNav) ? "location" : undefined
              }
              // Inside the workspace its places are always reachable (the bottom bar's are);
              // from elsewhere they wait for the machine, like the Workspace row itself.
              disabled={projectsUnavailable && !inWorkspace}
              onClick={act(() => onWorkspaceTarget(item.target))}
            />
          ))}
        </SidebarSegment>

        {collapsed ? null : (
          <SidebarSegment testId="sidebar-segment-project" label="Project" collapsed={false}>
            <li
              data-testid="sidebar-project"
              className="truncate px-2 py-1 font-mono text-[12.5px]"
              title={activeProjectName ?? undefined}
            >
              {activeProjectName ?? <span className="text-muted-foreground">No project open</span>}
            </li>
          </SidebarSegment>
        )}

        <SidebarSegment testId="sidebar-segment-app" label="App" collapsed={collapsed}>
          {onOpenPalette !== undefined ? (
            <SidebarRow
              {...row}
              testId="sidebar-open-palette"
              label="Command palette"
              shortcut={PALETTE_SHORTCUT}
              icon={Command}
              onClick={act(onOpenPalette)}
            />
          ) : null}
          <SidebarRow
            {...row}
            testId="sidebar-nav-settings"
            label={SURFACE_LABEL.settings}
            icon={SettingsIcon}
            current={surface === "settings" ? "page" : undefined}
            onClick={act(onOpenSettings)}
          />
          {account === null ? (
            // Signed out. Enabled whenever the shell can start a sign-in at all.
            //
            // It is deliberately NOT disabled just because no provider is usable yet: a control
            // that cannot be pressed tells the person nothing they can act on, and the sign-in
            // screen is where there is room to explain *why* (and to offer the retry). The hint
            // carries the reason for anyone hovering, so the row is honest without being inert.
            // A build with no sign-in wired in at all (`onSignIn` absent) is the one case that
            // disables it, because then there is nothing to open.
            <SidebarRow
              {...row}
              testId="sidebar-login"
              label="Login"
              hint={
                signInUnavailable !== null && signInUnavailable !== ""
                  ? signInUnavailable
                  : onSignIn === undefined
                    ? LOGIN_UNAVAILABLE_HINT
                    : LOGIN_HINT
              }
              icon={LogIn}
              disabled={onSignIn === undefined}
              onClick={onSignIn === undefined ? undefined : act(onSignIn)}
            />
          ) : (
            <>
              {/* Signed in: the same row, now the person. Its one stable test id means a client
                  can find the entry point without knowing whether anyone is signed in. */}
              <SidebarRow
                {...row}
                testId="sidebar-login"
                signedIn
                label={shortAccountName(account)}
                hint={`Signed in as ${account.email}`}
                icon={LogIn}
                avatar={<AccountAvatar account={account} />}
                onClick={act(onOpenSettings)}
                trailing={collapsed || onSignOut === undefined ? undefined : <SignOutButton onClick={act(onSignOut)} />}
              />
              {/* Collapsed, a 48 px row holds one 32 px target: the sign-out control moves to
                  its own row underneath (the same arrangement as Projects' `+`), so signing out
                  is still one press from the rail. */}
              {collapsed && onSignOut !== undefined ? (
                <li className={TOOLTIP_ANCHOR}>
                  {/* `hint={null}`: the bubble below is the tooltip here, and two over one
                      control is one too many (`tooltip.tsx`'s rule). */}
                  <SignOutButton onClick={act(onSignOut)} hint={null} />
                  <Tooltip id="sidebar-sign-out-tip">Sign out</Tooltip>
                </li>
              ) : null}
            </>
          )}
        </SidebarSegment>
      </div>

      <div className={cn("border-t px-2 py-2", collapsed && "flex flex-col items-center gap-1 px-0")}>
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
            <Tooltip id="sidebar-theme-tip" side="top">
              {theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}
            </Tooltip>
          </span>
          <span className={TOOLTIP_ANCHOR}>
            <IconButton
              testId="sidebar-help"
              label="Help and documentation"
              hint={null}
              tone="nav"
              disabled={helpUrl === null}
              onClick={helpUrl === null ? undefined : () => window.open(helpUrl, "_blank", "noreferrer")}
            >
              <HelpCircle aria-hidden="true" />
            </IconButton>
            {/* In the sheet, "end" keeps the bubble inside the panel: right-aligned it fits
                (197 px wide, ending at 280 in a 303 px body), left-aligned it reached 148 px
                past the edge and turned the panel into a horizontal scroller. The desktop
                rail keeps "start" — it is pinned to the left of the viewport, so an end-aligned
                bubble there would hang off the screen entirely. */}
            <Tooltip id="sidebar-help-tip" side="top" align={inSheet ? "end" : "start"}>Help and documentation</Tooltip>
          </span>
          {inSheet ? null : (
            <span className={TOOLTIP_ANCHOR}>
              <IconButton
                testId="sidebar-collapse-toggle"
                label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
                hint="Ctrl+B"
                tone="nav"
                aria-keyshortcuts="Control+B Meta+B"
                onClick={onToggleCollapsed}
              >
                {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
              </IconButton>
              <Tooltip id="sidebar-collapse-tip" side="top" align={collapsed ? "start" : "end"}>
                {collapsed ? "Expand the sidebar" : "Collapse the sidebar"}
              </Tooltip>
            </span>
          )}
        </div>
        {collapsed ? null : (
          <div className="text-muted-foreground flex items-center gap-1 px-2 pt-1.5 font-mono text-[10px] max-lg:text-[12px]">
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

/** The `+` on the Projects row: a compact icon button, named "New project", with a tooltip. */
function NewProjectButton({ onClick, align = "end" }: { onClick: () => void; align?: "start" | "end" }): ReactNode {
  return (
    <span className={TOOLTIP_ANCHOR}>
      <IconButton
        testId="sidebar-new-project"
        label="New project"
        hint={null}
        tone="run"
        onClick={onClick}
        className="size-7"
      >
        <Plus aria-hidden="true" />
      </IconButton>
      <Tooltip id="sidebar-new-project-tip" align={align}>
        New project
      </Tooltip>
    </span>
  );
}

/** The full name the row and its avatar are identified by: the name, or the address. */
function accountName(account: SidebarAccount): string {
  const name = account.name?.trim();
  return name !== undefined && name !== "" ? name : account.email;
}

/**
 * The row's visible label. The rail is 48 px collapsed and 13.5 rem expanded, so a full name
 * would truncate to an ellipsis in both: the first name, or the email's local part.
 */
export function shortAccountName(account: SidebarAccount): string {
  const name = account.name?.trim() ?? "";
  const first = name.split(/\s+/)[0] ?? "";
  if (first !== "") return first;
  const local = account.email.split("@")[0]?.trim() ?? "";
  return local !== "" ? local : account.email;
}

/**
 * The account's picture, or initials, never an empty circle.
 *
 * A remote avatar URL is the one asset on this row that can fail: providers expire them, and an
 * offline tab renders a broken image. `onError` swaps to initials (the same size and shape), so
 * the row always has something in the avatar slot. The image's `alt` is the person's name as
 * the row's owner would say it; the button's own `aria-label` is what a screen reader announces,
 * so the alt is a description and not a second name.
 */
function AccountAvatar({ account }: { account: SidebarAccount }): ReactNode {
  const [broken, setBroken] = useState(false);
  const name = accountName(account);
  const source = account.picture?.trim() ?? "";
  if (source !== "" && !broken) {
    return (
      <img
        data-testid="sidebar-account-avatar"
        src={source}
        alt={name}
        // A person's photo is not decorative content to be lazy about, but 20 px is not worth a
        // blocking request either.
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="size-5 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span
      data-testid="sidebar-account-initials"
      aria-hidden="true"
      className="bg-sidebar-accent text-sidebar-accent-foreground flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
    >
      {initials(name)}
    </span>
  );
}

/** "Priya Sharma" → "PS"; "priya@example.test" → "P"; capped at two characters. */
export function initials(value: string): string {
  const words = value
    .replace(/[^\p{L}\p{N}@.\s_-]/gu, " ")
    .split(/[\s._-]+|@/u)
    .filter((word) => word !== "");
  const letters = words.slice(0, 2).map((word) => [...word][0] ?? "");
  const joined = letters.join("").toUpperCase();
  return joined === "" ? "?" : joined;
}

/** Sign out: a sibling control on the account row, never nested inside its button. */
function SignOutButton({ onClick, hint }: { onClick: () => void; hint?: string | null }): ReactNode {
  // No size override: `IconButton` already paints 32 px and carries the 44 px tap target below
  // `lg`, and signing out is not an action to make small on a phone.
  return (
    <IconButton testId="sidebar-sign-out" label="Sign out" hint={hint} tone="muted" onClick={onClick}>
      <LogOut aria-hidden="true" />
    </IconButton>
  );
}

/** A captioned group of rows. Collapsed, the caption is a hairline: the icons carry it. */
function SidebarSegment({
  testId,
  label,
  collapsed,
  first = false,
  children,
}: {
  testId: string;
  label: string;
  collapsed: boolean;
  first?: boolean;
  children: ReactNode;
}): ReactNode {
  const headingId = `${testId}-heading`;
  return (
    <section
      data-testid={testId}
      aria-labelledby={collapsed ? undefined : headingId}
      aria-label={collapsed ? label : undefined}
      className={cn("px-2 pt-1.5", !first && "mt-1 border-t", collapsed && "px-0")}
    >
      {collapsed ? null : (
        <h2
          id={headingId}
          className="text-muted-foreground px-2 pb-0.5 text-[10px] font-semibold tracking-[0.1em] uppercase max-lg:text-[12px]"
        >
          {label}
        </h2>
      )}
      <ul className={cn("space-y-0.5", collapsed && "flex flex-col items-center")}>{children}</ul>
    </section>
  );
}

/**
 * One row: a labelled button expanded, an icon with a tooltip collapsed. `trailing` is a
 * sibling control on the same row (the Projects row's `+`), never nested in the button.
 */
function SidebarRow({
  testId,
  label,
  hint,
  shortcut,
  icon: Icon,
  current,
  collapsed,
  inSheet,
  disabled = false,
  onClick,
  trailing,
  signedIn = false,
  avatar,
}: {
  testId: string;
  label: string;
  hint?: string;
  shortcut?: string;
  icon: LucideIcon;
  current?: "page" | "location";
  collapsed: boolean;
  inSheet: boolean;
  disabled?: boolean;
  onClick?: () => void;
  trailing?: ReactNode;
  /**
   * Marks the row as the signed-in account. The row already looks different (it carries a
   * face); this puts the difference in the DOM for a test, a stylesheet or an automated
   * click-through to read.
   */
  signedIn?: boolean;
  /** Drawn in place of the icon — the account's photo or initials. */
  avatar?: ReactNode;
}): ReactNode {
  const tip = hint ?? (shortcut === undefined ? label : `${label} (${shortcut})`);
  const button = (
    <button
      type="button"
      data-testid={testId}
      // Only present when signed in, so `[data-signed-in="true"]` is a positive statement about
      // the account row and never a claim about some other row.
      data-signed-in={signedIn ? "true" : undefined}
      aria-current={current}
      aria-label={collapsed ? label : undefined}
      aria-keyshortcuts={shortcut === undefined ? undefined : "Control+K Meta+K"}
      // Expanded, the hint rides as a native title (the label is visible); collapsed, the
      // tooltip below says it, so the title is dropped to avoid two descriptions.
      title={collapsed ? undefined : hint}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        inSheet ? "min-h-11 text-[14px]" : "min-h-9 text-[13px] pointer-coarse:min-h-11",
        collapsed ? "justify-center px-0" : "justify-start",
        current !== undefined
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-muted-foreground enabled:hover:bg-sidebar-accent/60 enabled:hover:text-sidebar-accent-foreground",
      )}
    >
      {/* The account row draws a face where every other row draws its icon: the rail is 48 px
          collapsed, so the avatar *is* the row's identity there. */}
      {avatar ?? <Icon aria-hidden="true" />}
      {collapsed ? null : (
        <span data-testid={`${testId}-label`} className="min-w-0 flex-1 truncate text-left">
          {label}
        </span>
      )}
      {collapsed || shortcut === undefined ? null : <kbd className="font-mono text-[10px]">{shortcut}</kbd>}
    </button>
  );
  if (collapsed) {
    return (
      <li className={TOOLTIP_ANCHOR}>
        {button}
        <Tooltip id={`${testId}-tip`}>{tip}</Tooltip>
      </li>
    );
  }
  if (trailing !== undefined) {
    return (
      <li className="flex items-center gap-0.5">
        {button}
        {trailing}
      </li>
    );
  }
  return <li>{button}</li>;
}
