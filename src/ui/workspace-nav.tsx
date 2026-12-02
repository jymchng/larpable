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
 * - **An icon *and* a word, stacked.** The icon is recognition, the word is certainty, and
 *   stacking them (rather than the switcher's side-by-side row) is what lets both stay at
 *   a readable size in a quarter of a 360 px bar. The words are also what a screen reader
 *   announces.
 * - **The preview slot can carry a dot.** When a build is published while the user is
 *   reading the conversation, the Preview item says so quietly (a green dot, labelled for
 *   assistive tech) instead of the app jumping panes under the user's thumb.
 * - **In flow, not `fixed`.** The bar is the workspace column's last child, not a floating
 *   overlay: nothing can scroll under it, the composer sits above it by construction, and
 *   the measured visual-viewport height (`use-app-height`) already keeps the whole column
 *   — bar included — above the keyboard.
 * - **`lg:hidden`.** From the laptop breakpoint up, every pane is visible and this bar is
 *   noise. The safe area is spent *inside* the bar (its own bottom padding), so the home
 *   indicator never sits on a destination.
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
   * A short viewport (a landscape phone): the items lay their icon and word side by side in
   * one 44 px row instead of stacking them, which gives the panes ~12 px back.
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
      className={cn(
        "bg-background/95 flex shrink-0 items-stretch gap-0 border-t lg:hidden",
        compact ? "pt-0 pb-[var(--safe-bottom)]" : "pt-0.5 pb-[max(0.25rem,var(--safe-bottom))]",
        concealed && "hidden",
      )}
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
              onClick={() => onChange(item)}
              className={cn(
                "relative flex flex-1 items-center justify-center rounded-md px-1 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                compact ? "min-h-11 flex-row gap-1.5 py-0" : "min-h-[3rem] flex-col gap-0.5 py-1",
                selected ? "text-primary" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              {/* The active mark: a 2 px rail above the item, the same hairline language
                  the header and the panes use — colour alone is never the only channel. */}
              <span
                aria-hidden="true"
                className={cn(
                  "absolute inset-x-4 top-0 h-0.5 rounded-full bg-primary transition-opacity duration-150",
                  selected ? "opacity-100" : "opacity-0",
                )}
              />
              <Icon aria-hidden="true" className="size-[1.15rem]" />
              <span className="text-[12px] font-medium leading-none tracking-[0.01em]">
                {STAGE_LABEL[item]}
              </span>
              {item === "preview" && previewReady && !selected ? (
                <span className="absolute right-[calc(50%-1.4rem)] top-1.5">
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
    </nav>
  );
}

