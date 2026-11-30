/**
 * One project as the landing page shows it (UI PRD §5.1, §5.2).
 *
 * The card uses *actual project metadata* — the name, the template it was created from,
 * the file count the store keeps, the last-modified time — and paints a purposeful
 * placeholder where a preview would go (§5.1: "If no preview exists, display a purposeful
 * placeholder rather than an empty image"). A real thumbnail would need a screenshot
 * service this app does not have; a letter block names the template instead of pretending.
 *
 * The actions are the manager's own four: open, rename, delete — and delete needs the
 * same two presses the workspace's project list has always used, because it deletes
 * files, and there is no undo.
 */

import { Check, FileText, Pencil, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ProjectMetadata } from "@/projects/store";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Input } from "@/ui/components/input";
import { relativeTime } from "@/ui/project-switcher";
import { frameworkLabelForTemplate } from "@/ui/templates";

export interface ProjectCardProps {
  project: ProjectMetadata;
  /** True while a manager action is running; the card's controls wait rather than double-fire. */
  busy?: boolean;
  disabled?: boolean;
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
  onOpen,
  onRename,
  onRemove,
  now = Date.now,
}: ProjectCardProps): ReactNode {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(project.name);
  const [confirming, setConfirming] = useState(false);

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
      className="bg-card group flex flex-col overflow-hidden rounded-xl border shadow-xs transition-shadow hover:shadow-md"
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
            <span className="flex shrink-0 items-center">
              <IconButton
                testId={`project-card-rename-${project.id}`}
                label={`Rename ${project.name}`}
                hint="Rename this project"
                tone="muted"
                disabled={disabled || busy}
                onClick={() => {
                  setEditName(project.name);
                  setEditing(true);
                }}
              >
                <Pencil aria-hidden="true" />
              </IconButton>
              <IconButton
                testId={`project-card-delete-${project.id}`}
                label={`Delete ${project.name}`}
                hint="Delete this project and its files"
                tone="stop"
                disabled={disabled || busy}
                onClick={() => setConfirming((value) => !value)}
              >
                <Trash2 aria-hidden="true" />
              </IconButton>
            </span>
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
