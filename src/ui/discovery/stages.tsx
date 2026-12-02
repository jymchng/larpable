/**
 * The discovery page's stages — the hero, the pinned assembly stage (the page's
 * one scroll moment), the quiet feature section, the drawn pipeline, and the
 * closing band.
 *
 * The choreography follows the Scrolltide skill's patterns: beats are windows of
 * scroll progress (`content.ts` holds the copy, the windows live beside their
 * layer), eased with easeOutCubic, written straight to elements from ONE rAF
 * loop (`scroll-engine.ts`) — never through React state, so scrolling never
 * re-renders. Discrete changes (a terminal line, a step caption) update the DOM
 * only when the index changes.
 *
 * Layers are DOM, not screenshots: the panels are drawn from the product's own
 * tokens, so the diorama cannot drift from the real workspace chrome. They are
 * decorative (`aria-hidden`), with the real content carried by the section's
 * labelled copy and the sr-only narrative.
 */

import { useEffect, useRef, type ReactNode } from "react";

import { PromptComposer, type ComposerBinding } from "@/ui/prompt-composer";
import { SUGGESTED_PROMPTS } from "@/ui/suggestions";
import { ASSEMBLY, CLOSING, FEATURES, HERO, PIPELINE } from "@/ui/discovery/content";
import { useFitText, useReducedMotion } from "@/ui/discovery/hooks";
import { clamp, easeOutCubic, lerp, range } from "@/ui/discovery/scroll-math";
import { drive, scrollToWithin } from "@/ui/discovery/scroll-engine";
import type { ReadinessNotice } from "@/ui/readiness";
import { cn } from "@/lib/utils";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

/** The hero's two quiet shortcuts: link-sized on a desktop, 36 px ink / 44 px hit on a phone. */
const HERO_SHORTCUT = cn(
  TOUCH_TARGET_BLOCK,
  "text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex min-h-7 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] max-lg:text-[13px]",
);

export type ScrollContainerRef = React.RefObject<HTMLDivElement | null>;

/* ------------------------------------------------------------------ hero */

export interface DiscoveryHeroProps {
  draft: string;
  onDraftChange: (draft: string) => void;
  onSubmitPrompt: (prompt: string) => void;
  projectsUnavailable?: boolean;
  composerBusy?: boolean;
  autoFocusComposer?: boolean;
  /** The structured first-run notice (see `readiness.ts`) — null when nothing needs saying. */
  readinessNotice?: ReadinessNotice | null;
  /** The canonical destinations a notice's actions link to. Both are real navigations. */
  onOpenDiagnostics?: () => void;
  onOpenProviderSettings?: () => void;
  /** Early access to the gallery (in-page jump) and the Projects directory (navigation). */
  onBrowseTemplates?: () => void;
  onBrowseProjects?: () => void;
  /** Filled by the landing so "Start with a prompt" can focus the composer. */
  composerFocusRef?: (element: HTMLTextAreaElement | null) => void;
  /** The full Composer binding (PRD 06 §5); when given it supersedes `draft`/`onSubmitPrompt`. */
  composer?: ComposerBinding;
}

