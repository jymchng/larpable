/**
 * The landing page's prompt composer — now a thin wrapper over the one shared
 * {@link Composer} (PRD 06 §5.1: the landing and workspace composers are one component with one
 * behaviour). The rules it keeps:
 *
 * - **Enter inserts a newline**; Ctrl/Cmd+Enter or the Arrow button sends. Sending is always
 *   explicit, so a software keyboard's Enter key cannot accidentally send.
 * - **It grows with its content** up to a cap, then scrolls inside.
 * - **Disabled gates submission, not composition** (audit PRD §4.1): while the machine boots or
 *   a provider is missing, the send control is disabled — but the textarea stays writable, so a
 *   prompt typed before the machine is ready is still there when it is.
 *
 * Two ways to drive it:
 *
 * - `composer` — the full host binding (draft with attachments and mode, structured submission,
 *   run state, queue, capabilities, workspace service). This is how App wires it.
 * - the original text-only props (`value`/`onValueChange`/`defaultValue`, `onSubmit(text)`,
 *   `busy`, `disabled`) for callers that only have a string. Those hosts cannot carry
 *   attachments or a mode, so the parts that would need them are not offered.
 */

import { useState, type ReactNode } from "react";

import { EMPTY_DRAFT, type ComposerDraft } from "@/composer/types";
import { Composer, defaultComposerHint, type ComposerHostProps } from "@/ui/composer/composer";

/** The host half of the Composer's props, as App provides it. */
export type ComposerBinding = ComposerHostProps;

export interface PromptComposerProps {
  /** The draft. Controlled when both `value` and `onValueChange` are given. */
  value?: string;
  onValueChange?: (value: string) => void;
  /** The starting draft for an uncontrolled composer. */
  defaultValue?: string;
  /** Called with the trimmed, non-empty text (text-only hosts). */
  onSubmit?: (text: string) => void;
  /** True while a run is in flight: the button spins, submission is refused. */
  busy?: boolean;
  /** True when nothing can be submitted at all (no machine, no provider). */
  disabled?: boolean;
  /** Why submission is refused, shown to the send control as its tooltip. */
  disabledReason?: string | null;
  placeholder?: string;
  /** Focus the textarea on mount — the landing composer does, so typing can start at once. */
  autoFocus?: boolean;
  /** `hero` is the landing's large composer; `inline` is the compact one. */
  size?: "hero" | "inline";
  /** The small print under the box. Null keeps the default sentence. */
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
  /** The full Composer binding. When given, the text-only props above are ignored. */
  composer?: ComposerBinding;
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
  composer,
}: PromptComposerProps): ReactNode {
  const [own, setOwn] = useState<ComposerDraft>(() => ({ ...EMPTY_DRAFT, text: defaultValue }));
  const controlled = value !== undefined && onValueChange !== undefined;
  const presentation = {
    variant: size === "hero" ? ("hero" as const) : ("chat" as const),
    testIds: { root: testId, input: `${testId}-input`, send: `${testId}-submit`, form: `${testId}-form`, stop: `${testId}-stop` },
    sendLabel: "Create",
    label: "Describe the website you want",
    placeholder,
    autoFocus,
    hint: hint ?? defaultComposerHint(),
    listenToIntents: false,
    ...(className === undefined ? {} : { className }),
    ...(focusRef === undefined ? {} : { focusRef }),
    ...(sessionId === undefined ? {} : { sessionId }),
  };

  if (composer !== undefined) return <Composer {...composer} {...presentation} />;

  const draft = controlled ? { ...own, text: value ?? "" } : own;
  return (
    <Composer
      {...presentation}
      draft={draft}
      onDraftChange={(next) => {
        setOwn(next);
        if (controlled) onValueChange?.(next.text);
      }}
      onSubmit={(submission) => {
        onSubmit?.(submission.text);
      }}
      running={busy}
      canQueue={false}
      disabled={disabled}
      disabledReason={disabledReason}
      projectKey="landing"
      features={{ attachments: false, mentions: false, commands: false, modes: false }}
    />
  );
}
