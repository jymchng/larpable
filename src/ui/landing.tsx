/**
 * The landing page: the Lovable-style creation experience (UI PRD §4).
 *
 * One column, no panes: a welcome heading, the composer, the suggestions, the templates
 * and the recent projects, in that order — the order a first-time visitor needs. The
 * page is deliberately free of machine chrome: the boot state lives in the shell's header
 * indicator, the toasts carry build events, and the composer's disabled states explain
 * only what the *composer* needs.
 *
 * The empty state (§5.4) matters as much as the populated one: with no projects the grid
 * does not render at all, and its place is taken by a short sentence pointing at the
 * composer and the templates, so "you have no projects" is never the only thing on screen.
 */

import { Sparkles } from "lucide-react";
import type { ReactNode } from "react";

import { ProjectCard } from "@/ui/project-card";
import { PromptComposer } from "@/ui/prompt-composer";
import { SUGGESTED_PROMPTS } from "@/ui/suggestions";
import { TemplateGallery } from "@/ui/template-gallery";
import type { TemplateDef } from "@/ui/templates";
import type { ProjectMetadata } from "@/projects/store";
import { cn } from "@/lib/utils";

export interface LandingProps {
  /** The composer's draft, owned by the caller so the workspace's composer can inherit it. */
  draft: string;
  onDraftChange: (draft: string) => void;
  /** The whole creation action: name, create, navigate, send. The landing does not know the steps. */
  onSubmitPrompt: (prompt: string) => void;
  onCreateTemplate: (template: TemplateDef) => void;
  onOpenProject: (id: string) => void;
  onRenameProject: (id: string, name: string) => void;
  onRemoveProject: (id: string) => void;
  /** Open the canonical Projects directory (the "view all" hand-off). */
  onViewAllProjects?: () => void;
  /** The store's metadata, already sorted by the caller (newest first). */
  projects: readonly ProjectMetadata[];
  /** True while a project action is running. */
  projectsBusy?: boolean;
  /** True when projects cannot be managed (no machine yet) — the list stays, actions wait. */
  projectsUnavailable?: boolean;
  /** The last action's failure, printed once under the grid. */
  projectsError?: string | null;
  /** The machine's one-line state for the composer's context line, or null to print nothing. */
  environmentNote?: string | null;
  autoFocusComposer?: boolean;
  composerBusy?: boolean;
}

/** Projects newest-first, the dashboard's own order (§5.3's default sort). */
export function byRecentlyUpdated(a: ProjectMetadata, b: ProjectMetadata): number {
  return b.updatedAt - a.updatedAt;
}

export function Landing({
  draft,
  onDraftChange,
  onSubmitPrompt,
  onCreateTemplate,
  onOpenProject,
  onRenameProject,
  onRemoveProject,
  onViewAllProjects,
  projects,
  projectsBusy = false,
  projectsUnavailable = false,
  projectsError = null,
  environmentNote = null,
  autoFocusComposer = false,
  composerBusy = false,
}: LandingProps): ReactNode {
  const recent = [...projects].sort(byRecentlyUpdated).slice(0, 6);

  return (
    <div
      data-testid="landing-surface"
      className="min-h-0 flex-1 overflow-y-auto"
      aria-label="Create a website"
    >
      <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-8 sm:pt-14">
        {/* Welcome (§4.2): one heading, one sentence, no marketing paragraphs. */}
        <div className="mb-6 text-center">
          <span
            aria-hidden="true"
            className="mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl bg-gradient-to-br from-primary via-chart-5 to-primary shadow-[0_0_24px_-4px] shadow-primary/50"
          >
            <Sparkles className="size-5 text-primary-foreground" />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">
            What would you like to build today?
          </h1>
          <p className="text-muted-foreground mx-auto mt-2 max-w-[52ch] text-[13.5px] leading-relaxed">
            Describe a website and an autonomous agent builds it for you — real files, real
            commands, a live preview, all inside your browser.
          </p>
        </div>

        <PromptComposer
          testId="landing-composer"
          size="hero"
          value={draft}
          onValueChange={onDraftChange}
          onSubmit={onSubmitPrompt}
          autoFocus={autoFocusComposer}
          busy={composerBusy}
        />

        {environmentNote !== null ? (
          <p
            data-testid="landing-environment-note"
            role="status"
            className="text-muted-foreground mt-2 text-center text-[11.5px]"
          >
            {environmentNote}
          </p>
        ) : null}

        {/* Suggested prompts (§4.4): chips that fill the composer. They never submit. */}
        <section aria-label="Suggested ideas" className="mt-6" data-testid="suggested-prompts">
          <h2 className="text-muted-foreground mb-2 text-[11px] font-semibold tracking-[0.1em] uppercase">
            Suggested ideas
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTED_PROMPTS.map((suggestion) => (
              <button
                key={suggestion.id}
                type="button"
                data-testid={`suggestion-${suggestion.id}`}
                disabled={projectsUnavailable}
                onClick={() => onDraftChange(suggestion.prompt)}
                className={cn(
                  "bg-card text-muted-foreground hover:border-primary/50 hover:text-foreground rounded-full border px-3 py-1.5 text-[12px] font-medium shadow-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
                )}
                title={suggestion.prompt}
              >
                {suggestion.label}
              </button>
            ))}
          </div>
        </section>

        <div className="my-8" />

        <TemplateGallery onCreate={onCreateTemplate} disabled={projectsUnavailable} />

        {/* Recent projects (§5.1): the store's metadata, newest first — a curated section
            of the same cards the Projects page renders, with a hand-off to the directory
            rather than a second project manager. */}
        <section aria-label="Recent projects" className="mt-8" data-testid="recent-projects">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-muted-foreground text-[11px] font-semibold tracking-[0.1em] uppercase">
              Recent projects
            </h2>
            {projectsUnavailable ? (
              <span className="text-muted-foreground text-[11px]">Available when Linux is ready</span>
            ) : onViewAllProjects !== undefined ? (
              <button
                type="button"
                data-testid="landing-view-all-projects"
                onClick={onViewAllProjects}
                className="text-muted-foreground hover:text-foreground inline-flex min-h-7 items-center rounded-md px-1.5 text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                View all projects
              </button>
            ) : null}
          </div>
          {recent.length === 0 ? (
            <div
              data-testid="projects-empty"
              className="bg-card/60 rounded-xl border border-dashed px-4 py-8 text-center"
            >
              <p className="text-[13px] font-medium">No projects yet</p>
              <p className="text-muted-foreground mx-auto mt-1 max-w-[46ch] text-[12px]">
                Describe a website above, or pick a template — your project appears here, and
                everything in it is saved in this browser.
              </p>
            </div>
          ) : (
            <>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {recent.map((project) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    busy={projectsBusy}
                    disabled={projectsUnavailable}
                    onOpen={onOpenProject}
                    onRename={onRenameProject}
                    onRemove={onRemoveProject}
                  />
                ))}
              </ul>
              {projectsError !== null ? (
                <p role="alert" data-testid="projects-error" className="text-destructive mt-2 text-[12px]">
                  {projectsError}
                </p>
              ) : null}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
