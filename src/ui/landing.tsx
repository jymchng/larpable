/**
 * The landing page — the product's discovery experience (UI PRD §4, redesigned
 * in the v0.3 Scrolltide overhaul; see docs/design-language.md).
 *
 * One scroll, one story: the hero asks the question and holds the real composer;
 * the pinned assembly stage performs the page's one scroll moment (the studio
 * assembling itself); a quiet section names what the product gives you; the
 * drawn pipeline walks the four steps from prompt to served build; then the
 * functional sections — templates and recent projects — and the closing band,
 * whose CTA walks the visitor back to the composer.
 *
 * The functional contract is unchanged: the same PromptComposer, the same
 * TemplateGallery, the same recent-projects cards (same store, same order),
 * every testid the tests and App wire against. The stage layers are decorative
 * DOM (`aria-hidden`) — the content that matters stays plain.
 *
 * Scrolling happens in THIS element (the shell keeps every surface mounted, so
 * `body` never scrolls); the discovery engine (`src/ui/discovery/`) reads this
 * container from one rAF loop. No scroll library is involved.
 */

import { useEffect, useRef, type ReactNode } from "react";

import { ProjectCard } from "@/ui/project-card";
import { TemplateGallery } from "@/ui/template-gallery";
import type { TemplateDef } from "@/ui/templates";
import type { ProjectMetadata } from "@/projects/store";
import type { ReadinessNotice } from "@/ui/readiness";
import type { ComposerBinding } from "@/ui/prompt-composer";
import {
  AssemblyStage,
  ClosingBand,
  DiscoveryHero,
  FeatureSection,
  PipelineStage,
} from "@/ui/discovery/stages";
import { useReveals } from "@/ui/discovery/hooks";
import { scrollToWithin, startDiscoveryScroll } from "@/ui/discovery/scroll-engine";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { cn } from "@/lib/utils";
import "./discovery/discovery.css";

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
  readinessNotice?: ReadinessNotice | null;
  /** The canonical destinations a readiness notice's actions navigate to. */
  onOpenDiagnostics?: () => void;
  onOpenProviderSettings?: () => void;
  autoFocusComposer?: boolean;
  composerBusy?: boolean;
  /** The full Composer binding (PRD 06 §5); when given it supersedes `draft`/`onSubmitPrompt`. */
  composer?: ComposerBinding;
}

/** Projects newest-first, the dashboard's own order (§5.3's default sort). */
export function byRecentlyUpdated(a: ProjectMetadata, b: ProjectMetadata): number {
  return b.updatedAt - a.updatedAt;
}

/**
 * Hand a keyboard user to an in-page section: scroll it in (unless the user asked for
 * less motion), then focus it, so the jump is announced — not only painted. Environments
 * without `scrollIntoView` (jsdom's harness, the tests) still get the focus half, which
 * is the perceivable one.
 */
