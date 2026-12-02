/**
 * The prompt composer: the app's primary call to action (UI PRD §4.3).
 *
 * The landing page and the workspace share this one component, because a person who
 * learned to create a project on the landing page must find the same control in the chat
 * pane. The rules it keeps:
 *
 * - **Enter inserts a newline; the Arrow button submits**. Sending is always explicit, so multi-line
 *   prompts never require a modifier key and a software keyboard's Enter key cannot accidentally send.
 * - **It grows with its content** but never collapses below its starting height; a tall
 *   prompt must not push the suggestions off the screen, so a hero composer caps its own
 *   height and scrolls inside.
 * - **No attachments, no model picker.** §4.3 is explicit that the initial implementation
 *   must not advertise attachment types the agent cannot process, and model selection is
 *   the settings page's job (§13.1). The composer therefore shows exactly what it does.
 * - **Disabled gates submission, not composition** (audit PRD §4.1: "the user's prompt is
 *   preserved through setup and can be resumed"). While the machine boots or a provider
 *   is missing, the send control is disabled and Enter refuses — but the textarea stays
 *   writable, so a prompt typed before the machine is ready is still sitting there when
 *   it is. A greyed-out box would force the user to wait, then retype from memory.
 */

import { ArrowUp, Loader2 } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { ComposerConnectors } from "@/connectors/ui/composer-connectors";
import { cn } from "@/lib/utils";

export interface PromptComposerProps {
  /** The draft. Controlled when both `value` and `onValueChange` are given. */
  value?: string;
  onValueChange?: (value: string) => void;
  /** The starting draft for an uncontrolled composer. */
  defaultValue?: string;
  /** Called with the trimmed, non-empty text. */
  onSubmit: (text: string) => void;
  /** True while a run is in flight: the button spins, submission is refused. */
  busy?: boolean;
  /** True when nothing can be submitted at all (no machine, no provider). */
  disabled?: boolean;
  /** Why submission is refused, shown to the send control as its tooltip. */
  disabledReason?: string | null;
  placeholder?: string;
  /** Focus the textarea on mount — the landing composer does, so typing can start at once. */
  autoFocus?: boolean;
  /** `hero` is the landing's large composer; `inline` is the chat pane's compact one. */
  size?: "hero" | "inline";
  /** The small print under the box. Null suppresses the row. */
  hint?: string | null;
  testId?: string;
  className?: string;
  /** Move focus into the textarea from outside (the command palette's "New project"). */
  focusRef?: (element: HTMLTextAreaElement | null) => void;
  /**
   * The conversation the connector control's switches apply to. Defaults to the connector
   * provider's session; with no provider the control is not rendered at all.
   */
  sessionId?: string | null;
}

const HERO_PLACEHOLDER = "Describe the website you want to create…";

export function PromptComposer({
  value,
  onValueChange,
  defaultValue = "",
  onSubmit,
  busy = false,
  disabled = false,
  disabledReason = null,
  placeholder = HERO_PLACEHOLDER,
  autoFocus = false,
  size = "inline",
  hint = null,
  testId = "prompt-composer",
  className,
  focusRef,
  sessionId,
}: PromptComposerProps): ReactNode {
  const uncontrolled = useRef(defaultValue);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const controlled = value !== undefined && onValueChange !== undefined;
  const draft = controlled ? (value ?? "") : uncontrolled.current;
  const hero = size === "hero";

  const setText = (next: string): void => {
    uncontrolled.current = next;
    if (controlled) onValueChange?.(next);
    // Auto-grow: the box follows its content up to the hero cap; the inline composer
    // stays one row tall (the chat pane's own density), so only the hero grows.
    const element = textarea.current;
    if (element !== null && hero) {
      element.style.height = "auto";
      element.style.height = `${String(Math.min(element.scrollHeight, 220))}px`;
    }
  };

  const submit = (): void => {
    const text = draft.trim();
    if (text.length === 0 || disabled || busy) return;
    if (controlled) onValueChange?.("");
    else {
      // The uncontrolled box must visibly empty too: React re-renders only on state, and
      // a ref alone would leave the typed text in the DOM after it was sent.
      uncontrolled.current = "";
      if (textarea.current !== null) textarea.current.value = "";
    }
    if (textarea.current !== null) textarea.current.style.height = "auto";
    onSubmit(text);
  };

  const canSend = !disabled && !busy && draft.trim().length > 0;

  return (
    <div data-testid={testId} className={cn("w-full", className)}>
      <div
        className={cn(
          "bg-card focus-within:border-primary/60 focus-within:ring-ring/30 rounded-xl border shadow-xs transition-colors focus-within:ring-[3px]",
          hero ? "p-2" : "p-1.5",
        )}
      >
        <label htmlFor={`${testId}-input`} className="sr-only">
          Describe the website you want
        </label>
        <textarea
          id={`${testId}-input`}
          data-testid={`${testId}-input`}
          ref={(element) => {
            textarea.current = element;
            focusRef?.(element);
          }}
          value={draft}
          onChange={(event) => setText(event.target.value)}
          autoFocus={autoFocus}
          rows={hero ? 3 : 1}
          // Editable even when submission is gated: the prompt outlives the wait. The
          // send control (below) is where "not available yet" is enforced and explained.
          enterKeyHint="enter"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder}
          className={cn(
            "placeholder:text-muted-foreground w-full resize-none bg-transparent outline-none",
            hero ? "min-h-[72px] text-[15px] leading-relaxed" : "min-h-[32px] text-[13px]",
            hero ? "px-2 pt-1.5" : "px-1.5 py-1",
          )}
        />
        <div className="flex items-center justify-between gap-2 px-1 pb-0.5 pt-1">
          <div className="flex min-w-0 items-center gap-2">
            {/* Renders nothing without a connector service, so the composer is unchanged there. */}
            <ComposerConnectors {...(sessionId === undefined ? {} : { sessionId })} />
            <span className="text-muted-foreground hidden text-[11px] sm:block">
              {hint ?? "Enter for a new line · use the Arrow button to send"}
            </span>
          </div>
          <button
            type="button"
            data-testid={`${testId}-submit`}
            onClick={submit}
            disabled={!canSend}
            aria-label={busy ? "Working…" : "Create"}
            title={disabled && disabledReason !== null ? disabledReason : "Create (use the Arrow button to send)"}
            className={cn(
              "bg-primary text-primary-foreground hover:bg-primary/90 inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium shadow-xs transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
            )}
          >
            {busy ? (
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              <ArrowUp aria-hidden="true" className="size-4" />
            )}
            {busy ? "Working…" : "Create"}
          </button>
        </div>
      </div>
    </div>
  );
}
