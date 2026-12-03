/**
 * Projects: the one canonical project directory.
 *
 * Before this page the app answered "where do I manage my projects?" three ways: the
 * landing page's cards (with rename and delete), the sidebar's recent rows (open only),
 * and a retired project-switcher component that no surface mounted. The IA remediation
 * makes this page the one destination — every project, with search, two viewing
 * densities and the manager's own actions. The sidebar's Projects row and the landing's
 * hero shortcut hand off here; neither keeps a second, recent-projects copy of the list.
 *
 * What this page deliberately does *not* do: re-implement project CRUD. Opening, renaming
 * and deleting call the same callbacks the landing page receives from `App`; this module
 * adds presentation (search, grid/list, metadata) and nothing else.
 */

import { LayoutGrid, List, Plus, Search, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import type { ProjectMetadata } from "@/projects/store";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Input } from "@/ui/components/input";
import { Tooltip, TOOLTIP_ANCHOR } from "@/ui/components/tooltip";
import { ProjectCard } from "@/ui/project-card";
import { relativeTime } from "@/ui/project-time";
import { frameworkLabelForTemplate } from "@/ui/templates";
import { cn } from "@/lib/utils";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

/** The two viewing densities a directory of projects needs. */
export type ProjectsViewKind = "grid" | "list";

export interface ProjectsPageProps {
  /** The store's metadata, newest first — the caller's sort, shared with every other list. */
  projects: readonly ProjectMetadata[];
  /** True while a project action is running; the controls wait rather than double-fire. */
  projectsBusy?: boolean;
  /** True when projects cannot be managed (no machine yet) — the list stays, actions wait. */
  projectsUnavailable?: boolean;
  /** The last action's failure, printed once under the list. */
  projectsError?: string | null;
  /** The active project, named by the rows' current-state marker. */
  activeProjectId?: string | null;
  onOpenProject: (id: string) => void;
  onRenameProject: (id: string, name: string) => void;
  onRemoveProject: (id: string) => void;
  /** Injectable clock so "saved 2 minutes ago" is a fixed sentence in tests. */
  now?: () => number;
  /** The creation action, for the empty state's one next step. */
  onNewProject?: () => void;
}

