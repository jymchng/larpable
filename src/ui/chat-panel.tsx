/**
 * The chat pane: the transcript above, one prompt box below.
 *
 * It renders `ChatState` from `src/ui/chat.ts` and nothing else — no fetching, no session, no
 * timers — so a component test can render a transcript that a scripted loop produced and
 * assert the words. Everything a user must be able to do is a control with a testid:
 *
 * - **type and send** (`chat-input`, `chat-send`), disabled with a *reason* when there is
 *   nothing to send to (no machine, no provider, a run in flight);
 * - **stop a run** (`chat-stop`, in the composer where Send was — PRD 06 §5.11);
 * - **follow tool activity** (`chat-tool-activity`), shown as compact expandable details; a run
 *   of consecutive calls collapses into one summary row (`chat-tool-group`, "Read 3 files, wrote
 *   1 file") that expands to those same rows.
 *
 * Tool statuses remain the loop's own (`running`/`ok`/`failed`); output is available on demand.
 */

import { Check, ChevronRight, CircleAlert, Copy, Info, Loader2, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { BUILTIN_COMMANDS } from "@/composer/commands";
import { EMPTY_DRAFT, type ComposerDraft, type ComposerHostCapabilities } from "@/composer/types";

import type { ConnectorToolInfo } from "@/connectors/core/service";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorUi, useOptionalConnectorService } from "@/connectors/ui/context";
import { ConversationConnectorCards } from "@/connectors/ui/conversation-cards";

import { Composer } from "@/ui/composer/composer";
import { useWorkspaceIntents } from "@/workspace/intents";
import { useWorkspaceService } from "@/workspace/react";
import type { ComposerBinding } from "@/ui/prompt-composer";
import { deriveAgentActivity, hasToolActivity } from "@/ui/agent-activity";
import { announceChat, describeChat, type ChatEntry, type ChatState, type ChatToolEntry } from "@/ui/chat";
import { MarkdownView } from "@/ui/markdown-view";
import { IconButton } from "@/ui/components/icon-button";
import { cn } from "@/lib/utils";
import { SLASH_COMMANDS, type SlashCommand } from "@/ui/slash-commands";
import { groupChatEntries, summarizeToolGroup } from "@/ui/tool-summary";

export interface ChatPanelProps {
  state: ChatState;
  onSend: (text: string) => void;
  /**
   * Send a previous user message again. Same path as `onSend`, deliberately: a restored prompt must go
   * through the queue, the blocked gate and the run-in-flight check exactly as a typed one does, so this
   * is *not* a separate "replay" channel that could bypass them. Absent means the caller cannot resend
   * (a read-only transcript), and then the restore control is not rendered at all.
   */
  onRestore?: ((text: string) => void) | undefined;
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
   * The full Composer binding (PRD 06 §5): structured draft, submission, queue, capabilities and
   * workspace service. When given, `onSend`/`draft`/`onDraftChange`/`onSlashCommand` are ignored
   * for the composer (`onStop` is still the default Stop).
   */
  composer?: ComposerBinding;
  /**
   * The conversation's session id, for its connector approvals, connect requests and the
   * composer's per-session connector switches. Defaults to the connector provider's session.
   */
  sessionId?: string | null;
}

