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
 * - **follow tool activity** (`chat-tool-activity`), shown as compact expandable details.
 *
 * Tool statuses remain the loop's own (`running`/`ok`/`failed`); output is available on demand.
 */

import { Check, CircleAlert, CircleStop, FilePen, FileSearch, Globe, Hammer, Info, Loader2, MonitorPlay, Package, Plug, Send, SquareTerminal, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ConnectorToolInfo } from "@/connectors/core/service";
import { ComposerConnectors } from "@/connectors/ui/composer-connectors";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorUi, useOptionalConnectorService } from "@/connectors/ui/context";
import { ConversationConnectorCards } from "@/connectors/ui/conversation-cards";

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
  /** Optional owner dispatch for slash commands that require application-level actions. */
  onSlashCommand?: (command: SlashCommand) => void;
  /**
   * The conversation's session id, for its connector approvals, connect requests and the
   * composer's per-session connector switches. Defaults to the connector provider's session.
   */
  sessionId?: string | null;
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
  onSlashCommand,
  sessionId: sessionIdProp,
}: ChatPanelProps) {
  // Connectors are optional: without a provider the pane renders exactly as it always has.
  const connectors = useOptionalConnectorService();
  const connectorUi = useConnectorUi();
  const sessionId = sessionIdProp ?? connectorUi.sessionId;
  const resolveTool = connectors === null ? undefined : (name: string) => connectors.describeTool(name);
  // Controlled when the caller owns the draft, uncontrolled when it does not — the old
  // behaviour, kept whole for a pane rendered on its own.
  const controlled = draft !== undefined && onDraftChange !== undefined;
  const [internalDraft, setInternalDraft] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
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
    ...(state.running ? { stop: onStop } : {}),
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
      {state.running && hasToolActivity(state.entries) ? <ActivityTimeline state={state} resolveTool={resolveTool} /> : null}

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
          state.entries.map((entry) => <ChatRow key={entry.id} entry={entry} resolveTool={resolveTool} />)
        )}
        {/* Approvals and connect requests wait at the end of the conversation, above the
            composer, where the run is paused (PRD §16.4). */}
        <ConversationConnectorCards sessionId={sessionId} />
      </ol>

      <form
        data-testid="chat-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="border-t px-1.5 py-1"
      >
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
          <ComposerConnectors sessionId={sessionId} className="self-end pb-0.5" />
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

type ToolResolver = ((toolName: string) => ConnectorToolInfo | null) | undefined;

function ChatRow({ entry, resolveTool }: { entry: ChatEntry; resolveTool?: ToolResolver }): ReactNode {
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
      return <ToolRow entry={entry} connector={resolveTool?.(entry.name) ?? null} />;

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

function ToolRow({ entry, connector = null }: { entry: ChatToolEntry; connector?: ConnectorToolInfo | null }): ReactNode {
  const args = "argumentsJson" in entry ? entry.argumentsJson : undefined;
  // A connector tool reads as its connector and operation, with the connector's icon — not as
  // the namespaced tool name the model sees.
  const label = connector !== null ? `${connector.connectorName} · ${connector.title}` : entry.label;
  return (
    <li
      data-testid="chat-tool-activity"
      data-tool={entry.name}
      data-status={entry.status}
      {...(connector !== null ? { "data-connector": connector.connectorId } : {})}
      className="text-muted-foreground px-1 py-0.5 text-[11px]"
    >
      <details className="group rounded-md border border-transparent open:border-border/60 open:bg-muted/20">
        <summary
          data-testid="chat-tool-toggle"
          aria-label={`${label}: ${entry.status}; show details`}
          className="flex min-h-7 cursor-pointer list-none items-center gap-1.5 rounded px-1.5 py-1 outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden motion-reduce:transition-none"
        >
          {entry.status === "running" ? (
            <Loader2 aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />
          ) : entry.status === "ok" ? (
            <Check aria-hidden="true" className="size-3" />
          ) : (
            <CircleAlert aria-hidden="true" className="text-destructive size-3" />
          )}
          {connector !== null ? (
            <ConnectorIcon id={connector.connectorId} name={connector.connectorName} icon={connector.icon} size="xs" />
          ) : null}
          <span className="min-w-0 flex-1 truncate" data-testid="chat-tool-label">{label}</span>
          {connector !== null && entry.durationMs !== null ? (
            <span className="shrink-0 tabular-nums">{entry.durationMs} ms</span>
          ) : null}
          <span className="shrink-0 capitalize">{entry.status}</span>
          <span aria-hidden="true" className="transition-transform group-open:rotate-90 motion-reduce:transition-none">›</span>
        </summary>
        <div data-testid="chat-tool-details" className="animate-in fade-in-0 slide-in-from-top-1 duration-150 px-2 pb-2 pt-1 motion-reduce:animate-none">
          {connector !== null ? (
            <p data-testid="chat-tool-connector" className="mb-1 text-[10px]">
              {connector.connectorName} · {connector.accountLabel} · <code>{connector.capability}</code>
            </p>
          ) : null}
          {args !== undefined ? <ToolDetail label="Arguments" value={args} testId="chat-tool-arguments" /> : null}
          {entry.output.length > 0 ? <ToolDetail label="Output" value={entry.output} testId="chat-tool-output" /> : null}
          {entry.result !== null ? <ToolDetail label="Result" value={entry.result} testId="chat-tool-result" /> : null}
          {entry.error !== null ? <ToolDetail label="Error" value={entry.error} testId="chat-tool-error" /> : null}
          <p data-testid="chat-tool-status" className="text-[10px]">Status: {entry.status}</p>
          {entry.durationMs !== null ? <p data-testid="chat-tool-duration" className="text-[10px]">Duration: {entry.durationMs} ms</p> : null}
          {entry.truncated ? <p data-testid="chat-tool-truncated" className="text-[10px]">Output truncated</p> : null}
        </div>
      </details>
    </li>
  );
}

function ToolDetail({ label, value, testId }: { label: string; value: string; testId: string }): ReactNode {
  return (
    <section className="mb-1 last:mb-0">
      <h3 className="text-[10px] font-semibold">{label}</h3>
      <pre data-testid={testId} className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-background/70 p-1 font-mono text-[10px]">{value}</pre>
    </section>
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
  connector: <Plug aria-hidden="true" />,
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
function ActivityTimeline({ state, resolveTool }: { state: ChatState; resolveTool?: ToolResolver }): ReactNode {
  const activity = deriveAgentActivity(state, resolveTool);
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
              {item.connector !== undefined ? (
                <ConnectorIcon id={item.connector.connectorId} name={item.connector.connectorName} icon={item.connector.icon} size="xs" />
              ) : (
                ACTIVITY_ICONS[item.kind]
              )}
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
