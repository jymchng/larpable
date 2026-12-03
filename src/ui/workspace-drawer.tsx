/**
 * The workspace's navigation drawer — what the hamburger opens.
 *
 * The bottom bar carries the four destinations a thumb switches between; the drawer
 * carries the *complete* map, because its job is orientation, not switching speed. It
 * answers "where can I go from here?" in one surface: the workspace destinations (with
 * the secondary ones the bar routes through Tools named directly), the project the
 * workspace is working on, and the app-level places a session touches (a new project,
 * the Projects directory, Settings, the theme).
 *
 * Deliberate boundaries:
 *
 * - **No duplication without a reason.** The bar's four appear here too — the drawer is
 *   the map, and a map that omits the main roads is a trap — but each is *the same
 *   destination doing the same thing* through the same `setStage` verb, not a second
 *   navigation system. On a phone the workspace hides the shell's header and surface
 *   switcher (one header bar, not three), so the app destinations those carried — Home,
 *   Connectors, Settings, the command palette — are listed here, under "App".
 * - **App controls live here, not in the header.** The workspace header keeps only the
 *   sidebar toggle, the project chip and the inspector toggle; the command palette, Settings
 *   and Login are rows here whenever the drawer renders (the same three sit in `AppSidebar`
 *   on the desktop, where the header's toggle collapses that sidebar instead).
 * - **Rows, not cards.** The drawer is a menu; hairline groups and spacing do the
 *   structuring, and nothing inside it needs a border of its own.
 * - **It closes on use.** Navigating from the drawer closes it — a drawer that stays
 *   open after a tap makes the user dismiss it twice to see where they arrived.
 * - **44 px rows.** Every row is a touch destination on the device class that opens
 *   drawers; the row height is the floor, not the exception.
 *
 * Presentation is `Sheet` with `side="start"`: one focus, escape and backdrop
 * implementation for both the drawer and the bottom sheets, so the two can never drift.
 */

import {
  Command,
  FolderKanban,
  Hammer,
  Home,
  ListChecks,
  LogIn,
  Plug,
  Plus,
  Settings as SettingsIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Sheet } from "@/ui/components/sheet";
import { STAGE_ICON } from "@/ui/workspace-nav";
import { STAGE_LABEL, WORKSPACE_NAV_STAGES, type PaneStage } from "@/ui/stage";
import { cn } from "@/lib/utils";

/** The palette's chord as `use-shortcuts.ts` binds it (Ctrl or Cmd + K). */
export const PALETTE_SHORTCUT = "Ctrl+K";

/**
 * Why Login is a disabled control: there are no accounts. Projects, settings and keys all
 * live in this browser, so the control says so rather than pretending to sign anyone in.
 */
export const LOGIN_UNAVAILABLE_HINT = "Accounts are not available yet — your work stays in this browser";

export interface WorkspaceDrawerProps {
  open: boolean;
  onClose: () => void;
  /** The hamburger's wrapper, so focus returns to it when the drawer closes. */
  anchorRef?: React.RefObject<HTMLElement | null>;
  stage: PaneStage;
  /** What the Tools stage is showing, so Changes/Build rows can read as "where I am". */
  toolsView: "menu" | "inspector" | "build";
  onStage: (stage: PaneStage) => void;
  /** Show the change explorer (Tools stage, inspector view, Changes tab). */
  onOpenChanges: () => void;
  /** Show the build output (Tools stage, build view). */
  onOpenBuild: () => void;
  onOpenSettings: () => void;
  onNewProject: () => void;
  onOpenProjects: () => void;
  /**
   * The app's Home (the landing surface). Optional so older callers still render; on a phone
   * the workspace hides the shell's header and switcher, so the drawer is where Home lives.
   */
  onOpenHome?: () => void;
  /** The Connectors surface — the shell header's plug, which the workspace hides on a phone. */
  onOpenConnectors?: () => void;
  /** The command palette — the touch way in to what desktop users reach with a shortcut. */
  onOpenPalette?: () => void;
  /** The project the workspace is working on, or null before one is open. */
  activeProjectName: string | null;
  version: string;
}