export function ChatPanel({
  state,
  onSend,
  onRestore,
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
  composer,
}: ChatPanelProps) {
  // Connectors are optional: without a provider the pane renders exactly as it always has.
  const connectors = useOptionalConnectorService();
  const connectorUi = useConnectorUi();
  const sessionId = sessionIdProp ?? connectorUi.sessionId;
  const resolveTool = connectors === null ? undefined : (name: string) => connectors.describeTool(name);
  // Text-only hosts: controlled when the caller owns the string draft, uncontrolled otherwise.
  const controlled = draft !== undefined && onDraftChange !== undefined;
  const [ownDraft, setOwnDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const blocked = blockedProp ?? unavailableReason !== null;
  // Empty and idle is silent now: `describeChat` returns `""` for that state, so the status row
  // is not rendered at all and the transcript starts at the top of the pane.
  const status = describeChat(state);
  const transcript = useRef<HTMLOListElement>(null);
  useStickToBottom(transcript);
  // Which tool groups the user expanded, by the group's first call id. Held here rather than in
  // the group so a group that re-mounts while the run streams never drops what the user opened,
  // and a running group is never collapsed under them.
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const toggleGroup = useCallback((id: string) => {
    setOpenGroups((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const presentation = {
    variant: "chat" as const,
    testIds: {
      root: "chat-composer",
      input: "chat-input",
      inputId: "chat-prompt",
      send: "chat-send",
      form: "chat-form",
      stop: "chat-stop",
      commands: "chat-slash-suggestions",
    },
    label: "Ask the agent to build or change something",
    className: "px-1.5 py-1",
    sessionId,
    ...(blocked ? { placeholder: "The agent is not available yet." } : {}),
  };
  // The reason, and only when there *is* one to print: `blocked` can be true without a sentence
  // (a booting machine), and an empty paragraph under the prompt would be a layout gap with no
  // message. The machine's own reason reaches the user as the send button's tooltip only.
  const note =
    unavailableReason !== null ? (
      <p data-testid="chat-unavailable" className="text-muted-foreground mt-1 flex items-start gap-1 text-[11.5px]">
        <Info aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
        {unavailableReason}
      </p>
    ) : null;

  const composerNode =
    composer !== undefined ? (
      <Composer
        {...presentation}
        {...composer}
        running={composer.running ?? state.running}
        {...(composer.onStop === undefined ? { onStop } : {})}
        disabled={composer.disabled ?? blocked}
        disabledReason={composer.disabledReason ?? blockedReason}
      >
        {note}
      </Composer>
    ) : (
      <Composer
        {...presentation}
        draft={controlled ? { ...ownDraft, text: draft ?? "" } : ownDraft}
        onDraftChange={(next) => {
          setOwnDraft(next);
          if (controlled) onDraftChange?.(next.text);
        }}
        onSubmit={(submission) => {
          onSend(submission.text);
        }}
        running={state.running}
        onStop={onStop}
        canQueue={false}
        disabled={blocked}
        disabledReason={blockedReason}
        projectKey="workspace"
        host={legacyHost(onSlashCommand, state.running ? onStop : undefined)}
        commands={LEGACY_COMMANDS}
        features={{ attachments: false, mentions: false, modes: false, commands: true }}
      >
        {note}
      </Composer>
    );

  return (
    <section
      data-testid="chat-panel"
      aria-label="Agent conversation"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {/* Idle (empty, or a run that finished normally) shows no status row and no rule under
          it (user request). The row's words reach screen readers through the persistent live
          region below, which also says when a run finished — a region that is only mounted
          while it has something to say would announce nothing. */}
      {status.length > 0 ? (
        // No rule under the row (user request: "when the agent is Thinking…, under it there is
        // a line, remove that line"): the words are the whole row, and a divider there read as
        // the transcript's top edge rather than as a status.
        // With the rule gone, spacing has to do the separating: the row keeps a little more room
        // beneath it, so the status reads as distinct from the transcript rather than as its
        // first line. Padding, not a margin on the transcript, so the announcer above is unmoved.
        <div className="flex items-center gap-1.5 px-2 pt-0.5 pb-1">
          <p
            data-testid="chat-status"
            // While a run is live the words move: a still line ("Thinking…") is indistinguishable
            // from a UI that has stopped, so the sweep and the pulse are the only evidence that
            // work is still happening. Both are off under reduced motion (`globals.css`).
            data-live={state.running ? "true" : "false"}
            className={cn(
              "text-muted-foreground min-w-0 flex-1 truncate font-mono text-[11px]",
              state.running && "chat-status-live",
            )}
          >
            <span className={state.running ? "chat-status-live__sweep" : undefined}>
              {state.running && status.endsWith("…") ? status.slice(0, -1) : status}
            </span>
            {/* The ellipsis is three dots that actually travel, not one glyph that sits still:
                the pause between them is what reads as "still working" at a glance. Decorative —
                the live region below carries the full sentence for a screen reader. */}
            {state.running && status.endsWith("…") ? (
              <span aria-hidden="true" className="chat-status-live__dots">
                <i />
                <i />
                <i />
              </span>
            ) : null}
          </p>
        </div>
      ) : null}
      <p data-testid="chat-status-announcer" className="sr-only" role="status" aria-live="polite">
        {announceChat(state)}
      </p>

      {/* Tool calls are visible only as the transcript's grouped rows; while a run uses tools,
          the active step is announced to screen readers (no visible activity list). */}
      {state.running && hasToolActivity(state.entries) ? <ActivityAnnouncer state={state} resolveTool={resolveTool} /> : null}

      <ol
        ref={transcript}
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
          groupChatEntries(state.entries).map((item) =>
            item.kind === "entry" ? (
              <ChatRow key={item.id} entry={item.entry} resolveTool={resolveTool} onRestore={onRestore} />
            ) : (
              <ToolGroup
                key={`group-${item.id}`}
                id={item.id}
                entries={item.entries}
                open={openGroups.has(item.id)}
                onToggle={toggleGroup}
                resolveTool={resolveTool}
              />
            ),
          )
        )}
        {/* Approvals and connect requests wait at the end of the conversation, above the
            composer, where the run is paused (PRD §16.4). */}
        <ConversationConnectorCards sessionId={sessionId} />
      </ol>

      {/* The one shared Composer (PRD 06 §5): Stop replaces Send while a run is active. */}
      {composerNode}
    </section>
  );
}

/** How close to the end (px) still counts as "reading the newest message". */
export const STICK_TO_BOTTOM_SLACK_PX = 24;

/** Whether a scroll box is showing its end, within `STICK_TO_BOTTOM_SLACK_PX`. */
export function isScrolledToBottom(box: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= STICK_TO_BOTTOM_SLACK_PX;
}

/**
 * Keep the transcript pinned to its newest message while the user is reading it.
 *
 * A phone's keyboard shrinks the transcript from ~600 px to ~150 px; a box that keeps its
 * scrollTop then shows something from the middle of the conversation, and the reply the user
 * is answering slides out of view. So when the transcript was at its end before a resize (or
 * before new content arrived), it is put back at its end; when the user had scrolled up to
 * read history, it is left exactly where they put it.
 */
function useStickToBottom(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const box = ref.current;
    if (box === null) return undefined;
    let pinned = true;
    const onScroll = (): void => {
      pinned = isScrolledToBottom(box);
    };
    const pin = (): void => {
      if (pinned && box.clientHeight > 0) box.scrollTop = box.scrollHeight;
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pin);
    resize?.observe(box);
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(pin);
    mutation?.observe(box, { childList: true, subtree: true, characterData: true });
    const viewport = typeof window === "undefined" ? null : (window.visualViewport ?? null);
    viewport?.addEventListener("resize", pin);
    return () => {
      box.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      mutation?.disconnect();
      viewport?.removeEventListener("resize", pin);
    };
  }, [ref]);
}

/**
 * Text-only hosts (an `onSend(text)` caller) cannot carry a mode, so only the commands that run
 * correctly in the default Agent mode are offered: the actions, `/fix` and `/test`.
 */
const LEGACY_COMMANDS = BUILTIN_COMMANDS.filter(
  (command) => command.kind === "action" || command.name === "fix" || command.name === "test",
);

/** Map the old `onSlashCommand(SlashCommand)` owner onto the registry's host capabilities. */
function legacyHost(
  onSlashCommand: ((command: SlashCommand) => void) | undefined,
  stop: (() => void) | undefined,
): ComposerHostCapabilities {
  const host: ComposerHostCapabilities = stop === undefined ? {} : { stop };
  if (onSlashCommand === undefined) return host;
  const fire = (id: SlashCommand["id"]) => () => {
    const command = SLASH_COMMANDS.find((candidate) => candidate.id === id);
    if (command !== undefined) onSlashCommand(command);
  };
  return {
    ...host,
    openFiles: fire("files"),
    openTerminal: fire("terminal"),
    openPreview: fire("preview"),
    build: fire("build"),
    openSettings: fire("settings"),
    clearConversation: fire("clear"),
  };
}

type ToolResolver = ((toolName: string) => ConnectorToolInfo | null) | undefined;

/**
 * Copy-to-clipboard for a transcript row, with the two states a copy control needs to be honest about.
 *
 * The failure case is not decoration: `navigator.clipboard` is absent in an insecure context (a plain
 * `http://` origin other than localhost) and `writeText` rejects when the document is not focused. A
 * button that silently does nothing there is worse than no button, so the catch swaps the glyph to a
 * crossing alert briefly — the user sees that the copy did not happen.
 *
 * `restore` is a different gesture and gets no confirmation: re-sending a prompt is visible in the
 * transcript immediately (the turn starts), so a tick would be reporting a thing the user can already see.
 */
function useRowActions(text: string): {
  copied: "idle" | "done" | "failed";
  copy: () => void;
} {
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (copied === "idle") return;
    const timer = setTimeout(() => setCopied("idle"), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = useCallback(() => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied("done");
      } catch {
        setCopied("failed");
      }
    })();
  }, [text]);
  return { copied, copy };
}

