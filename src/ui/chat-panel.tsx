/**
 * The chat pane: the transcript above, one prompt box below.
 *
 * It renders `ChatState` from `src/ui/chat.ts` and nothing else — no fetching, no session, no
 * timers — so a component test can render a transcript that a scripted loop produced and
 * assert the words. Everything a user must be able to do is a control with a testid:
 *
 * - **type and send** (`chat-input`, `chat-send`), disabled with a *reason* when there is
 *   nothing to send to (no machine, no provider, a run in flight);
 * - **stop a run** (`chat-stop`), which is the §13 "cancellation" half of build progress;
 * - **follow tool activity** (`chat-tool-activity`), shown as a compact status line without
 *   expandable tool-call cards or raw tool output.
 *
 * Tool statuses remain the loop's own (`running`/`ok`/`failed`); raw output stays out of the
 * conversation UI.
 */

import { Check, CircleAlert, CircleStop, FilePen, FileSearch, Globe, Hammer, Info, Loader2, MonitorPlay, Package, Send, SquareTerminal, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { deriveAgentActivity, hasToolActivity, type ActivityKind } from "@/ui/agent-activity";
import { describeChat, type ChatEntry, type ChatState, type ChatToolEntry } from "@/ui/chat";
import { MarkdownView } from "@/ui/markdown-view";
import { cn } from "@/lib/utils";
import { filterSlashCommands, type SlashCommand } from "@/ui/slash-commands";

export interface ChatPanelProps {
  state: ChatState;
  onSend: (text: string) => void;
  onStop: () => void;
  /**
   * The *configuration* reason the prompt cannot be used (no key, no model), or null.
   *
   * A disabled box with no explanation is the single most common way this kind of UI lies, so a
   * setting that is simply absent is still printed here — nothing “happened” that a toast could
   * announce, and the gap stays true until the user fixes it.
   *
   * What is *not* printed here any more is the machine's state (user request: "DO NOT DUPLICATE:
   * YOU ALREADY HAVE A TOAST"): "The Linux machine is booting, so the agent has no filesystem to
   * work in yet." was laid out under the prompt and announced as a blue toast over the same
   * window at the same moment. The gate is `blocked`, and the sentence is `blockedReason`, which
   * reaches the user through the send button's tooltip.
   */
  unavailableReason: string | null;
  /**
   * Whether a turn can be sent at all, when it is not `unavailableReason` that says so (a booting
   * machine, a stopped one, no machine yet). Defaults to `unavailableReason !== null`, so a
   * caller that only has a reason keeps the old behaviour.
   */
  blocked?: boolean;
  /** The whole reason, machine included, for the send button's tooltip. */
  blockedReason?: string | null;
  className?: string;
  /** Placeholder for the empty transcript; the caller supplies the product's wording. */
  emptyHint?: string;
  /**
   * The draft, when the caller owns it. The landing page's composer and this prompt box are
   * one flow — a prompt typed on the landing page is already here when the workspace opens —
   * so App holds the draft and both composers read from it. Without these props the box
   * keeps its own draft, exactly as it always has.
   */
  draft?: string;
  onDraftChange?: (draft: string) => void;
  /** Optional backend-supported models for the responsive action bar. */
  modelId?: string;
  modelIds?: readonly string[];
  onModelChange?: (model: string) => void;
  onOpenSettings?: () => void;
  toolOptions?: readonly { name: string; description: string }[];
  selectedTools?: readonly string[];
  onToolsChange?: (tools: string[]) => void;
  /** Optional owner dispatch for slash commands that require application-level actions. */
  onSlashCommand?: (command: SlashCommand) => void;
}

export function ChatPanel({
  state,
  onSend,
  onStop,
  unavailableReason,
  blocked: blockedProp,
  blockedReason = null,
  className,
  emptyHint = "Describe the site you want. The agent writes files in the guest, builds them and previews the result.",
  draft,
  onDraftChange,
  modelId,
  modelIds = [],
  onModelChange,
  onOpenSettings,
  toolOptions = [],
  selectedTools = [],
  onToolsChange,
  onSlashCommand,
}: ChatPanelProps) {
  // Controlled when the caller owns the draft, uncontrolled when it does not — the old
  // behaviour, kept whole for a pane rendered on its own.
  const controlled = draft !== undefined && onDraftChange !== undefined;
  const [internalDraft, setInternalDraft] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelSelectRef = useRef<HTMLSelectElement>(null);
  const toolsDetailsRef = useRef<HTMLDetailsElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const value = controlled ? (draft ?? "") : internalDraft;
  const setDraft = controlled ? onDraftChange : setInternalDraft;
  const blocked = blockedProp ?? unavailableReason !== null;
  const canSend = !blocked && !state.running && value.trim().length > 0;
  // Empty and idle is silent now: `describeChat` returns `""` for that state, so the status row
  // is not rendered at all and the transcript starts at the top of the pane.
  const status = describeChat(state);
  const commandActions: Partial<Record<SlashCommand["id"], () => void>> = {
    ...(onSlashCommand === undefined ? {} : Object.fromEntries(
      filterSlashCommands("").map((command) => [command.id, () => onSlashCommand(command)]),
    )),
    ...(onOpenSettings === undefined ? {} : { settings: onOpenSettings }),
    ...(state.running ? { stop: onStop } : {}),
    ...(onModelChange === undefined ? {} : { model: () => { modelSelectRef.current?.focus(); } }),
    ...(onToolsChange === undefined ? {} : { tools: () => { if (toolsDetailsRef.current !== null) toolsDetailsRef.current.open = true; } }),
    help: () => setHelpOpen(true),
  };
  const slashQuery = value.match(/^\/(\S*)$/);
  const slashSuggestions = slashQuery === null ? [] : filterSlashCommands(slashQuery[1]!);
  const dispatchSlashCommand = (command: SlashCommand) => {
    if (commandActions[command.id] !== undefined) commandActions[command.id]!();
    else if (command.requiresModel === true) onSend(command.id === "compact"
      ? "Summarize and compact the conversation context so far."
      : "Explain the current project and conversation context.");
    setDraft("");
  };

  // Controlled drafts may arrive from the landing composer or survive a hidden-tab switch;
  // size them on render as well as on keystrokes so prefilled multiline drafts fit immediately.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null) return;
    textarea.style.height = "auto";
    const maxHeight = 160;
    textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [value]);

  const submit = () => {
    const text = value.trim();
    if (text.length === 0 || blocked || state.running) return;
    setDraft("");
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.overflowY = "hidden";
    }
    onSend(text);
  };

  return (
    <section
      data-testid="chat-panel"
      aria-label="Agent conversation"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {status.length > 0 || state.running ? (
        <div className="flex items-center gap-1.5 border-b px-2 py-0.5">
          <p
            data-testid="chat-status"
            aria-live="polite"
            className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-[11px]"
          >
            {status}
          </p>
          {state.running ? (
            <IconButton
              testId="chat-stop"
              label="Stop the run"
              hint="Stop the agent after the current tool call"
              tone="stop"
              onClick={onStop}
            >
              <CircleStop aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
      ) : null}

      {/* Tool calls remain visible only as compact activity lines; raw output is not part of
          the conversation transcript. */}
      {state.running && hasToolActivity(state.entries) ? <ActivityTimeline state={state} /> : null}

      <ol
        data-testid="chat-transcript"
        aria-label="Transcript"
        className="min-h-0 flex-1 space-y-1 overflow-y-auto px-1.5 py-1"
      >
        {state.entries.length === 0 ? (
          // Smaller than a message on purpose (user request: "the placeholder text in the agent tab
          // can be smaller"): 12 px is the size the tool rows use, so the hint reads as chrome
          // beside the conversation rather than as the first thing the agent said.
          <li data-testid="chat-empty" className="text-muted-foreground px-1 py-1 text-[12px]">
            {emptyHint}
          </li>
        ) : (
          state.entries.map((entry) => <ChatRow key={entry.id} entry={entry} />)
        )}
      </ol>

      <form
        data-testid="chat-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="border-t px-1.5 py-1"
      >
        {onModelChange !== undefined && modelId !== undefined && modelIds.length > 0 ? (
          <div className="mb-1 flex min-w-0 items-center justify-between gap-2" data-testid="chat-action-bar">
            <label className="flex min-w-0 items-center gap-1.5">
              <span className="text-muted-foreground shrink-0 text-[10px]">Model</span>
              <select
                ref={modelSelectRef}
                data-testid="chat-model-select"
                aria-label="Choose model"
                value={modelId}
                onChange={(event) => onModelChange(event.target.value)}
                className="bg-background text-foreground min-w-0 max-w-36 rounded border px-1.5 py-1 text-[11px]"
              >
                {modelIds.map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>
            {onOpenSettings !== undefined ? (
              <button
                type="button"
                data-testid="chat-more-actions"
                aria-label="Open AI settings"
                onClick={onOpenSettings}
                className="text-muted-foreground hover:text-foreground min-h-8 shrink-0 rounded px-2 text-[11px]"
              >More</button>
            ) : null}
          </div>
        ) : null}
        {onToolsChange !== undefined && toolOptions.length > 0 ? (
          <details ref={toolsDetailsRef} data-testid="chat-tool-selection" className="mb-1">
            <summary className="text-muted-foreground cursor-pointer text-[11px]">Tools ({selectedTools.length}/{toolOptions.length})</summary>
            <div className="grid max-h-32 grid-cols-2 gap-1 overflow-y-auto py-1">
              {toolOptions.map((tool) => (
                <label key={tool.name} className="flex items-center gap-1 text-[11px]" title={tool.description}>
                  <input type="checkbox" checked={selectedTools.includes(tool.name)} onChange={(event) => onToolsChange(event.target.checked ? [...selectedTools, tool.name] : selectedTools.filter((name) => name !== tool.name))} />
                  {tool.name}
                </label>
              ))}
            </div>
          </details>
        ) : null}
        {slashQuery !== null ? (
          <ul data-testid="chat-slash-suggestions" role="listbox" className="mb-1 rounded border p-1">
            {slashSuggestions.length > 0 ? slashSuggestions.map((command) => (
              <li key={command.id} role="option">
                <button type="button" className="w-full rounded px-2 py-1 text-left text-xs hover:bg-muted" onClick={() => dispatchSlashCommand(command)}>{command.label} — {command.description}</button>
              </li>
            )) : <li className="text-muted-foreground px-2 py-1 text-xs">No matching commands</li>}
          </ul>
        ) : null}
        {helpOpen ? (
          <div data-testid="chat-slash-help" role="region" aria-label="Slash command help" className="mb-1 max-h-32 overflow-y-auto rounded border p-1">
            {filterSlashCommands("").map((command) => (
              <p key={command.id} className="text-[11px]"><code>{command.label}</code> — {command.description}</p>
            ))}
          </div>
        ) : null}
        <label htmlFor="chat-prompt" className="sr-only">
          Ask the agent to build or change something
        </label>
        <div className="flex items-end gap-1.5">
          <textarea
            ref={textareaRef}
            id="chat-prompt"
            data-testid="chat-input"
            value={value}
            onChange={(event) => {
              const textarea = event.currentTarget;
              textarea.style.height = "auto";
              const maxHeight = 160;
              textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
              textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
              setDraft(textarea.value);
            }}
            // Focusing the box on a phone scrolls the keyboard up over the composer unless the
            // browser is told to keep it in view; `block: nearest` is the least jarring scroll.
            onFocus={(event) => {
              event.currentTarget.scrollIntoView({ block: "nearest" });
            }}
            rows={1}
            // Writable even while blocked (audit PRD §4.1: the prompt survives setup and can
            // be resumed): the send control and `submit()` enforce availability, not the box.
            // A greyed-out box would make the user wait for the boot and then retype from
            // memory; a writable one hands the same wait a sentence and a kept draft.
            enterKeyHint="enter"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={
              blocked ? "The agent is not available yet." : "Build me a landing page with a hero…"
            }
            // 16 px below `lg` is not a style choice: iOS Safari zooms the page when a focused
            // field's text is smaller than that, and a zoomed app is a broken app. The laptop
            // size stays 12.5 px, where density is worth more than a magnifier.
            className="border-input bg-background focus-visible:ring-ring min-h-[38px] max-h-[160px] flex-1 resize-none overflow-y-hidden rounded-md border px-1.5 py-0.5 font-mono text-base outline-none focus-visible:ring-[3px] disabled:opacity-60 sm:text-[12.5px]"
          />
          {/* Enter in the composer always inserts a newline; Send submits explicitly. */}
          {/* Send is the prompt's primary action, so it keeps the filled (primary) variant
              rather than the ghost one: the pictogram is the label, the fill is the emphasis. */}
          <Button
            type="submit"
            size="icon"
            data-testid="chat-send"
            aria-label={state.running ? "Sending…" : "Send the prompt"}
            // The machine's own reason, when there is one, without printing it in the pane.
            title={blockedReason ?? "Send the prompt"}
            disabled={!canSend}
            className="size-9 lg:size-8"
          >
            {state.running ? (
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              <Send aria-hidden="true" className="size-4" />
            )}
          </Button>
        </div>
        {/* The reason, and only when there *is* one to print: `blocked` can be true without a
            sentence (a booting machine), and an empty paragraph under the prompt would be the
            worst of both worlds — a layout gap with no message. */}
        {unavailableReason !== null ? (
          <p
            data-testid="chat-unavailable"
            className="text-muted-foreground mt-1 flex items-start gap-1 text-[11.5px]"
          >
            <Info aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
            {unavailableReason}
          </p>
        ) : null}
      </form>
    </section>
  );
}

function ChatRow({ entry }: { entry: ChatEntry }): ReactNode {
  switch (entry.kind) {
    case "user":
      return (
        <li data-testid="chat-user" className="flex justify-end">
          <p className="bg-primary text-primary-foreground max-w-[85%] rounded-lg px-2 py-1 text-[13px] break-words whitespace-pre-wrap">
            {entry.text}
          </p>
        </li>
      );

    case "assistant":
      // The reply is markdown (§7.2): headings, lists, code. The parser produces data and
      // the renderer produces elements — no HTML sink anywhere — and a streaming entry
      // re-parses every frame, which is why an unclosed fence renders as code, not prose.
      return (
        <li
          data-testid="chat-assistant"
          data-streaming={entry.streaming ? "true" : "false"}
          className="flex justify-start break-words"
        >
          <div className="bg-muted/70 max-w-[90%] rounded-xl px-2.5 py-1.5 text-[13px]">
            <MarkdownView text={entry.text} />
            {entry.streaming ? (
              <span
                aria-hidden="true"
                className="bg-foreground ml-0.5 inline-block h-3.5 w-1.5 animate-pulse align-text-bottom"
              />
            ) : null}
          </div>
        </li>
      );

    case "tool":
      return <ToolRow entry={entry} />;

    case "notice":
      return (
        <li
          data-testid="chat-notice"
          data-tone={entry.tone}
          className={cn(
            "flex items-start gap-1.5 rounded-md border px-1.5 py-1 text-[12px]",
            entry.tone === "error"
              ? "border-destructive/30 bg-destructive/10 text-destructive-text"
              : entry.tone === "warn"
                ? "border-warning/30 bg-warning/10"
                : "text-muted-foreground",
          )}
        >
          {entry.tone === "info" ? (
            <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          )}
          {entry.text}
        </li>
      );
  }
}

function ToolRow({ entry }: { entry: ChatToolEntry }): ReactNode {
  return (
    <li
      data-testid="chat-tool-activity"
      data-tool={entry.name}
      data-status={entry.status}
      aria-label={`${entry.label}: ${entry.status}`}
      className="text-muted-foreground flex items-center gap-1 px-2 py-0.5 text-[11px]"
    >
      {entry.status === "running" ? (
        <Loader2 aria-hidden="true" className="size-3 animate-spin" />
      ) : entry.status === "ok" ? (
        <Check aria-hidden="true" className="size-3" />
      ) : (
        <CircleAlert aria-hidden="true" className="text-destructive size-3" />
      )}
      <span className="truncate">{entry.label}</span>
    </li>
  );
}

/**
 * The activity kinds' icons, in one place: recognition over recall, the same icon for the
 * same kind of work everywhere the timeline is shown.
 */
const ACTIVITY_ICONS: Record<ActivityKind, ReactNode> = {
  read: <FileSearch aria-hidden="true" />,
  write: <FilePen aria-hidden="true" />,
  command: <SquareTerminal aria-hidden="true" />,
  scaffold: <Package aria-hidden="true" />,
  build: <Hammer aria-hidden="true" />,
  netlify: <Globe aria-hidden="true" />,
  preview: <MonitorPlay aria-hidden="true" />,
  other: <Wrench aria-hidden="true" />,
};

/**
 * The live activity timeline (§7.3): "✓ Installed dependencies ● Building the homepage".
 *
 * Derived, not remembered: `deriveAgentActivity` folds the transcript's tool calls into
 * human lines, and this component renders them with the state each call actually
 * reported — done, active, failed. It is a polite live region, so a screen reader hears
 * the newest line without the transcript's every tool output being announced; §21's
 * "streaming output must not be disruptive" is why the region carries only the phrases,
 * never the output text.
 */
function ActivityTimeline({ state }: { state: ChatState }): ReactNode {
  const activity = deriveAgentActivity(state);
  if (activity.items.length === 0) return null;
  return (
    <div
      data-testid="chat-activity"
      role="status"
      aria-label="Agent activity"
      className="bg-card/60 mx-1.5 mt-1 rounded-lg border px-2 py-1.5"
    >
      <p className="text-muted-foreground text-[10px] font-semibold tracking-[0.1em] uppercase">
        {activity.headline}
      </p>
      <ol className="mt-1 space-y-0.5" aria-live="polite">
        {activity.items.map((item) => (
          <li
            key={item.id}
            data-testid="chat-activity-item"
            data-state={item.state}
            className={cn(
              "flex items-center gap-1.5 text-[12px]",
              item.state === "failed" && "text-destructive",
            )}
          >
            <span aria-hidden="true" className="text-muted-foreground shrink-0 [&_svg]:size-3.5">
              {ACTIVITY_ICONS[item.kind]}
            </span>
            <span className="min-w-0 flex-1 truncate">{item.phrase}</span>
            {item.state === "done" ? (
              <Check aria-hidden="true" className="text-success size-3.5 shrink-0" />
            ) : item.state === "active" ? (
              <Loader2 aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0 animate-spin" />
            ) : (
              <X aria-hidden="true" className="text-destructive size-3.5 shrink-0" />
            )}
          </li>
        ))}
      </ol>
      {activity.activePhrase !== null ? (
        <p className="sr-only" aria-live="polite">
          {activity.activePhrase}
        </p>
      ) : null}
    </div>
  );
}