export function ProjectsPage({
  projects,
  projectsBusy = false,
  projectsUnavailable = false,
  projectsError = null,
  activeProjectId = null,
  onOpenProject,
  onRenameProject,
  onRemoveProject,
  now = Date.now,
  onNewProject,
}: ProjectsPageProps): ReactNode {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<ProjectsViewKind>("grid");

  // The search narrows the caller's (already sorted) list; it never re-sorts it, so the
  // directory's order is the store's order whatever the query is.
  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      needle.length === 0
        ? projects
        : projects.filter((project) => project.name.toLowerCase().includes(needle)),
    [projects, needle],
  );

  return (
    <div data-testid="projects-page" aria-label="Projects" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl px-4 pb-16 pt-8">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="d-display text-foreground text-[1.55rem]">Projects</h1>
            <p className="text-muted-foreground mt-0.5 text-[12.5px]">
              Everything you have built, saved in this browser.
            </p>
          </div>
          {onNewProject !== undefined ? (
            // A compact `+`: the page's one creation action, named for a screen reader and
            // described by a tooltip for the eye — the same control the sidebar's Projects
            // row carries.
            <span className={TOOLTIP_ANCHOR}>
              <IconButton
                testId="projects-new"
                label="New project"
                hint={null}
                tone="run"
                onClick={onNewProject}
                className="border"
              >
                <Plus aria-hidden="true" />
              </IconButton>
              <Tooltip id="projects-new-tip" align="end">New project</Tooltip>
            </span>
          ) : null}
        </div>

        <div className="mb-4 flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <Search
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2"
            />
            <Input
              data-testid="projects-search"
              aria-label="Search projects by name"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search projects…"
              spellCheck={false}
              className="pl-7"
            />
            {query.length > 0 ? (
              <button
                type="button"
                data-testid="projects-search-clear"
                aria-label="Clear the search"
                onClick={() => setQuery("")}
                // `absolute` is kept below `lg` too (the hit margin comes from `::after`, not from
                // `tap-target`'s own `position`, which would otherwise win over it there).
                className="text-muted-foreground hover:text-foreground absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 items-center justify-center rounded outline-none after:absolute after:-inset-3 after:content-[''] focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:size-9"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            ) : null}
          </div>

          <div
            role="group"
            aria-label="Project view"
            data-testid="projects-view-toggle"
            className="flex items-center gap-0.5 rounded-md border p-0.5"
          >
            {(
              [
                { kind: "grid", label: "Grid view", icon: <LayoutGrid aria-hidden="true" /> },
                { kind: "list", label: "List view", icon: <List aria-hidden="true" /> },
              ] as const
            ).map((candidate) => (
              <button
                key={candidate.kind}
                type="button"
                data-testid={`projects-view-${candidate.kind}`}
                aria-pressed={view === candidate.kind}
                aria-label={candidate.label}
                title={candidate.label}
                onClick={() => setView(candidate.kind)}
                className={cn(
                  TOUCH_TARGET_BLOCK,
                  "inline-flex min-h-7 min-w-7 items-center justify-center rounded px-1.5 outline-none max-lg:min-w-9 transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4",
                  view === candidate.kind
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {candidate.icon}
              </button>
            ))}
          </div>
        </div>

        {projectsUnavailable ? (
          <p
            data-testid="projects-unavailable"
            role="status"
            className="bg-card/60 rounded-xl border border-dashed px-4 py-8 text-center text-[12.5px]"
          >
            Projects are available once the Linux environment is ready — the workspace keeps
            them in the guest's filesystem.
          </p>
        ) : visible.length === 0 ? (
          <div
            data-testid="projects-empty"
            className="bg-card/60 rounded-xl border border-dashed px-4 py-8 text-center"
          >
            <p className="text-[13px] font-medium">
              {needle.length === 0 ? "No projects yet" : `No project matches “${query}”.`}
            </p>
            <p className="text-muted-foreground mx-auto mt-1 max-w-[46ch] text-[12px]">
              {needle.length === 0
                ? "Describe a website on Home, or pick a template — your project appears here, and everything in it is saved in this browser."
                : "Search matches project names. Clear the query to see every project."}
            </p>
            {needle.length === 0 && onNewProject !== undefined ? (
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                data-testid="projects-empty-new"
                onClick={onNewProject}
              >
                Create your first project
              </Button>
            ) : null}
          </div>
        ) : view === "grid" ? (
          <ul
            data-testid="projects-grid"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
          >
            {visible.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                busy={projectsBusy}
                disabled={projectsUnavailable}
                active={activeProjectId === project.id}
                onOpen={onOpenProject}
                onRename={onRenameProject}
                onRemove={onRemoveProject}
                now={now}
              />
            ))}
          </ul>
        ) : (
          <ul data-testid="projects-list" className="space-y-1">
            {visible.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                busy={projectsBusy}
                disabled={projectsUnavailable}
                active={activeProjectId === project.id}
                onOpen={onOpenProject}
                now={now}
              />
            ))}
          </ul>
        )}

        {projectsError !== null ? (
          <p role="alert" data-testid="projects-error" className="text-destructive mt-2 text-[12px]">
            {projectsError}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One project as a directory row: the list view's compact counterpart to the card.
 *
 * It is deliberately *not* the card squeezed into a row — a row has no room for a rename
 * form or a delete confirmation, so it offers open (and shows the same metadata), and the
 * destructive actions live on the card and nowhere else. One delete flow, per the IA rule
 * that a destructive action has one implementation.
 */
function ProjectRow({
  project,
  busy,
  disabled,
  active,
  onOpen,
  now,
}: {
  project: ProjectMetadata;
  busy: boolean;
  disabled: boolean;
  active: boolean;
  onOpen: (id: string) => void;
  now: () => number;
}): ReactNode {
  return (
    <li data-testid="projects-row" data-project={project.id}>
      <button
        type="button"
        data-testid="projects-row-open"
        aria-current={active ? "true" : undefined}
        disabled={disabled || busy}
        onClick={() => onOpen(project.id)}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          active ? "border-primary/60 bg-primary/5" : "hover:bg-muted/40",
        )}
      >
        <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-lg text-sm font-semibold">
          {project.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{project.name}</span>
          <span className="text-muted-foreground block truncate text-[11px]">
            {frameworkLabelForTemplate(project.template)} · {String(project.fileCount)}{" "}
            {project.fileCount === 1 ? "file" : "files"}
          </span>
        </span>
        <span className="text-muted-foreground shrink-0 font-mono text-[10.5px]">
          Updated {relativeTime(project.updatedAt, now())}
        </span>
      </button>
    </li>
  );
}