function ChatRowActions({
  text,
  onRestore,
}: {
  text: string;
  onRestore?: (() => void) | undefined;
}): ReactNode {
  const { copied, copy } = useRowActions(text);
  return (
    <div
      data-testid="chat-row-actions"
      // Revealed on hover or keyboard focus, and always shown on a coarse pointer where there is no
      // hover to reveal it with. `opacity` rather than `hidden` so the buttons stay focusable — a
      // `hidden` control is the usual way a "hover only" affordance becomes unreachable by keyboard.
      className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100"
    >
      <IconButton
        testId="chat-row-copy"
        label={copied === "failed" ? "Copy failed" : "Copy message"}
        hint={copied === "failed" ? "The clipboard is not available here." : "Copy message"}
        tone={copied === "failed" ? "stop" : "muted"}
        className="size-6"
        onClick={copy}
      >
        {copied === "done" ? (
          <Check aria-hidden="true" className="size-3" />
        ) : copied === "failed" ? (
          <CircleAlert aria-hidden="true" className="size-3" />
        ) : (
          <Copy aria-hidden="true" className="size-3" />
        )}
      </IconButton>
      {onRestore === undefined ? null : (
        <IconButton
          testId="chat-row-restore"
          label="Send this message again"
          hint="Send this message again"
          className="size-6"
          onClick={onRestore}
        >
          <RotateCcw aria-hidden="true" className="size-3" />
        </IconButton>
      )}
    </div>
  );
}

