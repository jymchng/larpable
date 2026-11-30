/**
 * The workspace's project selector: the chip in the header, and the two surfaces it opens.
 *
 * A workspace that will not say which project it is working on is a terminal with
 * delusions; a workspace that says it but makes switching a trip through another surface
 * is a detour dressed as architecture. The chip answers the first need in one row, and
 * the menu it opens answers the second without leaving the workspace.
 *
 * Two presentations, one body:
 *
 * - **Wide screens** get the app's anchored `Popover` — the same surface the settings cog
 *   uses, so the pattern is one the desktop user already knows.
 * - **Narrow screens** get a bottom `Sheet` — the brief's full-width selection view, with
 *   44 px rows a thumb can land on and the safe area already spent. Which presentation is
 *   live is a media query read as state (`use-media-query`), because choosing between two
 *   components is a React decision the stylesheet cannot make.
 *
 * The menu lists every project newest-first (the caller's order, the one every project
 * surface shares), marks the active one, and keeps the three project-level actions at the
 * bottom where a thumb lands last: open the current project's directory (the Projects
 * surface — the one canonical manager) and start a new one. Renaming and deleting stay
 * on the Projects page on purpose: destructive and editing actions in a quick-switcher
 * are how the wrong row loses a project.
 */

import { ChevronDown, FolderKanban, Loader2, Plus } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import type { ProjectMetadata } from "@/projects/store";
import { Popover } from "@/ui/components/popover";
import { Sheet } from "@/ui/components/sheet";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { useMediaQuery } from "@/ui/use-media-query";
import { cn } from "@/lib/utils";

export interface ProjectSelectorProps {
  projects: readonly ProjectMetadata[];
  activeProjectId: string | null;
  activeProjectName: string | null;
  /** True while a project action runs; rows wait rather than double-fire. */
  busy?: boolean;
  /** True when projects cannot be read (no machine yet) — the menu says so. */
  unavailable?: boolean;
  onOpenProject: (id: string) => void;
  onNewProject: () => void;
  onOpenProjects: () => void;
}

export function ProjectSelector({
  projects,
  activeProjectId,
  activeProjectName,
  busy = false,
  unavailable = false,
  onOpenProject,
  onNewProject,
  onOpenProjects,
}: ProjectSelectorProps): ReactNode {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement | null>(null);
  // Wide screens anchor a popover to the chip; narrow screens open the full-width sheet.
  // `md` because a tablet in portrait has the room for an anchored menu, and a phone in
  // landscape (844 px) still holds it like a phone.
  const wide = useMediaQuery("(min-width: 768px)");

  const label = activeProjectName ?? "No project";
  const close = () => setOpen(false);
  const pick = (id: string) => {
    close();
    onOpenProject(id);
  };

  return (
    <div ref={anchor} className="relative flex min-w-0 items-center">
      <button
        type="button"
        data-testid="project-selector"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          TOUCH_TARGET_BLOCK,
          "text-foreground/90 hover:bg-accent flex min-h-9 max-w-[13rem] min-w-0 items-center gap-1 rounded-md px-1.5 text-[12.5px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        )}
      >
        <FolderKanban aria-hidden="true" className="text-primary size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
      </button>

      <ProjectMenu
        id="project-menu"
        title="Projects"
        variant={wide ? "popover" : "sheet"}
        open={open}
        onClose={close}
        anchorRef={anchor}
        projects={projects}
        activeProjectId={activeProjectId}
        busy={busy}
        unavailable={unavailable}
        onOpenProject={pick}
        onOpenProjects={() => {
          close();
          onOpenProjects();
        }}
        onNewProject={() => {
          close();
          onNewProject();
        }}
      />
    </div>
  );
}

interface ProjectMenuProps {
  id: string;
  title: string;
  variant: "popover" | "sheet";
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  projects: readonly ProjectMetadata[];
  activeProjectId: string | null;
  busy: boolean;
  unavailable: boolean;
  onOpenProject: (id: string) => void;
  onOpenProjects: () => void;
  onNewProject: () => void;
}

/** The one menu body, in whichever surface the viewport asked for. */
function ProjectMenu({
  id,
  title,
  variant,
  open,
  onClose,
  anchorRef,
  projects,
  activeProjectId,
  busy,
  unavailable,
  onOpenProject,
  onOpenProjects,
  onNewProject,
}: ProjectMenuProps): ReactNode {
  const body = (
    <ProjectMenuBody
      projects={projects}
      activeProjectId={activeProjectId}
      busy={busy}
      unavailable={unavailable}
      onOpenProject={onOpenProject}
      onOpenProjects={onOpenProjects}
      onNewProject={onNewProject}
    />
  );

  if (variant === "sheet") {
    return (
      <Sheet title={title} open={open} onClose={onClose} anchorRef={anchorRef}>
        {body}
      </Sheet>
    );
  }

  return (
    <Popover id={id} title={title} open={open} onClose={onClose} anchorRef={anchorRef}>
      {body}
    </Popover>
  );
}

function ProjectMenuBody({
  projects,
  activeProjectId,
  busy,
  unavailable,
  onOpenProject,
  onOpenProjects,
  onNewProject,
}: Omit<ProjectMenuProps, "id" | "title" | "variant" | "open" | "onClose" | "anchorRef">): ReactNode {
  return (
    <div className="space-y-1">
      {busy ? (
        <p data-testid="project-menu-busy" className="text-muted-foreground flex items-center gap-1.5 px-1 py-1 text-[12px]">
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
          Working on the project…
        </p>
      ) : null}

      {unavailable ? (
        <p data-testid="project-menu-unavailable" className="text-muted-foreground px-1 py-1 text-[11.5px]">
          Projects live in the Linux machine's storage, so the list waits until the environment is ready.
        </p>
      ) : projects.length === 0 ? (
        <p data-testid="project-menu-empty" className="text-muted-foreground px-1 py-1 text-[11.5px]">
          No projects yet. The first prompt or template makes one.
        </p>
      ) : (
        <ul data-testid="project-menu-list" className="space-y-px">
          {projects.map((project) => {
            const active = project.id === activeProjectId;
            return (
              <li key={project.id}>
                <button
                  type="button"
                  data-testid="project-menu-row"
                  data-selected={active ? "true" : "false"}
                  aria-pressed={active}
                  onClick={() => onOpenProject(project.id)}
                  className={cn(
                    TOUCH_TARGET_BLOCK,
                    "flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-[13px] transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    active
                      ? "bg-accent text-foreground"
                      : "text-foreground/85 hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate text-left" title={project.name}>
                    {project.name}
                  </span>
                  <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
                    {String(project.fileCount)} files
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex items-center gap-1 border-t pt-1.5">
        <MenuAction testId="project-menu-new" icon={<Plus aria-hidden="true" />} label="New project" onClick={onNewProject} />
        <MenuAction testId="project-menu-manage" icon={<FolderKanban aria-hidden="true" />} label="All projects" onClick={onOpenProjects} />
      </div>
    </div>
  );
}

/** The menu's footer actions: compact on the desktop, thumb-sized by the sheet's rows. */
function MenuAction({
  icon,
  label,
  onClick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  testId: string;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={cn(
        TOUCH_TARGET_BLOCK,
        "text-muted-foreground hover:bg-accent hover:text-foreground flex min-h-9 flex-1 items-center justify-center gap-1 rounded-md border px-2 py-1 text-[12px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
      )}
    >
      <span className="[&_svg]:size-3.5">{icon}</span>
      {label}
    </button>
  );
}