function revealSection(section: HTMLElement, reduced: boolean): void {
  if (typeof section.scrollIntoView === "function") {
    section.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }
  section.focus({ preventScroll: true });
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
  readinessNotice = null,
  onOpenDiagnostics,
  onOpenProviderSettings,
  autoFocusComposer = false,
  composerBusy = false,
  composer,
}: LandingProps): ReactNode {
  const recent = [...projects].sort(byRecentlyUpdated).slice(0, 6);
  const scroll = useRef<HTMLDivElement | null>(null);
  const composerArea = useRef<HTMLTextAreaElement | null>(null);
  const templatesSection = useRef<HTMLElement | null>(null);
  const revealsRef = useReveals<HTMLDivElement>();

  // The page's one rAF loop; every stage subscribes through `drive` and stops
  // with the landing. All surfaces stay mounted in the shell, so the guards in
  // `drive` (skip a zero-height container, skip unchanged progress) are what
  // keep this loop cheap while another surface is on screen.
  useEffect(() => startDiscoveryScroll(), []);

  const backToComposer = (): void => {
    const c = scroll.current;
    const reduced =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
    if (c !== null) scrollToWithin(c, 0, reduced);
    composerArea.current?.focus();
  };

  // The hero's early template shortcut (audit PRD §6 P2): an additive in-page jump to the
  // gallery, so a first-run visitor does not have to scroll the whole story to learn that
  // templates exist. The jump is perceivable, not just visual: the section is focused
  // after the scroll, so a keyboard user's next Tab starts *at* the gallery and a screen
  // reader announces where the jump landed. The scroll honours reduced motion.
  const browseTemplates = (): void => {
    const section = templatesSection.current;
    if (section === null) return;
    const reduced =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
    revealSection(section, reduced);
  };

  return (
    <div
      ref={(el) => {
        scroll.current = el;
        revealsRef.current = el;
      }}
      data-testid="landing-surface"
      className="discovery min-h-0 flex-1 overflow-y-auto"
      aria-label="Create a website"
    >
      <DiscoveryHero
        draft={draft}
        onDraftChange={onDraftChange}
        onSubmitPrompt={onSubmitPrompt}
        projectsUnavailable={projectsUnavailable}
        composerBusy={composerBusy}
        autoFocusComposer={autoFocusComposer}
        readinessNotice={readinessNotice}
        onOpenDiagnostics={onOpenDiagnostics}
        onOpenProviderSettings={onOpenProviderSettings}
        onBrowseTemplates={browseTemplates}
        onBrowseProjects={onViewAllProjects}
        {...(composer === undefined ? {} : { composer })}
        composerFocusRef={(el) => {
          composerArea.current = el;
        }}
      />

      <AssemblyStage container={scroll} />
      <FeatureSection />
      <PipelineStage container={scroll} />

      {/*
       * The functional sections. The gallery keeps `id="templates"` — the
       * sidebar's and the command palette's "Browse templates" lands here.
       */}
      <section
        id="templates"
        ref={(el) => {
          templatesSection.current = el;
        }}
        // Focusable so the hero's template shortcut (and the sidebar's Templates action)
        // can hand a keyboard user to the gallery itself — the jump announces where it
        // landed instead of only moving the pixels.
        tabIndex={-1}
        aria-label="Start from a template"
        className="mx-auto w-full max-w-5xl px-4 pb-4 outline-none"
        data-reveal
      >
        <div className="mb-6">
          <h2 className="d-display text-foreground text-[clamp(1.6rem,3.2vw,2.4rem)]">
            Or start from a <em className="d-serif">template</em>
          </h2>
          <p className="text-muted-foreground mt-2 max-w-[52ch] text-[13.5px]">
            Each one scaffolds a real project on the machine, then hands its prompt to the
            composer — a starting point to edit, never an instruction that runs itself.
          </p>
        </div>
        <TemplateGallery onCreate={onCreateTemplate} disabled={projectsUnavailable} />
      </section>

      {/*
       * Recent projects (§5.1): the store's metadata, newest first — a curated
       * section of the same cards the Projects page renders, with a hand-off to
       * the directory rather than a second project manager.
       */}
      <section
        aria-label="Recent projects"
        className="mx-auto w-full max-w-5xl px-4 pb-10 pt-8"
        data-testid="recent-projects"
        data-reveal
      >
        <div className="mb-3 flex items-end justify-between gap-3">
          <h2 className="d-display text-foreground text-[clamp(1.4rem,2.6vw,1.9rem)]">
            Recent projects
          </h2>
          {projectsUnavailable ? (
            <span className="text-muted-foreground text-[11px] max-lg:text-xs">Available when Linux is ready</span>
          ) : onViewAllProjects !== undefined ? (
            <button
              type="button"
              data-testid="landing-view-all-projects"
              onClick={onViewAllProjects}
              className={cn(
                TOUCH_TARGET_BLOCK,
                "text-muted-foreground hover:text-foreground inline-flex min-h-7 items-center rounded-full px-2.5 text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:text-[13px]",
              )}
            >
              View all projects
            </button>
          ) : null}
        </div>
        {recent.length === 0 ? (
          <div
            data-testid="projects-empty"
            className="bg-card/60 rounded-[var(--radius-card)] border border-dashed px-4 py-8 text-center"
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

      <ClosingBand onCallToAction={backToComposer} />
    </div>
  );
}