function ChatRow({
  entry,
  resolveTool,
  onRestore,
}: {
  entry: ChatEntry;
  resolveTool?: ToolResolver;
  /** Present for a `user` entry when the caller can send it again; absent means the action is unavailable. */
  onRestore?: ((text: string) => void) | undefined;
}): ReactNode {
  switch (entry.kind) {
    case "user":
      return (
        <li data-testid="chat-user" className="group flex flex-col items-end gap-1">
          <p className="bg-primary text-primary-foreground max-w-[85%] rounded-lg px-2 py-1 text-[13px] break-words whitespace-pre-wrap">
            {entry.text}
          </p>
          {entry.mode !== undefined || (entry.attachments?.length ?? 0) > 0 ? <UserEntryMeta entry={entry} /> : null}
          {/* Copy, and send-again when the caller can. A user message is the one kind that can be
              replayed exactly — it is text the user typed, and `onRestore` feeds it back through the
              same send path as the composer, so a restored prompt behaves like a freshly typed one
              (it does not bypass the queue, the blocked gate or the run-in-flight rule). */}
          <ChatRowActions
            text={entry.text}
            onRestore={onRestore === undefined ? undefined : () => onRestore(entry.text)}
          />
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
          className="group flex flex-col items-start break-words"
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
          {/* Copy only. There is no "restore" for an assistant turn: re-running it would mean
              replaying the user's prompt, which their own row already offers, and duplicating the
              control here would imply the reply is replayable on its own terms. Hidden while the
              entry is still streaming, because a half-written reply is not what anyone means to copy. */}
          {entry.streaming ? null : <ChatRowActions text={entry.text} />}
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
          {/*
            Wrapped, not a bare text node. A provider error carries the provider's own message, which can run to
            hundreds of unbroken characters (a key-limit URL is one: a single 200-character token with no spaces),
            and a bare node in a flex row cannot wrap that — it pushed the notice past the panel's border and
            under the next column. `min-w-0` is required as well as `break-words`: a flex item's default
            `min-width: auto` is the content's min-content size, so the child would still refuse to shrink.
          */}
          <span className="min-w-0 break-words">{entry.text}</span>
        </li>
      );
  }
}