export function WorkspaceDrawer({
  open,
  onClose,
  anchorRef,
  stage,
  toolsView,
  onStage,
  onOpenChanges,
  onOpenBuild,
  onOpenSettings,
  onNewProject,
  onOpenProjects,
  onOpenHome,
  onOpenConnectors,
  onOpenPalette,
  activeProjectName,
  version,
}: WorkspaceDrawerProps): ReactNode {
  return (
    <Sheet title="Workspace menu" open={open} onClose={onClose} anchorRef={anchorRef} side="start">
      <DrawerGroup label="Workspace">
        {WORKSPACE_NAV_STAGES.map((item) => (
          <DrawerRow
            key={item}
            icon={STAGE_ICON[item]}
            label={STAGE_LABEL[item]}
            active={stage === item}
            onClick={() => {
              onStage(item);
              onClose();
            }}
            testId={`drawer-stage-${item}`}
          />
        ))}
        <DrawerRow
          icon={STAGE_ICON.terminal}
          label={STAGE_LABEL.terminal}
          active={stage === "terminal"}
          onClick={() => {
            onStage("terminal");
            onClose();
          }}
          testId="drawer-stage-terminal"
        />
        <DrawerRow
          icon={ListChecks}
          label="Changes"
          hint="Files the agent created, edited or deleted"
          active={stage === "tools" && toolsView === "inspector"}
          onClick={() => {
            onOpenChanges();
            onClose();
          }}
          testId="drawer-open-changes"
        />
        <DrawerRow
          icon={Hammer}
          label="Build output"
          hint="Status, history and the log of the last build"
          active={stage === "tools" && toolsView === "build"}
          onClick={() => {
            onOpenBuild();
            onClose();
          }}
          testId="drawer-open-build"
        />
      </DrawerGroup>

      <DrawerGroup label="Project">
        <div data-testid="drawer-project" className="px-2 py-1">
          <p className="text-muted-foreground text-[12px] lg:text-[10px] font-semibold tracking-[0.1em] uppercase">
            Current
          </p>
          <p className="truncate font-mono text-[12.5px]" title={activeProjectName ?? undefined}>
            {activeProjectName ?? "No project open"}
          </p>
        </div>
        <DrawerRow icon={Plus} label="New project" onClick={compose(onClose, onNewProject)} testId="drawer-new-project" />
        <DrawerRow
          icon={FolderKanban}
          label="All projects"
          onClick={compose(onClose, onOpenProjects)}
          testId="drawer-open-projects"
        />
      </DrawerGroup>

      <DrawerGroup label="App">
        {onOpenHome !== undefined ? (
          <DrawerRow icon={Home} label="Home" onClick={compose(onClose, onOpenHome)} testId="drawer-open-home" />
        ) : null}
        {onOpenConnectors !== undefined ? (
          <DrawerRow
            icon={Plug}
            label="Connectors"
            onClick={compose(onClose, onOpenConnectors)}
            testId="drawer-open-connectors"
          />
        ) : null}
        {onOpenPalette !== undefined ? (
          <DrawerRow
            icon={Command}
            label="Command palette"
            hint="Search every command"
            shortcut={PALETTE_SHORTCUT}
            onClick={compose(onClose, onOpenPalette)}
            testId="drawer-open-palette"
          />
        ) : null}
        <DrawerRow icon={SettingsIcon} label="Settings" onClick={compose(onClose, onOpenSettings)} testId="drawer-open-settings" />
        {/* Not implemented: no accounts exist, so the row is present but inert, with the reason. */}
        <DrawerRow icon={LogIn} label="Login" hint={LOGIN_UNAVAILABLE_HINT} disabled onClick={noop} testId="drawer-login" />
      </DrawerGroup>

      <p className="text-muted-foreground mt-2 px-2 pb-1 text-right font-mono text-[12px] lg:text-[10px]">v{version}</p>
    </Sheet>
  );
}

const noop = (): void => undefined;

/** Two verbs in one handler, in the order a navigation row needs them: close, then go. */
function compose(onClose: () => void, go: () => void): () => void {
  return () => {
    onClose();
    go();
  };
}

/** A hairline-separated group with a mono caption — the drawer's whole grammar. */
function DrawerGroup({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <section className="border-b py-1.5 last:border-b-0">
      <p className="text-muted-foreground px-2 pb-0.5 text-[12px] lg:text-[10px] font-semibold tracking-[0.1em] uppercase">
        {label}
      </p>
      <ul>{children}</ul>
    </section>
  );
}

function DrawerRow({
  icon: Icon,
  label,
  hint,
  shortcut,
  active = false,
  disabled = false,
  onClick,
  testId,
}: {
  icon: LucideIcon;
  label: string;
  hint?: string;
  /** A keyboard chord shown at the row's end. */
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  testId: string;
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        data-testid={testId}
        data-selected={active ? "true" : "false"}
        aria-pressed={active}
        title={hint}
        disabled={disabled}
        aria-keyshortcuts={shortcut === undefined ? undefined : "Control+K Meta+K"}
        onClick={onClick}
        className={cn(
          "flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 text-[14px] lg:text-[13px] transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
          active
            ? "bg-accent text-foreground [&_svg]:text-primary"
            : "text-foreground/85 hover:bg-accent/60 hover:text-foreground",
        )}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 text-left">{label}</span>
        {shortcut !== undefined ? (
          <kbd className="text-muted-foreground font-mono text-[11px] lg:text-[10px]">{shortcut}</kbd>
        ) : null}
      </button>
    </li>
  );
}
