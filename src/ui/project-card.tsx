/**
 * One project as the landing page and the Projects page show it.
 *
 * The card uses *actual project metadata* — the name, the template it was created from,
 * the file count the store keeps, the last-modified time — and paints a purposeful
 * placeholder where a preview would go. A real thumbnail would need a screenshot service
 * this app does not have; a letter block names the template instead of pretending, which
 * is the IA remediation's "honest fallback" rule.
 *
 * The secondary actions live in one overflow menu rather than permanently on every card:
 * with six cards on screen, two icon buttons per card was six actions nobody was about to
 * take competing with the one action they were (open). Rename and delete keep their
 * testids — only their address changed. Delete needs the same two presses it has always
 * used, because it deletes files, and there is no undo.
 */

import { Check, FileText, MoreVertical, Pencil, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ProjectMetadata } from "@/projects/store";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Input } from "@/ui/components/input";
import { relativeTime } from "@/ui/project-time";
import { frameworkLabelForTemplate } from "@/ui/templates";
import { cn } from "@/lib/utils";

export interface ProjectCardProps {
  project: ProjectMetadata;
  /** True while a manager action is running; the card's controls wait rather than double-fire. */
  busy?: boolean;
  disabled?: boolean;
  /** The open project, marked so the directory reads "which one am I in". */
  active?: boolean;
  onOpen: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  /** Injectable clock so "saved 2 minutes ago" is a fixed sentence in tests. */
  now?: () => number;
}

export function ProjectCard({
  project,
  busy = false,
  disabled = false,
  active = false,
  onOpen,
  onRename,
  onRemove,
  now = Date.now,
}: ProjectCardProps): ReactNode {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(project.name);
  const [confirming, setConfirming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLDivElement | null>(null);

  // Click outside closes the overflow menu; the anchor div is the "not outside" boundary.
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (menuAnchor.current !== null && !menuAnchor.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menuOpen]);

  const submitRename = (): void => {
    const name = editName.trim();
    if (name.length === 0 || name === project.name) {
      setEditing(false);
      return;
    }
    onRename(project.id, name);
    setEditing(false);
  };

  return (
    <li
      data-testid="project-card"
      data-project={project.id}
      data-active={active ? "true" : "false"}
      className={cn(
        "bg-card group flex flex-col overflow-hidden rounded-[var(--radius-card)] border shadow-xs transition-shadow hover:shadow-md",
        active && "border-primary/60",
      )}
    >
      {/* The placeholder art: the template's initial on the app's gradient. Decorative, so
          it is `aria-hidden`; the name below is the card's accessible identity. */}
      <div
        aria-hidden="true"
        className="from-primary/15 via-chart-5/15 flex h-24 items-center justify-center bg-gradient-to-br to-transparent"
      >
        <span className="bg-primary/10 text-primary flex size-12 items-center justify-center rounded-xl text-lg font-semibold">
          {project.name.slice(0, 1).toUpperCase()}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 p-3">
        {editing ? (
          <form
            data-testid="project-card-rename-form"
            onSubmit={(event) => {
              event.preventDefault();
              submitRename();
            }}
            className="flex items-center gap-1"
          >
            <Input
              data-testid="project-card-rename-input"
              aria-label={`New name for ${project.name}`}
              value={editName}
              autoFocus
              onChange={(event) => setEditName(event.target.value)}
            />
            <IconButton
              testId={`project-card-rename-save-${project.id}`}
              label={`Save the new name for ${project.name}`}
              tone="run"
              type="submit"
              disabled={editName.trim().length === 0}
            >
              <Check aria-hidden="true" />
            </IconButton>
            <IconButton
              testId={`project-card-rename-cancel-${project.id}`}
              label="Keep the old name"
              tone="muted"
              onClick={() => setEditing(false)}
            >
              <X aria-hidden="true" />
            </IconButton>
          </form>
        ) : (
          <div className="flex items-start justify-between gap-1">
            <button
              type="button"
              data-testid="project-card-open"
              aria-label={`Open ${project.name}`}
              disabled={disabled || busy}
              onClick={() => onOpen(project.id)}
              className="min-w-0 flex-1 truncate rounded text-left text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              title={project.name}
            >
              {project.name}
            </button>
            <div ref={menuAnchor} className="relative shrink-0">
              <IconButton
                testId={`project-card-menu-${project.id}`}
                label={`More actions for ${project.name}`}
                hint="Rename or delete this project"
                tone="muted"
                disabled={disabled || busy}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                onClick={() => setMenuOpen((open) => !open)}
              >
                <MoreVertical aria-hidden="true" />
              </IconButton>
              {menuOpen ? (
                <div
                  role="menu"
                  aria-label={`Actions for ${project.name}`}
                  data-testid={`project-card-menu-list-${project.id}`}
                  className="bg-popover text-popover-foreground absolute top-full right-0 z-30 mt-1 w-40 overflow-hidden rounded-lg border shadow-lg"
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid={`project-card-rename-${project.id}`}
                    onClick={() => {
                      setMenuOpen(false);
                      setEditName(project.name);
                      setEditing(true);
                    }}
                    className="flex min-h-9 w-full items-center gap-2 px-2 text-[12.5px] outline-none transition-colors hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50 [&_svg]:size-3.5 [&_svg]:shrink-0"
                  >
                    <Pencil aria-hidden="true" />
                    Rename
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid={`project-card-delete-${project.id}`}
                    onClick={() => {
                      setMenuOpen(false);
                      setConfirming(true);
                    }}
                    className="text-destructive flex min-h-9 w-full items-center gap-2 px-2 text-[12.5px] outline-none transition-colors hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50 [&_svg]:size-3.5 [&_svg]:shrink-0"
                  >
                    <Trash2 aria-hidden="true" />
                    Delete
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        )}

        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
          <span className="inline-flex items-center gap-1">
            <FileText aria-hidden="true" className="size-3" />
            {String(project.fileCount)} {project.fileCount === 1 ? "file" : "files"}
          </span>
          <span aria-hidden="true">·</span>
          <span title={frameworkLabelForTemplate(project.template)}>
            {frameworkLabelForTemplate(project.template)}
          </span>
          <span aria-hidden="true">·</span>
          <span>Updated {relativeTime(project.updatedAt, now())}</span>
        </div>

        {confirming ? (
          <div
            data-testid="project-card-delete-confirm"
            className="mt-auto flex items-center justify-between gap-1 border-t pt-2"
          >
            <span className="text-destructive text-[11px]">Delete it and its files? No undo.</span>
            <span className="flex items-center gap-1">
              <Button
                size="sm"
                variant="destructive"
                data-testid={`project-card-delete-confirm-${project.id}`}
                aria-label={`Delete ${project.name} for good`}
                disabled={disabled || busy}
                onClick={() => {
                  setConfirming(false);
                  onRemove(project.id);
                }}
              >
                Delete
              </Button>
              <Button
                size="sm"
                variant="ghost"
                data-testid={`project-card-delete-cancel-${project.id}`}
                aria-label="Keep it"
                onClick={() => setConfirming(false)}
              >
                Keep
              </Button>
            </span>
          </div>
        ) : (
          <div className="mt-auto pt-1">
            <Button
              size="sm"
              variant="secondary"
              className="w-full"
              data-testid={`project-card-open-button-${project.id}`}
              disabled={disabled || busy}
              onClick={() => onOpen(project.id)}
            >
              Open
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}
