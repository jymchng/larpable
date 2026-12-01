/**
 * The phone's pane switcher: three controls, 44 px tall, one of them current.
 *
 * This is the control that makes a phone usable rather than merely not broken. All the
 * workspace panes stay in the DOM (so a streaming reply keeps arriving while the user reads
 * the preview), the CSS decides which one is on screen, and this component is the only way
 * to change that decision.
 *
 * The third stage, Tools, is the remediation's mobile answer: files, changes and build
 * output were desktop-only before, which locked a phone out of half the workspace's real
 * functionality. Tools shows the inspector column (Files / Changes) and the build panel
 * for the stage's duration; System Status stays one press away in the header chip. The
 * terminal keeps its home in the Agent pane — moving a live pty between DOM parents would
 * tear the session down — so Tools links there instead of duplicating it.
 *
 * Design notes, because they are choices rather than defaults:
 *
 * - **`aria-pressed`, not `role="tab"`.** A tablist promises a panel that exists only while its
 *   tab is selected, and roving tabindex arithmetic; here every panel is always present, and the
 *   buttons behave exactly like the preview's device toolbar, which already uses pressed
 *   buttons. One pattern in the app, not two.
 * - **An icon *and* a word.** The icon is recognition, the word is certainty: "Agent",
 *   "Preview" and "Tools" are short enough to fit at 360 px, so hiding them behind a pictogram
 *   would trade a real word for a guess. The words are also what a screen reader announces.
 * - **The preview tab can carry a dot.** When a build is published while the user is reading the
 *   conversation, the Preview button says so quietly (a green dot, labelled for assistive tech)
 *   instead of the app jumping panes under the user's finger.
 * - **`lg:hidden`.** From the laptop breakpoint up, every pane is visible and this control is
 *   noise.
 */

import { Files, MessagesSquare, MonitorPlay, Terminal, Wrench } from "lucide-react";
import type { ReactNode } from "react";

import { StatusDot } from "@/ui/components/status-dot";
import {
  PANE_STAGES,
  STAGE_HINT,
  STAGE_LABEL,
  type PaneStage,
} from "@/ui/stage";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";
import { cn } from "@/lib/utils";

const STAGE_ICON: Record<PaneStage, ReactNode> = {
  agent: <MessagesSquare aria-hidden="true" className="size-4" />,
  preview: <MonitorPlay aria-hidden="true" className="size-4" />,
  files: <Files aria-hidden="true" className="size-4" />,
  terminal: <Terminal aria-hidden="true" className="size-4" />,
  tools: <Wrench aria-hidden="true" className="size-4" />,
};

/** The panel each button controls, so a screen reader's "controls" relationship is real. */
const STAGE_PANEL_ID: Record<PaneStage, string> = {
  agent: "agent-pane",
  preview: "preview-pane",
  files: "inspector-pane",
  terminal: "agent-pane",
  tools: "inspector-pane",
};

export interface StageSwitcherProps {
  stage: PaneStage;
  onChange: (stage: PaneStage) => void;
  /**
   * True when the preview holds a published build. Only used while the user is *not* on the
   * preview stage: a dot on the button you are already looking at says nothing.
   */
  previewReady?: boolean;
}

export function StageSwitcher({ stage, onChange, previewReady = false }: StageSwitcherProps): ReactNode {
  return (
    <div
      data-testid="stage-switcher"
      role="group"
      aria-label="Which pane to show"
      className="bg-card/60 flex items-stretch gap-0.5 border-b p-0.5 lg:hidden"
    >
      {PANE_STAGES.map((pane) => {
        const selected = pane === stage;
        return (
          <button
            key={pane}
            type="button"
            data-testid={`stage-tab-${pane}`}
            data-selected={selected ? "true" : "false"}
            aria-pressed={selected}
            aria-controls={STAGE_PANEL_ID[pane]}
            aria-label={STAGE_HINT[pane]}
            onClick={() => onChange(pane)}
            className={cn(
              TOUCH_TARGET_BLOCK,
              "flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 text-[12.5px] font-medium transition-colors",
              selected
                ? "bg-primary/15 text-foreground shadow-xs"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            {STAGE_ICON[pane]}
            <span>{STAGE_LABEL[pane]}</span>
            {pane === "preview" && previewReady && !selected ? (
              <StatusDot
                testId="stage-preview-ready"
                tone="green"
                label="A build is published and ready to look at"
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
