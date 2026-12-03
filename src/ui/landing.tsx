/**
 * The landing page — the product's discovery experience (UI PRD §4, redesigned
 * in the v0.3 Scrolltide overhaul; see docs/design-language.md).
 *
 * One scroll, one story: the hero asks the question and holds the real composer;
 * the pinned assembly stage performs the page's one scroll moment (the studio
 * assembling itself); a quiet section names what the product gives you; the
 * drawn pipeline walks the four steps from prompt to served build; then the
 * functional section — the templates — and the closing band, whose CTA walks
 * the visitor back to the composer. Projects are not listed here: the sidebar's
 * Projects destination (and the hero's shortcut) hand off to the canonical
 * directory instead of a second, curated copy of it.
 *
 * The functional contract: the same PromptComposer, the same TemplateGallery,
 * every testid the tests and App wire against. The stage layers are decorative
 * DOM (`aria-hidden`) — the content that matters stays plain.
 *
 * Scrolling happens in THIS element (the shell keeps every surface mounted, so
 * `body` never scrolls); the discovery engine (`src/ui/discovery/`) reads this
 * container from one rAF loop. No scroll library is involved.
 */

import { useEffect, useRef, type ReactNode } from "react";

import { TemplateGallery } from "@/ui/template-gallery";
import type { TemplateDef } from "@/ui/templates";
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
import "./discovery/discovery.css";

export interface LandingProps {
  /** The composer's draft, owned by the caller so the workspace's composer can inherit it. */
  draft: string;
  onDraftChange: (draft: string) => void;
  /** The whole creation action: name, create, navigate, send. The landing does not know the steps. */
  onSubmitPrompt: (prompt: string) => void;
  onCreateTemplate: (template: TemplateDef) => void;
  /** Open the canonical Projects directory (the hero's shortcut). */
  onViewAllProjects?: () => void;
  /** True when projects cannot be created yet (no machine): the template gallery waits. */
  projectsUnavailable?: boolean;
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
  onViewAllProjects,
  projectsUnavailable = false,
  readinessNotice = null,
  onOpenDiagnostics,
  onOpenProviderSettings,
  autoFocusComposer = false,
  composerBusy = false,
  composer,
}: LandingProps): ReactNode {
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
        className="mx-auto w-full max-w-5xl px-4 pb-10 outline-none"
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

      <ClosingBand onCallToAction={backToComposer} />
    </div>
  );
}