/**
 * A run of consecutive tool calls as one line: "Read 3 files, wrote 1 file, ran 1 command".
 *
 * The button toggles the same rows the transcript showed before, unchanged. They stay in the
 * document while collapsed (`hidden`), so `aria-controls` always points at a real element and a
 * row the user opened inside keeps its own state across a collapse.
 */
function ToolGroup({
  id,
  entries,
  open,
  onToggle,
  resolveTool,
}: {
  id: string;
  entries: readonly ChatToolEntry[];
  open: boolean;
  onToggle: (id: string) => void;
  resolveTool?: ToolResolver;
}): ReactNode {
  const summary = summarizeToolGroup(entries, resolveTool);
  const listId = `chat-tool-group-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const status = summary.running ? "running" : summary.failed > 0 ? "failed" : "ok";
  return (
    <li
      data-testid="chat-tool-group"
      data-status={status}
      data-count={entries.length}
      className="text-muted-foreground px-1 py-0.5 text-[11px]"
    >
      <button
        type="button"
        data-testid="chat-tool-group-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => onToggle(id)}
        className="flex min-h-7 w-full cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:min-h-11"
      >
        {summary.running ? (
          <Loader2 aria-hidden="true" className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
        ) : summary.failed > 0 ? (
          <CircleAlert aria-hidden="true" className="text-destructive size-3 shrink-0" />
        ) : (
          <Check aria-hidden="true" className="size-3 shrink-0" />
        )}
        <span data-testid="chat-tool-group-summary" className="min-w-0 flex-1 truncate">
          {summary.text}
        </span>
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}
        />
      </button>
      <ul id={listId} hidden={!open} aria-label={`${String(entries.length)} tool calls`} className="border-border/60 ml-2 border-l pl-1">
        {entries.map((entry) => (
          <ToolRow key={entry.id} entry={entry} connector={resolveTool?.(entry.name) ?? null} />
        ))}
      </ul>
    </li>
  );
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
          {connector === null && entry.status !== "running" ? <ToolFileLink entry={entry} /> : null}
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

/** PRD 06 §5.4/§5.8: what was attached and which mode the message ran in, under the bubble. */
function UserEntryMeta({ entry }: { entry: Extract<ChatEntry, { kind: "user" }> }): ReactNode {
  const intents = useWorkspaceIntents();
  return (
    <div data-testid="chat-user-meta" className="flex max-w-[85%] flex-wrap justify-end gap-1 text-[11px] max-lg:text-xs">
      {entry.mode !== undefined ? (
        <span data-testid="chat-user-mode" className="border-border text-muted-foreground rounded-full border px-1.5 py-0.5">
          {entry.mode === "plan" ? "Plan mode" : "Ask mode"}
        </span>
      ) : null}
      {(entry.attachments ?? []).map((attachment, index) => {
        const label = attachment.kind === "workspace-directory" ? `${attachment.path ?? attachment.name}/` : (attachment.path ?? attachment.name);
        const openable = attachment.kind === "workspace-file" && attachment.path !== undefined && intents !== null;
        return openable ? (
          <button
            key={`${label}-${String(index)}`}
            type="button"
            data-testid="chat-user-attachment"
            title={`Open ${label} in the Explorer`}
            onClick={() => intents.dispatch({ type: "openFile", path: attachment.path as string })}
            className="border-border text-foreground/80 hover:text-foreground max-w-full truncate rounded-full border px-1.5 py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:tap-target"
          >
            {label}
          </button>
        ) : (
          <span key={`${label}-${String(index)}`} data-testid="chat-user-attachment" className="border-border text-muted-foreground max-w-full truncate rounded-full border px-1.5 py-0.5">
            {label}
            {attachment.kind === "local-file" ? " (local)" : ""}
          </span>
        );
      })}
    </div>
  );
}

/** The fs tools whose `path` argument names a file that exists after a successful call. */
const FILE_TOOLS: ReadonlySet<string> = new Set(["read_file", "write_file", "edit_file"]);

/** The workspace-relative path a file tool touched, or null (PRD 06 §5.13: clickable references). */
export function toolFilePath(entry: Pick<ChatToolEntry, "name" | "status" | "argumentsJson">, root: string): string | null {
  if (!FILE_TOOLS.has(entry.name) || entry.status !== "ok" || entry.argumentsJson === undefined) return null;
  let path: unknown;
  try {
    path = (JSON.parse(entry.argumentsJson) as { path?: unknown }).path;
  } catch {
    return null;
  }
  if (typeof path !== "string" || path.trim() === "") return null;
  const prefix = `${root.replace(/\/+$/, "")}/`;
  const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path.startsWith("/") ? null : path.replace(/^\.\//, "");
  return relative === null || relative === "" ? null : relative;
}

function ToolFileLink({ entry }: { entry: ChatToolEntry }): ReactNode {
  const intents = useWorkspaceIntents();
  const service = useWorkspaceService();
  if (intents === null) return null;
  const path = toolFilePath(entry, service?.root ?? "/workspace");
  if (path === null) return null;
  return (
    <button
      type="button"
      data-testid="chat-tool-open-file"
      title={`Open ${path} in the Explorer`}
      onClick={(event) => {
        // Inside <summary>: opening the file must not also toggle the details.
        event.preventDefault();
        event.stopPropagation();
        intents.dispatch({ type: "openFile", path });
      }}
      className="text-foreground/80 hover:text-foreground max-w-[45%] shrink truncate rounded px-1 underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {path}
    </button>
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
 * What the agent is doing right now, for screen readers only.
 *
 * The visible "Working on your website" activity list was removed (user request): the
 * transcript's grouped tool calls already show the work. What stays is the polite live
 * region — `deriveAgentActivity` folds the transcript's tool calls into human phrases, and
 * only the currently-active one is announced, so a screen reader hears the run's progress
 * without every tool output being read out (§21: streaming output must not be disruptive).
 */
function ActivityAnnouncer({ state, resolveTool }: { state: ChatState; resolveTool?: ToolResolver }): ReactNode {
  const { activePhrase } = deriveAgentActivity(state, resolveTool);
  return (
    <p data-testid="chat-activity-announcer" className="sr-only" role="status" aria-live="polite">
      {activePhrase ?? ""}
    </p>
  );
}