/** The hero: brand readout, the display headline, and the real composer. */
export function DiscoveryHero({
  draft,
  onDraftChange,
  onSubmitPrompt,
  projectsUnavailable = false,
  composerBusy = false,
  autoFocusComposer = false,
  readinessNotice = null,
  onOpenDiagnostics,
  onOpenProviderSettings,
  onBrowseTemplates,
  onBrowseProjects,
  composerFocusRef,
  composer,
}: DiscoveryHeroProps): ReactNode {
  const reduced = useReducedMotion();
  const timeRef = useRef<HTMLSpanElement>(null);

  // One live readout: the local clock, once a minute. Decorative (aria-hidden);
  // under reduced motion it still reads once, then stops ticking — ambient
  // motion is what stops, not the fact itself.
  useEffect(() => {
    const tick = (): void => {
      if (timeRef.current !== null) {
        timeRef.current.textContent = new Date().toLocaleTimeString("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
        });
      }
    };
    tick();
    if (reduced) return;
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, [reduced]);

  return (
    <section className="d-hero" aria-labelledby="discovery-title">
      <div className="d-hero-glow" aria-hidden="true" />
      <div className="relative mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-4 pb-10 pt-14 sm:pt-20">
        <div
          data-testid="discovery-hero-readout"
          className="mb-6 flex items-center justify-between gap-3"
        >
          <span className="d-eyebrow">{HERO.eyebrow}</span>
          <span className="d-readout" aria-hidden="true">
            <span ref={timeRef}>--:--</span> local
          </span>
        </div>
        <h1
          id="discovery-title"
          className="d-display text-foreground text-[clamp(2.35rem,6vw,4.25rem)]"
        >
          {HERO.title}
        </h1>
        <p className="text-muted-foreground mt-5 max-w-[54ch] text-[15px] leading-relaxed">
          {HERO.sub}
        </p>
        <div className="mt-8">
          <ComposerWithSuggestions
            draft={draft}
            onDraftChange={onDraftChange}
            onSubmit={onSubmitPrompt}
            disabled={projectsUnavailable}
            busy={composerBusy}
            autoFocus={autoFocusComposer}
            focusRef={composerFocusRef}
            {...(composer === undefined ? {} : { composer })}
          />
        </div>
        {readinessNotice !== null ? (
          <div
            data-testid="landing-environment-note"
            role="status"
            className="border-border/60 mt-2 space-y-1 rounded-lg border-l-2 py-0.5 pl-3"
          >
            <p className="text-role-note">
              {readinessNotice.message}
            </p>
            {readinessNotice.detail !== null ? (
              <p className="text-role-detail">
                {readinessNotice.detail}
              </p>
            ) : null}
            {readinessNotice.actions.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {readinessNotice.actions.map((action) => (
                  <button
                    key={action.kind}
                    type="button"
                    data-testid={`readiness-action-${action.kind}`}
                    onClick={action.kind === "diagnostics" ? onOpenDiagnostics : onOpenProviderSettings}
                    className={cn(
                      TOUCH_TARGET_BLOCK,
                      "border-border text-foreground hover:border-primary/60 hover:text-foreground focus-visible:ring-ring/50 inline-flex min-h-7 items-center rounded-full border bg-card px-2.5 text-[11.5px] font-medium shadow-xs transition-colors outline-none focus-visible:ring-[3px] max-lg:px-3 max-lg:text-[13px]",
                    )}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {/* Early access, additively (audit PRD §6 P2): the story keeps its order; these two
            quiet shortcuts only make sure a first-run visitor learns the gallery and the
            project directory exist before scrolling to them. They are shortcuts — the
            gallery and Projects stay the canonical destinations, and neither is duplicated
            into a second manager here. */}
        <div className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1" data-testid="hero-shortcuts">
          {onBrowseTemplates !== undefined ? (
            <button
              type="button"
              data-testid="hero-shortcut-templates"
              onClick={onBrowseTemplates}
              className={HERO_SHORTCUT}
            >
              Start from a template
              <span aria-hidden="true" className="text-[10px]">↓</span>
            </button>
          ) : null}
          {onBrowseProjects !== undefined ? (
            <button
              type="button"
              data-testid="hero-shortcut-projects"
              onClick={onBrowseProjects}
              className={HERO_SHORTCUT}
            >
              Your projects
              <span aria-hidden="true" className="text-[10px]">→</span>
            </button>
          ) : null}
        </div>
      </div>
      <div className="relative mx-auto flex w-full max-w-3xl flex-col items-center gap-2 px-4 pb-8">
        <p className="d-scrollcue" aria-hidden="true">
          Scroll — the studio assembles
        </p>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- assembly */

const ASSEMBLY_WINDOWS = {
  glow: [0, 0.12],
  title: [0.02, 0.16],
  terminal: [0.06, 0.3],
  chat: [0.18, 0.42],
  files: [0.3, 0.52],
  preview: [0.42, 0.72],
  // The exit lands exactly at the unpin: the apron covers the screen as the
  // stage hands over, so no scroll is spent staring at an empty ground.
  exit: [0.84, 1],
} as const;

/**
 * The pinned assembly stage: 380 units tall, six layers, the workspace
 * composing itself around the words. The exit sends the near layers away
 * fastest so the scene tilts into the apron rather than sliding off as one
 * sheet (`patterns/layers.md`).
 */
export function AssemblyStage({ container }: { container: ScrollContainerRef }): ReactNode {
  const section = useRef<HTMLElement>(null);
  const glow = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const terminal = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const apron = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const promptText = useRef<HTMLSpanElement>(null);
  const progress = useRef<HTMLSpanElement>(null);
  const printedRef = useRef(-1);

  useEffect(() => {
    const c = container.current;
    const s = section.current;
    if (c === null || s === null) return;
    const set = (
      el: HTMLDivElement | null,
      yCqh: number,
      scale = 1,
      opacity = 1,
    ): void => {
      if (el === null) return;
      el.style.transform = `translate3d(0, ${String(yCqh)}cqh, 0) scale(${String(scale)})`;
      el.style.opacity = String(opacity);
    };

    return drive(s, c, (p) => {
      const exit = range(p, ASSEMBLY_WINDOWS.exit[0], ASSEMBLY_WINDOWS.exit[1]);
      const settle = easeOutCubic(range(p, 0, 0.5));

      // 0.00–0.20  the machine wakes: one quiet glow, no colour washes
      if (glow.current !== null) {
        glow.current.style.opacity = String(settle * 0.9 * (1 - exit));
        glow.current.style.transform = `scale(${String(lerp(1.15, 1, settle))})`;
      }

      // 0.04–0.24  the title resolves: tracking closes, blur lifts
      const tIn = easeOutCubic(range(p, ASSEMBLY_WINDOWS.title[0], ASSEMBLY_WINDOWS.title[1]));
      if (title.current !== null) {
        title.current.style.opacity = String(tIn * (1 - exit));
        title.current.style.letterSpacing = `${String(lerp(0.08, -0.02, tIn))}em`;
        title.current.style.filter = tIn < 0.99 ? `blur(${String((1 - tIn) * 8)}px)` : "";
        title.current.style.transform = `translate3d(0, ${String(-p * 4)}cqh, 0)`;
      }

      // 0.10–0.40  the terminal boots; 0.24–0.54 the agent speaks;
      // 0.40–0.68  the files land; 0.54–0.86 the preview lights up.
      const riseT = easeOutCubic(range(p, ASSEMBLY_WINDOWS.terminal[0], ASSEMBLY_WINDOWS.terminal[1]));
      set(terminal.current, lerp(14, 0, riseT) - exit * 30, lerp(0.97, 1, riseT), riseT * (1 - exit));
      const riseC = easeOutCubic(range(p, ASSEMBLY_WINDOWS.chat[0], ASSEMBLY_WINDOWS.chat[1]));
      set(chat.current, lerp(16, 0, riseC) - exit * 44, lerp(0.97, 1, riseC), riseC * (1 - exit));
      const riseF = easeOutCubic(range(p, ASSEMBLY_WINDOWS.files[0], ASSEMBLY_WINDOWS.files[1]));
      set(files.current, lerp(14, 0, riseF) - exit * 58, lerp(0.97, 1, riseF), riseF * (1 - exit));
      const riseP = easeOutCubic(range(p, ASSEMBLY_WINDOWS.preview[0], ASSEMBLY_WINDOWS.preview[1]));
      set(preview.current, lerp(18, 0, riseP) - exit * 76, lerp(0.96, 1, riseP), riseP * (1 - exit));

      // 0.86–1.00  the apron carries the next section's colour over the screen.
      if (apron.current !== null) {
        apron.current.style.transform = `translate3d(0, ${String(-exit * 112)}cqh, 0)`;
      }

      // Discrete: terminal lines print in order; only the change is written.
      const printed = Math.floor(range(p, 0.08, 0.44) * ASSEMBLY.terminal.length);
      if (printed !== printedRef.current) {
        printedRef.current = printed;
        lineRefs.current.forEach((el, i) => {
          if (el === null) return;
          const shown = i < printed;
          el.style.opacity = shown ? "1" : "0.14";
        });
        if (promptText.current !== null) {
          const n = Math.floor(range(p, 0.2, 0.46) * ASSEMBLY.chat.prompt.length);
          promptText.current.textContent = ASSEMBLY.chat.prompt.slice(0, n);
        }
      }
      if (progress.current !== null) {
        progress.current.textContent = `${String(Math.round(p * 100)).padStart(2, "0")}%`;
      }
    });
  }, [container]);

  return (
    <section
      ref={section}
      className="d-stage d-stage--assembly"
      aria-labelledby="assembly-title"
      data-testid="discovery-assembly"
    >
      <div className="d-stage__pin">
        <span className="d-stage-label d-readout" aria-hidden="true">
          {ASSEMBLY.hud.stageLabel} · <span ref={progress}>00%</span>
        </span>

        {/* far: the glow */}
        <div ref={glow} className="d-layer" aria-hidden="true">
          <div
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(46rem 26rem at 50% 36%, color-mix(in oklab, var(--primary) 12%, transparent), transparent 72%)",
            }}
          />
        </div>

        {/* the title sits in the stack: panels pass in front of it */}
        <h2
          id="assembly-title"
          ref={title}
          className="d-display pointer-events-none absolute inset-x-0 top-[10cqh] z-[1] mx-auto max-w-[22ch] px-4 text-center text-[clamp(2rem,4.6vw,3.5rem)]"
        >
          {ASSEMBLY.title} <em className="d-serif">{ASSEMBLY.titleSerif}</em>{" "}
          {ASSEMBLY.titleTail}
        </h2>

        {/* mid: terminal */}
        <div
          ref={terminal}
          className="d-layer z-[2]"
          aria-hidden="true"
        >
          <div className="d-panel absolute top-[26cqh] left-[4cqw] w-[min(60cqw,17rem)] sm:top-[28cqh] sm:left-[5cqw] sm:w-[min(34cqw,28rem)]">
            <div className="d-panel__bar">
              <span className="d-dot d-dot--accent" />
              <span>terminal · pty</span>
            </div>
            <div className="p-3">
              {ASSEMBLY.terminal.map((line, i) => (
                <div
                  key={line}
                  ref={(el) => {
                    lineRefs.current[i] = el;
                  }}
                  className="d-panel__mono transition-opacity"
                  style={{ opacity: 0.14 }}
                >
                  {line}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* mid: the agent's conversation */}
        <div ref={chat} className="d-layer z-[2]" aria-hidden="true">
          <div className="d-panel absolute top-[36cqh] right-[4cqw] w-[min(54cqw,16rem)] sm:top-[22cqh] sm:right-[5cqw] sm:w-[min(30cqw,24rem)]">
            <div className="d-panel__bar">
              <span className="d-dot d-dot--accent" />
              <span>agent</span>
            </div>
            <div className="space-y-2 p-3">
              <div className="bg-secondary ml-auto w-fit max-w-full rounded-lg px-2.5 py-1.5 text-[11.5px] text-secondary-foreground">
                <span ref={promptText} />
              </div>
              <div className="text-role-detail">
                {ASSEMBLY.chat.reply}
              </div>
            </div>
          </div>
        </div>

        {/* mid: the files */}
        <div ref={files} className="d-layer z-[2]" aria-hidden="true">
          <div className="d-panel absolute bottom-[30cqh] left-[5cqw] w-[min(46cqw,13rem)] sm:bottom-[12cqh] sm:left-[11cqw] sm:w-[min(24cqw,18rem)]">
            <div className="d-panel__bar">
              <span className="d-dot" />
              <span>files</span>
            </div>
            <ul className="p-3">
              {ASSEMBLY.files.map((file, i) => (
                <li
                  key={file}
                  className="d-panel__mono flex items-center justify-between py-0.5"
                >
                  <span>{file}</span>
                  <span style={{ color: "var(--success)" }}>M</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* near: the preview, with a typographic page inside — the house rule
            of never drawing grey boxes where media should be. */}
        <div ref={preview} className="d-layer z-[3]" aria-hidden="true">
          <div className="d-panel absolute bottom-[10cqh] right-[4cqw] w-[min(72cqw,20rem)] sm:bottom-[8cqh] sm:right-[7cqw] sm:w-[min(40cqw,32rem)]">
            <div className="d-panel__bar">
              <span className="d-dot d-dot--accent" />
              <span>preview · production build</span>
            </div>
            <div className="d-page-comp" style={{ aspectRatio: "16 / 9" }}>
              <div className="d-page-comp__rule d-page-comp__rule--title" />
              <div className="d-page-comp__rule d-page-comp__rule--accent" />
              <div className="d-page-comp__media" />
            </div>
          </div>
        </div>

        {/* ground: the apron hands the page to the next section */}
        <div ref={apron} className="d-layer z-[4]" aria-hidden="true">
          <div className="d-apron" />
        </div>
      </div>
      <p className="sr-only">
        Scroll narrative: the prompt is typed, the Linux machine boots in the terminal, the
        agent answers, the changed files appear, and the preview serves the finished
        production build.
      </p>
    </section>
  );
}

/* ---------------------------------------------------------------- features */

/** The quiet section between the stages: three cards, reveals, one accent tag each. */
export function FeatureSection(): ReactNode {
  return (
    <section
      className="mx-auto w-full max-w-5xl px-4 py-20 sm:py-28"
      aria-labelledby="features-title"
      data-testid="discovery-features"
    >
      <h2
        id="features-title"
        data-reveal
        className="d-display text-foreground max-w-[26ch] text-[clamp(1.75rem,3.6vw,2.75rem)]"
      >
        {FEATURES.title} <em className="d-serif">{FEATURES.titleSerif}</em>{" "}
        {FEATURES.titleTail}
      </h2>
      <ul className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {FEATURES.cards.map((card, i) => (
          <li
            key={card.tag}
            data-reveal
            style={{ "--i": i } as React.CSSProperties}
            className="bg-card rounded-[var(--radius-card)] border p-5 shadow-xs"
          >
            <span
              className="d-eyebrow mb-3 inline-block rounded-full border px-2 py-0.5"
              style={{ borderColor: "color-mix(in oklab, var(--primary) 40%, transparent)" }}
            >
              {card.tag}
            </span>
            <h3 className="text-[15px] font-semibold">{card.title}</h3>
            <p className="text-muted-foreground mt-2 text-[13px] leading-relaxed">{card.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* --------------------------------------------------------------- pipeline */

const PATH_LEGS = [
  "M120 430 C 240 330, 330 300, 430 326",
  "M430 326 C 560 362, 610 208, 748 234",
  "M748 234 C 872 258, 908 396, 1024 382",
  "M1024 382 C 1096 372, 1118 300, 1156 272",
] as const;
const PATH_GHOST =
  "M120 430 C 240 330, 330 300, 430 326 C 560 362, 610 208, 748 234 C 872 258, 908 396, 1024 382 C 1096 372, 1118 300, 1156 272";

/** The drawn pipeline: four legs ink themselves in order, a rider on the active one. */
export function PipelineStage({ container }: { container: ScrollContainerRef }): ReactNode {
  const section = useRef<HTMLElement>(null);
  const legRefs = useRef<(SVGPathElement | null)[]>([]);
  const rider = useRef<SVGGElement>(null);
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const stepBody = useRef<HTMLParagraphElement>(null);
  const stepTag = useRef<HTMLSpanElement>(null);
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const counter = useRef<HTMLSpanElement>(null);
  const current = useRef(-1);

  useEffect(() => {
    const c = container.current;
    const s = section.current;
    if (c === null || s === null) return;

    return drive(s, c, (p) => {
      const WINDOW = [0.06, 0.92] as const;
      const u = range(p, WINDOW[0], WINDOW[1]) * PIPELINE.legs.length;
      const active = clamp(Math.floor(u), 0, PIPELINE.legs.length - 1);

      legRefs.current.forEach((path, i) => {
        if (path === null) return;
        const k = easeOutCubic(clamp(u - i));
        path.style.strokeDashoffset = String(1 - k);
        if (i === active) {
          try {
            const pt = path.getPointAtLength(path.getTotalLength() * k);
            rider.current?.setAttribute("transform", `translate(${String(pt.x)} ${String(pt.y)})`);
          } catch {
            // jsdom's SVG paths have no geometry; the rider simply waits.
          }
        }
      });

      barRefs.current.forEach((bar, i) => {
        if (bar === null) return;
        bar.style.setProperty("--fill", String(clamp(u - i)));
      });

      if (counter.current !== null) {
        counter.current.textContent = `${String(active + 1).padStart(2, "0")} / ${String(PIPELINE.legs.length).padStart(2, "0")}`;
      }

      if (active !== current.current) {
        current.current = active;
        const leg = PIPELINE.legs[active];
        if (leg !== undefined) {
          if (stepTitle.current !== null) stepTitle.current.textContent = leg.title;
          if (stepBody.current !== null) stepBody.current.textContent = leg.body;
          if (stepTag.current !== null) stepTag.current.textContent = leg.tag;
        }
      }
    });
  }, [container]);

  return (
    <section
      ref={section}
      className="d-stage d-stage--pipeline"
      aria-labelledby="pipeline-title"
      data-testid="discovery-pipeline"
    >
      <div className="d-stage__pin">
        <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-4">
          <h2
            id="pipeline-title"
            className="d-display text-foreground text-[clamp(1.9rem,4vw,3rem)]"
          >
            {PIPELINE.title} <em className="d-serif">{PIPELINE.titleSerif}</em>{" "}
            {PIPELINE.titleTail}
          </h2>
          <p className="text-muted-foreground mt-3 max-w-[52ch] text-[13.5px]">
            {PIPELINE.sub}
          </p>

          <svg
            className="d-path-svg mt-8"
            viewBox="0 0 1200 600"
            role="img"
            aria-label="The path from a prompt to a running build, drawn in four steps."
          >
            <g
              fill="none"
              stroke="var(--muted-foreground)"
              strokeOpacity="0.22"
              strokeWidth="1.5"
              strokeDasharray="3 7"
            >
              <path d={PATH_GHOST} />
            </g>
            <g fill="none" strokeWidth="2.5" strokeLinecap="round">
              {PATH_LEGS.map((d, i) => (
                <path
                  key={d}
                  ref={(el) => {
                    legRefs.current[i] = el;
                  }}
                  d={d}
                  pathLength={1}
                  strokeDasharray="1 1"
                  strokeDashoffset={1}
                  stroke="var(--primary)"
                />
              ))}
            </g>
            <g ref={rider} transform="translate(120 430)">
              <circle r="11" fill="var(--primary)" opacity="0.25" />
              <circle r="4.5" fill="var(--card-foreground)" />
            </g>
          </svg>

          <div className="mt-6 flex flex-wrap items-end justify-between gap-6">
            <div className="max-w-[44ch]">
              <span className="d-eyebrow" aria-hidden="true">
                <span ref={stepTag}>you</span>
              </span>
              <h3 ref={stepTitle} className="mt-1 text-[17px] font-semibold" aria-live="polite">
                {PIPELINE.legs[0]?.title}
              </h3>
              <p
                ref={stepBody}
                className="text-muted-foreground mt-1 text-[13px] leading-snug"
              >
                {PIPELINE.legs[0]?.body}
              </p>
            </div>
            <div className="flex items-center gap-4">
              <div className="d-step-bars" aria-hidden="true">
                {PIPELINE.legs.map((leg, i) => (
                  <span
                    key={leg.tag}
                    ref={(el) => {
                      barRefs.current[i] = el;
                    }}
                  />
                ))}
              </div>
              <span className="d-readout" aria-hidden="true">
                <span ref={counter}>01 / 04</span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- closing */

export interface ClosingBandProps {
  /** Walk back to the hero and focus the composer — a real action. */
  onCallToAction: () => void;
}

export function ClosingBand({ onCallToAction }: ClosingBandProps): ReactNode {
  const wordmark = useFitText<HTMLSpanElement>();

  return (
    <section className="d-closing" aria-labelledby="closing-line" data-testid="discovery-closing">
      <div
        className="mx-auto w-full max-w-6xl"
        style={{ color: "var(--foreground)" }}
      >
        <p className="d-eyebrow mb-6">Larpable · open source · runs entirely in your browser</p>
        <div className="overflow-hidden">
          <span ref={wordmark} className="d-wordmark" aria-hidden="true">
            {CLOSING.wordmark}
          </span>
        </div>
        <p id="closing-line" className="text-muted-foreground mx-auto mt-8 max-w-[46ch] text-[14px]">
          {CLOSING.line}
        </p>
        <button
          type="button"
          data-testid="discovery-cta"
          onClick={onCallToAction}
          className="bg-primary text-primary-foreground hover:bg-primary/90 mt-8 inline-flex h-11 items-center rounded-full px-6 text-[14px] font-medium shadow-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {CLOSING.cta}
        </button>
      </div>
    </section>
  );
}

function ComposerWithSuggestions({
  draft,
  onDraftChange,
  onSubmit,
  disabled,
  busy,
  autoFocus,
  focusRef,
  composer,
}: {
  draft: string;
  onDraftChange: (draft: string) => void;
  onSubmit: (prompt: string) => void;
  disabled: boolean;
  busy: boolean;
  autoFocus: boolean;
  focusRef?: (element: HTMLTextAreaElement | null) => void;
  composer?: ComposerBinding;
}): ReactNode {
  // A suggestion fills the text and keeps whatever is attached.
  const fill = (prompt: string): void => {
    if (composer !== undefined) composer.onDraftChange({ ...composer.draft, text: prompt });
    else onDraftChange(prompt);
  };
  return (
    <div className="space-y-3">
      <PromptComposer
        testId="landing-composer"
        size="hero"
        value={draft}
        onValueChange={onDraftChange}
        onSubmit={onSubmit}
        autoFocus={autoFocus}
        busy={busy}
        disabled={disabled}
        focusRef={focusRef}
        {...(composer === undefined ? {} : { composer })}
      />
      <div className="flex flex-wrap gap-1.5" data-testid="suggested-prompts">
        {SUGGESTED_PROMPTS.map((suggestion) => (
          <button
            key={suggestion.id}
            type="button"
            data-testid={`suggestion-${suggestion.id}`}
            disabled={disabled}
            onClick={() => fill(suggestion.prompt)}
            title={suggestion.prompt}
            className={cn(
              TOUCH_TARGET_BLOCK,
              "text-muted-foreground hover:border-primary/50 hover:text-foreground rounded-full border px-3 py-1.5 text-[12px] font-medium shadow-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 max-lg:text-[13px]",
              "bg-card",
            )}
          >
            {suggestion.label}
          </button>
        ))}
      </div>
    </div>
  );
}
