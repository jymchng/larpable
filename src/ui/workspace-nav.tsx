/**
 * The workspace's bottom navigation bar: four destinations, thumb-reach, one of them current.
 *
 * This is the control that makes a phone usable rather than merely not broken — and v0.4
 * moves it to the *bottom* of the screen, where a held phone's thumb already is. The old
 * stage switcher sat under the header, so every pane switch was a reach to the far end of
 * a 6-inch slab; the audit called that the single most-used control in the least reachable
 * place. All the workspace panes stay in the DOM (so a streaming reply keeps arriving while
 * the user reads the preview), the CSS decides which one is on screen, and this bar is the
 * only way to change that decision.
 *
 * The four slots, and why these four:
 *
 * - **Agent** — the conversation is the entry point and the busiest surface.
 * - **Preview** — the result, checked constantly while the agent works.
 * - **Files** — the reference surface. v0.3 buried it inside "Tools"; a user consulting
 *   their own project's files two or three times a minute does not deserve the extra tap
 *   or the wrong neighbours.
 * - **Tools** — the secondary surfaces (terminal, changes, build output, System Status),
 *   which the Tools screen lists. Cramming a fifth slot for the terminal would make every
 *   row narrower for a tool that is a burst destination, not a roaming one.
 *
 * Design notes, because they are choices rather than defaults:
 *
 * - **`aria-pressed`, not `role="tab"`.** A tablist promises a panel that exists only while
 *   its tab is selected, and roving tabindex arithmetic; here every panel is always
 *   present, and the buttons behave exactly like the preview's device toolbar, which
 *   already uses pressed buttons. One pattern in the app, not two.
 * - **Icons only** (user request: "the icons are self explanatory"). Each item keeps its
 *   accessible name (`aria-label`, the stage's hint) and a tooltip with the stage's word, and
 *   the current one sits on a filled pill — shape and contrast, not colour alone.
 * - **The preview slot can carry a dot.** When a build is published while the user is
 *   reading the conversation, the Preview item says so quietly (a green dot, labelled for
 *   assistive tech) instead of the app jumping panes under the user's thumb.
 * - **A floating pill, still in flow** (user request: "rounded and floating"). The `<nav>` is
 *   a transparent strip, the workspace column's last child; inside it a rounded, bordered,
 *   shadowed pill sits detached from the screen's edges. Being in flow rather than `fixed`
 *   means nothing can scroll under it (no pane needs a bottom padding that must track the
 *   pill's height), the composer sits above it by construction, and the measured
 *   visual-viewport height (`use-app-height`) keeps the whole column above the keyboard.
 * - **`lg:hidden`.** From the laptop breakpoint up, every pane is visible and this bar is
 *   noise. The safe area is spent *inside* the strip (its own bottom padding), so the home
 *   indicator never sits on a destination and the pill floats above it.
 */

import {
  FolderOpen,
  MessagesSquare,
  MonitorPlay,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { StatusDot } from "@/ui/components/status-dot";
import {
  STAGE_HINT,
  STAGE_LABEL,
  WORKSPACE_NAV_STAGES,
  type PaneStage,
} from "@/ui/stage";
import { cn } from "@/lib/utils";

/**
 * The one icon per stage, shared by the bottom bar, the drawer and the Tools menu: the
 * same icon for the same destination everywhere it is named.
 */
export const STAGE_ICON: Record<PaneStage, LucideIcon> = {
  agent: MessagesSquare,
  preview: MonitorPlay,
  files: FolderOpen,
  terminal: SquareTerminal,
  tools: Wrench,
};

/** The panel each bar item controls, so a screen reader's "controls" relationship is real. */
const STAGE_PANEL_ID: Record<PaneStage, string> = {
  agent: "agent-pane",
  preview: "preview-pane",
  files: "inspector-pane",
  terminal: "agent-pane",
  tools: "inspector-pane",
};

export interface WorkspaceBottomNavProps {
  stage: PaneStage;
  onChange: (stage: PaneStage) => void;
  /**
   * True when the preview holds a published build. Only used while the user is *not* on
   * the preview stage: a dot on the item you are already looking at says nothing.
   */
  previewReady?: boolean;
  /**
   * A short viewport (a landscape phone): the strip around the pill tightens its gaps, which
   * gives the panes ~8 px back. The pill itself stays 44 px tall (the touch floor).
   */
  compact?: boolean;
  /**
   * Put the bar away — the dashboard sets this while the phone keyboard is up, because every
   * row of chrome is then a row the field being typed in cannot use.
   * Still mounted (`hidden`), so the bar's state and focus order survive.
   */
  concealed?: boolean;
}

/**
 * Which bar item a stage lights up. The terminal is not one of the four — it is reached
 * through Tools — so on the terminal stage the Tools item is the one that says "you are here".
 */
export function navItemForStage(stage: PaneStage): PaneStage {
  return stage === "terminal" ? "tools" : stage;
}

export function WorkspaceBottomNav({
  stage,
  onChange,
  previewReady = false,
  compact = false,
  concealed = false,
}: WorkspaceBottomNavProps): ReactNode {
  const current = navItemForStage(stage);
  return (
    <nav
      data-testid="workspace-bottom-nav"
      data-compact={compact ? "true" : "false"}
      data-concealed={concealed ? "true" : "false"}
      aria-label="Workspace sections"
      // The transparent strip: in flow, spends the safe area, and holds the floating pill.
      className={cn(
        "flex shrink-0 justify-center px-3 lg:hidden",
        compact ? "pt-0.5 pb-[max(0.25rem,var(--safe-bottom))]" : "pt-1 pb-[max(0.75rem,var(--safe-bottom))]",
        concealed && "hidden",
      )}
    >
      <div
        data-testid="workspace-bottom-nav-pill"
        className="bg-background/95 supports-[backdrop-filter]:bg-background/80 flex w-full max-w-xs items-stretch gap-1 rounded-full border p-1 shadow-lg backdrop-blur-md"
      >
        {WORKSPACE_NAV_STAGES.map((item) => {
          const selected = item === current;
          const Icon = STAGE_ICON[item];
          return (
            <button
              key={item}
              type="button"
              data-testid={`nav-tab-${item}`}
              data-selected={selected ? "true" : "false"}
              aria-pressed={selected}
              aria-controls={STAGE_PANEL_ID[item]}
              aria-label={STAGE_HINT[item]}
              title={STAGE_LABEL[item]}
              onClick={() => onChange(item)}
              className={cn(
                // 44 px tall in both layouts: the touch floor, and the pill's own height.
                "relative flex min-h-11 flex-1 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                // The active mark is a filled pill behind the icon — shape and contrast, so
                // colour alone is never the only channel.
                selected
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <Icon aria-hidden="true" className="size-5" />
              {item === "preview" && previewReady && !selected ? (
                <span className="absolute right-[calc(50%-0.95rem)] top-1.5">
                  <StatusDot
                    testId="nav-preview-ready"
                    tone="green"
                    label="A build is published and ready to look at"
                  />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

