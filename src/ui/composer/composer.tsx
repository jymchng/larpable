/**
 * The Composer (PRD 06 §5): the one prompt surface, used by the landing page (`variant="hero"`)
 * and the workspace chat (`variant="chat"`). Both look identical (user request: same rounded
 * input area, same toolbar, same send icon button); `hero` only changes defaults (placeholder,
 * the send button's accessible name) and behaviour (no intent listening, no scroll-into-view). It owns the *interaction* — text, chips, `@`
 * mentions, `/` commands, the mode, the attach picker, the context inspector, drag-and-drop,
 * history — and hands a {@link ComposerSubmission} to its host. The host owns the draft's
 * storage (`useComposerDraft`), runs, and the queue; the Composer never runs an agent loop.
 *
 * Keyboard (§5.13): Enter and Shift+Enter insert newlines; Ctrl/Cmd+Enter sends (or queues while
 * a run is active); `@` opens file suggestions; `/` at the start opens commands; Escape dismisses
 * the open suggestion list; Arrow Up on an empty box (or while walking history) recalls earlier
 * prompts and Arrow Down walks forward again. While a suggestion list is open it owns the arrow
 * keys, Enter, Tab and Escape — nothing else intercepts them.
 *
 * Submission is cleared only after the host accepted it: `onSubmit` may return `false`, throw,
 * or reject, and the draft stays with a sentence saying why (§5.3 "never silently discard").
 */

import { CircleStop, Eraser, Globe, Info, Layers, ListPlus, Loader2, Paperclip, Plug, Send, X, Folder, File as FileIcon, Slash } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";

import { createCommandRegistry, isAvailable, parseCommand, commandQuery, waitsForArguments, type RegisteredCommand } from "@/composer/commands";
import { pushHistory, loadHistory, createHistoryCursor } from "@/composer/history";
import { canSaveUploads, saveUpload } from "@/composer/uploads";
import {
  createMentionSearch,
  insertMention,
  loadRecent,
  mentionAt,
  rankCandidates,
  rememberRecent,
  type MentionCandidate,
  type MentionSearch,
  type MentionSearchState,
} from "@/composer/mentions";
import { browserMentionSuggestion, isBrowserMention } from "@/composer/browser-context";
import {
  connectorMentionCatalog,
  connectorTokenAt,
  entryBadge,
  entrySecondary,
  entryStatus,
  insertConnectorMention,
  matchConnectorMentions,
  resolveConnectorMentions,
} from "@/composer/connector-mentions";
import {
  EMPTY_DRAFT,
  type ComposerAttachment,
  type ComposerCommand,
  type ComposerDraft,
  type ComposerHostCapabilities,
  type ComposerMentionRef,
  type ComposerSubmission,
  type LocalFileStore,
  type QueuedMessage,
} from "@/composer/types";
import { ComposerConnectors } from "@/connectors/ui/composer-connectors";
import { useConnectorUi, useOptionalConnectorsSnapshot } from "@/connectors/ui/context";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { useMediaQuery } from "@/ui/use-media-query";
import { TOUCH_TARGET_BLOCK, TOUCH_TARGET_ICON } from "@/ui/touch";
import { WORKSPACE_DRAG_MIME, useWorkspaceIntents } from "@/workspace/intents";
import type { WorkspaceService } from "@/workspace/types";
import { AttachPicker, type PickerEntry } from "@/ui/composer/attach-picker";
import {
  LOCAL_FILE_MAX_BYTES,
  acceptsDrag,
  addAttachments,
  contextCounts,
  describeCounts,
  localAttachment,
  parseWorkspaceDrag,
  readFileBytes,
  removeAttachment,
  removeMention,
  workspaceAttachment,
} from "@/ui/composer/attachments";
import { ContextInspector } from "@/ui/composer/context-inspector";
import { AttachmentChips, LoadingLine, ModeSelector, QueueList, SuggestionList, type SuggestionItem } from "@/ui/composer/parts";

export type ComposerSubmitResult = void | boolean | Promise<void | boolean>;

/** What the host provides: the draft, the run, the queue and the app's capabilities. */
export interface ComposerHostProps {
  draft: ComposerDraft;
  onDraftChange: (next: ComposerDraft) => void;
  /** Bytes of local-file attachments (memory only). Without these the Composer keeps its own. */
  localFiles?: LocalFileStore;
  onLocalFilesChange?: (next: LocalFileStore) => void;
  /** A sentence about the draft (e.g. local files dropped on restore), with a dismiss. */
  draftNotice?: string | null;
  onDismissDraftNotice?: () => void;
  /**
   * Run it now, or queue it when a run is active. Return `false`, throw or reject to refuse:
   * the draft is kept and the reason shown. Anything else clears the draft.
   */
  onSubmit: (submission: ComposerSubmission) => ComposerSubmitResult;
  running?: boolean;
  onStop?: () => void;
  queue?: readonly QueuedMessage[];
  onEditQueued?: (id: string, submission: ComposerSubmission) => void;
  onRemoveQueued?: (id: string) => void;
  onMoveQueued?: (id: string, delta: -1 | 1) => void;
  onClearQueue?: () => void;
  /** Why nothing can be sent (no machine, no provider). Non-null disables sending, never typing. */
  disabledReason?: string | null;
  /** Disable sending without a sentence (defaults to `disabledReason != null`). */
  disabled?: boolean;
  /** App actions for `/` commands; a missing capability hides its command. */
  host?: ComposerHostCapabilities;
  /** For `@` mentions, the attach picker and context checks; null shows "unavailable". */
  service?: WorkspaceService | null;
  /** Scope of history and recent files. */
  projectKey: string;
  /** Whether a submission during a run is accepted (the host queues it). Default true. */
  canQueue?: boolean;
}

export interface ComposerTestIds {
  root?: string;
  input?: string;
  /** The textarea's `id` (defaults to the input test id). */
  inputId?: string;
  send?: string;
  form?: string;
  stop?: string;
  /** The `/` menu. */
  commands?: string;
}

export interface ComposerProps extends ComposerHostProps {
  variant?: "hero" | "chat";
  placeholder?: string;
  /** The textarea's accessible name. */
  label?: string;
  /** Small print under the toolbar; none by default. */
  hint?: string | null;
  autoFocus?: boolean;
  focusRef?: (element: HTMLTextAreaElement | null) => void;
  /** The connectors control's conversation (defaults to the connector provider's session). */
  sessionId?: string | null;
  testIds?: ComposerTestIds;
  className?: string;
  /** Handle `attach` / `focusComposer` intents (default: the chat composer does). */
  listenToIntents?: boolean;
  /** Turn parts off for hosts that cannot carry them (e.g. a text-only legacy host). */
  features?: { attachments?: boolean; mentions?: boolean; commands?: boolean; modes?: boolean };
  /** Replaces the built-in command list. */
  commands?: readonly ComposerCommand[];
  /** The send icon button's accessible name and tooltip. */
  sendLabel?: string;
  /** Rendered inside the form after the box (e.g. the chat's configuration note). */
  children?: ReactNode;
}

const NO_FILES: LocalFileStore = new Map();
const NO_QUEUE: readonly QueuedMessage[] = [];
const NO_HOST: ComposerHostCapabilities = {};

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function shortcutLabel(): string {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘+Enter" : "Ctrl+Enter";
}

export function Composer({
  variant = "chat",
  draft,
  onDraftChange,
  localFiles: localFilesProp,
  onLocalFilesChange,
  draftNotice = null,
  onDismissDraftNotice,
  onSubmit,
  running = false,
  onStop,
  queue = NO_QUEUE,
  onEditQueued,
  onRemoveQueued,
  onMoveQueued,
  onClearQueue,
  disabledReason = null,
  disabled: disabledProp,
  host = NO_HOST,
  service = null,
  projectKey,
  canQueue = true,
  placeholder,
  label = "Describe what you want the agent to do",
  hint,
  autoFocus = false,
  focusRef,
  sessionId,
  testIds = {},
  className,
  listenToIntents,
  features = {},
  commands,
  sendLabel,
  children,
}: ComposerProps): ReactNode {
  const hero = variant === "hero";
  const ids = {
    root: testIds.root ?? "composer",
    input: testIds.input ?? `${testIds.root ?? "composer"}-input`,
    send: testIds.send ?? `${testIds.root ?? "composer"}-send`,
    form: testIds.form ?? `${testIds.root ?? "composer"}-form`,
    stop: testIds.stop ?? `${testIds.root ?? "composer"}-stop`,
    commands: testIds.commands ?? "composer-commands",
  };
  const inputId = testIds.inputId ?? ids.input;
  const withAttachments = features.attachments !== false;
  const withMentions = features.mentions !== false;
  const withCommands = features.commands !== false;
  const withModes = features.modes !== false;
  const disabled = disabledProp ?? (disabledReason !== null && disabledReason !== undefined);
  const shortcut = shortcutLabel();
  const listboxId = `composer-suggestions-${useId().replace(/:/g, "")}`;

  /* ------------------------------------------------------------ refs */
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const [ownLocalFiles, setOwnLocalFiles] = useState<LocalFileStore>(NO_FILES);
  const localFiles = localFilesProp ?? ownLocalFiles;
  const localFilesRef = useRef(localFiles);
  localFilesRef.current = localFiles;
  const setLocalFiles = (next: LocalFileStore): void => {
    localFilesRef.current = next;
    (onLocalFilesChange ?? setOwnLocalFiles)(next);
  };
  const pendingCaret = useRef<number | null>(null);

  /** Apply a change to the *latest* draft (several updates in one tick compose). */
  const updateDraft = (change: (current: ComposerDraft) => ComposerDraft): void => {
    const next = change(draftRef.current);
    if (next === draftRef.current) return;
    draftRef.current = next;
    onDraftChangeRef.current(next);
  };

  /* ------------------------------------------------------------ state */
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [dismissedMention, setDismissedMention] = useState<number | null>(null);
  const [dismissedCommand, setDismissedCommand] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Device files being saved into `uploads/`; sending waits so the message carries their paths. */
  const [uploading, setUploading] = useState(0);
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [recentVersion, setRecentVersion] = useState(0);
  const pickerAnchor = useRef<HTMLDivElement | null>(null);
  const inspectorAnchor = useRef<HTMLDivElement | null>(null);
  // The connectors the `@` menu offers (user request: Connectors and files share one menu).
  // Outside a provider these are empty and the menu is exactly the file menu it was.
  const connectorUi = useConnectorUi();
  const connectorSnapshot = useOptionalConnectorsSnapshot();
  const connectorSessionId = sessionId !== undefined && sessionId !== null ? sessionId : connectorUi.sessionId;
  const wide = useMediaQuery("(min-width: 1024px)");
  const intents = useWorkspaceIntents();
  const listen = listenToIntents ?? variant === "chat";

  const registry = useMemo(() => createCommandRegistry(commands), [commands]);
  const cursor = useMemo(() => createHistoryCursor(() => loadHistory(projectKey)), [projectKey]);
  const recent = useMemo(() => loadRecent(projectKey), [projectKey, recentVersion]);

  /* ------------------------------------------------------- auto-grow */
  const maxHeight = 160;
  useEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = `${String(Math.min(element.scrollHeight, maxHeight))}px`;
    element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [draft.text, maxHeight]);

  useEffect(() => {
    if (pendingCaret.current === null || textarea.current === null) return;
    const at = pendingCaret.current;
    pendingCaret.current = null;
    textarea.current.setSelectionRange(at, at);
    setCaret(at);
  }, [draft.text]);

  /* --------------------------------------------------------- mentions */
  /**
   * The connectors half of the `@` menu (user request: `@` offers Connectors and files).
   *
   * `fileToken` is a path, which never contains a space. `connectorToken` is the phrase still being
   * typed towards a connector, skill or MCP server *name*, which may. When the phrase could be a
   * name, `token` is the connector one — it extends further than the file token (`@Lauren Frame`
   * is one token, not the word `Lauren`), and both lists are shown together under it: `@` offers
   * connectors *and* files, with the connectors first. When the phrase is not a name prefix the
   * menu is exactly the file menu it was.
   */
  const connectorCatalog = useMemo(() => connectorMentionCatalog(connectorSnapshot), [connectorSnapshot]);
  const fileToken = withMentions && caret !== null ? mentionAt(draft.text, caret) : null;
  const connectorToken = withMentions && caret !== null ? connectorTokenAt(draft.text, caret, connectorCatalog) : null;
  const token = connectorToken ?? fileToken;
  const mentionOpen = token !== null && dismissedMention !== token.start;
  const [mentionState, setMentionState] = useState<MentionSearchState>({ status: "idle" });
  const search = useRef<MentionSearch | null>(null);
  useEffect(() => {
    const driver = createMentionSearch(service, setMentionState);
    search.current = driver;
    return () => driver.dispose();
  }, [service]);
  // The file search follows whatever is typed, so typing a connector name does not list the
  // workspace root underneath it.
  const mentionQuery = mentionOpen && token !== null ? token.query : null;
  useEffect(() => {
    if (mentionQuery !== null) search.current?.query(mentionQuery);
  }, [mentionQuery, service]);

  const connectorCandidates = useMemo(() => {
    if (!mentionOpen || connectorToken === null) return [];
    return matchConnectorMentions(connectorToken.query, connectorCatalog).map((entry) => ({
      entry,
      status: entryStatus(entry, connectorSnapshot, connectorSessionId),
    }));
  }, [mentionOpen, connectorToken, connectorCatalog, connectorSnapshot, connectorSessionId]);

  const mentionCandidates: (MentionCandidate & { recent?: boolean; self?: boolean; browser?: boolean })[] = useMemo(() => {
    if (mentionQuery === null || mentionState.status !== "ready" || mentionState.query !== mentionQuery) return [];

    /**
     * The preview is offered alongside files (PRD 07 §9.3).
     *
     * It is not a file, so the workspace search never returns it — but the user has no way to learn
     * a keyword exists unless the menu shows it. Offered only when the query could be that keyword
     * (`@b`, `@browser`, or nothing typed yet), so it does not crowd out a real file search.
     */
    const browserEntry = (): (MentionCandidate & { browser: true })[] => {
      const suggestion = browserMentionSuggestion();
      if (mentionQuery === "") return [{ ...suggestion, kind: "file" as const, browser: true }];
      return isBrowserMention(mentionQuery) || suggestion.path.startsWith(mentionQuery.toLowerCase())
        ? [{ ...suggestion, kind: "file" as const, browser: true }]
        : [];
    };
    if (mentionState.directory !== null) {
      const listing = mentionState.candidates;
      if (mentionQuery === "") {
        const recentItems = recent.map((path) => ({ path: path.replace(/\/+$/, ""), kind: path.endsWith("/") ? ("directory" as const) : ("file" as const), recent: true }));
        const seen = new Set(recentItems.map((item) => item.path));
        // Appended, not prepended: a real file the user can see is always the better first guess,
        // and the preview is a fixed entry they can find at the end.
        return [...recentItems, ...listing.filter((item) => !seen.has(item.path)), ...browserEntry()].slice(0, 30);
      }
      return [{ path: mentionState.directory, kind: "directory" as const, self: true }, ...listing];
    }
    const browser = browserEntry();
    if (browser.length > 0) return browser;
    return rankCandidates(
      mentionQuery,
      [...recent.map((path) => ({ path: path.replace(/\/+$/, ""), kind: path.endsWith("/") ? ("directory" as const) : ("file" as const) })), ...mentionState.candidates],
      recent.map((path) => path.replace(/\/+$/, "")),
      20,
    );
  }, [mentionQuery, mentionState, recent]);

  /* --------------------------------------------------------- commands */
  const typedCommand = withCommands ? commandQuery(draft.text) : null;
  const commandOpen = !mentionOpen && typedCommand !== null && dismissedCommand !== draft.text;
  const commandItems = commandOpen ? registry.filter(typedCommand, host) : [];

  const listOpen = mentionOpen || commandOpen;
  const listLength = mentionOpen ? connectorCandidates.length + mentionCandidates.length : commandItems.length;
  const activeIndex = listLength === 0 ? -1 : Math.min(active, listLength - 1);

  // A new query starts at the top of the list.
  useEffect(() => {
    setActive(0);
  }, [mentionQuery, typedCommand]);

  /* ------------------------------------------------------- submission */
  /** The connector/skill mentions in the draft, as they are now — what a send will carry. */
  const draftMentions = useMemo(
    () => resolveConnectorMentions(draft.text, connectorCatalog, connectorSnapshot, connectorSessionId),
    [draft.text, connectorCatalog, connectorSnapshot, connectorSessionId],
  );
  const handoff = (submission: ComposerSubmission, origin: ComposerDraft): void => {
    if (disabled || submitting.current) return;
    if (running && !canQueue) return;
    const text = submission.text.trim();
    if (text.length === 0) return;
    const files = new Map<string, Uint8Array>();
    for (const attachment of submission.attachments) {
      const bytes = attachment.kind === "local-file" ? localFilesRef.current.get(attachment.id) : undefined;
      if (bytes !== undefined) files.set(attachment.id, bytes);
    }
    const mentions: ComposerMentionRef[] = resolveConnectorMentions(text, connectorCatalog, connectorSnapshot, connectorSessionId).map(
      (mention) => ({ key: mention.entry.key, kind: mention.entry.kind, name: mention.name }),
    );
    const full: ComposerSubmission = {
      text,
      attachments: submission.attachments,
      mode: submission.mode,
      ...(files.size > 0 ? { localFiles: files } : {}),
      // Resolved from *the submitted text*, at send time, like the preview page: what the user
      // pointed at is what the message says, even if the turn starts (or is queued) much later.
      // From the text rather than from the draft, so a `/command` that submits its own prompt
      // cannot carry the mentions of whatever happened to be in the box.
      ...(mentions.length === 0 ? {} : { mentions }),
    };
    setError(null);
    const succeed = (): void => {
      pushHistory(projectKey, origin.text.trim().length > 0 ? origin.text : text);
      cursor.reset();
      // Only clear what was sent: if the user kept typing meanwhile, their new words stay.
      if (draftRef.current.text === origin.text) {
        updateDraft((current) => ({ ...EMPTY_DRAFT, mode: current.mode }));
        if (files.size > 0) setLocalFiles(new Map([...localFilesRef.current].filter(([id]) => !files.has(id))));
      }
    };
    const fail = (reason: string): void => setError(`${reason} Your draft is kept.`);
    let result: ComposerSubmitResult;
    try {
      result = onSubmit(full);
    } catch (caught) {
      fail(`Could not send: ${messageOf(caught)}.`);
      return;
    }
    if (isThenable(result)) {
      submitting.current = true;
      setBusy(true);
      Promise.resolve(result)
        .then(
          (value) => (value === false ? fail("Not sent.") : succeed()),
          (caught: unknown) => fail(`Could not send: ${messageOf(caught)}.`),
        )
        .finally(() => {
          submitting.current = false;
          setBusy(false);
        });
      return;
    }
    if (result === false) fail("Not sent.");
    else succeed();
  };

  const commandContext = (args: string) => ({
    host,
    args,
    draft: draftRef.current,
    setDraft: (next: ComposerDraft) => updateDraft(() => next),
    submit: (submission: ComposerSubmission) => handoff(submission, draftRef.current),
  });

  const runCommand = (command: ComposerCommand, args: string): void => {
    setError(null);
    try {
      const result = command.execute(commandContext(args));
      if (isThenable(result)) Promise.resolve(result).catch((caught: unknown) => setError(`/${command.name} failed: ${messageOf(caught)}`));
    } catch (caught) {
      setError(`/${command.name} failed: ${messageOf(caught)}`);
    }
  };

  const submitDraft = (): void => {
    const current = draftRef.current;
    if (withCommands) {
      const parsed = parseCommand(current.text);
      const command = parsed === null ? undefined : registry.get(parsed.name);
      if (parsed !== null && command !== undefined && isAvailable(command, host)) {
        runCommand(command, parsed.args);
        return;
      }
    }
    handoff({ text: current.text, attachments: current.attachments, mode: current.mode }, current);
  };

  const clearDraft = (): void => {
    updateDraft((current) => ({ ...EMPTY_DRAFT, mode: current.mode }));
    setLocalFiles(new Map());
    setError(null);
    setNote(null);
    cursor.reset();
    textarea.current?.focus();
  };

  /* ------------------------------------------------------ attachments */
  const addWorkspace = (items: readonly ComposerAttachment[]): void => {
    if (items.length === 0) return;
    updateDraft((current) => addAttachments(current, items));
    for (const item of items) if (item.path !== undefined) rememberRecent(projectKey, item.kind === "workspace-directory" ? `${item.path}/` : item.path);
    setRecentVersion((value) => value + 1);
  };
  const addWorkspaceRef = useRef(addWorkspace);
  addWorkspaceRef.current = addWorkspace;

  const addLocal = async (files: readonly File[]): Promise<void> => {
    const refused: string[] = [];
    const accepted: { attachment: ComposerAttachment; bytes: Uint8Array }[] = [];
    for (const file of files) {
      if (file.size > LOCAL_FILE_MAX_BYTES) {
        refused.push(file.name);
        continue;
      }
      try {
        const bytes = await readFileBytes(file);
        accepted.push({ attachment: localAttachment(file.name, bytes.byteLength, file.type), bytes });
      } catch (caught) {
        refused.push(`${file.name} (${messageOf(caught)})`);
      }
    }
    // With a machine, a device file is saved into the workspace's `uploads/` so the agent can
    // open it with its tools; the message then carries that path. Without one (or when the write
    // fails) it stays in memory as a local attachment, exactly as before.
    const saved: ComposerAttachment[] = [];
    const unsaved: string[] = [];
    let kept = accepted;
    if (accepted.length > 0 && canSaveUploads(service)) {
      kept = [];
      setUploading((count) => count + 1);
      const taken = new Set<string>();
      try {
        for (const item of accepted) {
          try {
            const path = await saveUpload(service, item.attachment.name, item.bytes, { taken });
            saved.push(workspaceAttachment(path, "file", "upload", item.bytes.byteLength));
          } catch (caught) {
            unsaved.push(`${item.attachment.name} (${messageOf(caught)})`);
            kept.push(item);
          }
        }
      } finally {
        setUploading((count) => count - 1);
      }
    }
    if (kept.length > 0) {
      const next = new Map(localFilesRef.current);
      for (const { attachment, bytes } of kept) next.set(attachment.id, bytes);
      setLocalFiles(next);
    }
    if (saved.length > 0) addWorkspace(saved);
    if (kept.length > 0) updateDraft((current) => addAttachments(current, kept.map((item) => item.attachment)));
    const notes = [
      ...(refused.length === 0
        ? []
        : [`Not attached: ${refused.join(", ")}. Local files must be under ${String(LOCAL_FILE_MAX_BYTES / (1024 * 1024))} MB and readable.`]),
      ...(unsaved.length === 0 ? [] : [`Not saved to uploads/: ${unsaved.join(", ")}. Attached from memory instead.`]),
    ];
    setNote(notes.length === 0 ? null : notes.join(" "));
  };

  const remove = (attachment: ComposerAttachment): void => {
    if (attachment.source === "mention" && attachment.path !== undefined) {
      const path = attachment.path;
      updateDraft((current) => ({ ...current, text: removeMention(current.text, path) }));
      return;
    }
    updateDraft((current) => removeAttachment(current, attachment.id));
    if (localFilesRef.current.has(attachment.id)) setLocalFiles(new Map([...localFilesRef.current].filter(([id]) => id !== attachment.id)));
  };

  const importLocal =
    service === null
      ? undefined
      : async (attachment: ComposerAttachment): Promise<void> => {
          const bytes = localFilesRef.current.get(attachment.id);
          if (bytes === undefined) throw new Error("The file is no longer in memory. Attach it again.");
          const path = await saveUpload(service, attachment.name, bytes);
          updateDraft((current) => ({
            ...current,
            attachments: current.attachments.map((item) => (item.id === attachment.id ? workspaceAttachment(path, "file", "upload", bytes.byteLength) : item)),
          }));
          setLocalFiles(new Map([...localFilesRef.current].filter(([id]) => id !== attachment.id)));
        };

  // Explorer → Composer (§7.1, §7.4): typed intents, not shared component state.
  useEffect(() => {
    if (intents === null || !listen) return;
    return intents.subscribe((intent) => {
      if (intent.type === "attach") {
        addWorkspaceRef.current(intent.items.map((item) => workspaceAttachment(item.path, item.kind, "explorer")));
      } else if (intent.type === "focusComposer") {
        textarea.current?.focus();
      }
    });
  }, [intents, listen]);

  const openInExplorer =
    intents === null
      ? null
      : (attachment: ComposerAttachment) => {
          if (attachment.path === undefined) return;
          intents.dispatch(attachment.kind === "workspace-directory" ? { type: "revealDirectory", path: attachment.path } : { type: "openFile", path: attachment.path });
        };

  /* ------------------------------------------------------ suggestions */
  const pickMention = (index: number, navigate = false): void => {
    if (token === null) return;
    const text = draftRef.current.text;
    if (index < connectorCandidates.length) {
      const candidate = connectorCandidates[index];
      if (candidate === undefined) return;
      // A name may contain spaces, so this uses its own insertion rule — and records nothing as a
      // "recent path": a connector is not a file, and a stale name in the recent list would rank
      // against real files for ever (the same reason `@browser` is not recorded).
      const inserted = insertConnectorMention(text, token, candidate.entry.name);
      pendingCaret.current = inserted.caret;
      updateDraft((current) => ({ ...current, text: inserted.text }));
      return;
    }
    const candidate = mentionCandidates[index - connectorCandidates.length];
    if (candidate === undefined) return;
    if (candidate.browser === true) {
      // Insert the keyword but do not record it as a recent *path*: it is not one, and a stale
      // "browser" in the recent-files list would rank against real files for ever.
      const inserted = insertMention(text, token, candidate.path);
      pendingCaret.current = inserted.caret;
      updateDraft((current) => ({ ...current, text: inserted.text }));
      return;
    }
    if (candidate.kind === "directory" && navigate && candidate.self !== true) {
      const inserted = `@${candidate.path}/`;
      const next = `${text.slice(0, token.start)}${inserted}${text.slice(token.end)}`;
      pendingCaret.current = token.start + inserted.length;
      updateDraft((current) => ({ ...current, text: next }));
      return;
    }
    const path = candidate.kind === "directory" ? `${candidate.path}/` : candidate.path;
    const inserted = insertMention(text, token, path);
    pendingCaret.current = inserted.caret;
    rememberRecent(projectKey, path);
    setRecentVersion((value) => value + 1);
    updateDraft((current) => ({ ...current, text: inserted.text }));
  };

  const pickCommand = (index: number): void => {
    const command = commandItems[index];
    if (command === undefined) return;
    if (command.kind === "prompt" && waitsForArguments(command)) {
      const text = `/${command.name} `;
      pendingCaret.current = text.length;
      updateDraft((current) => ({ ...current, text }));
      return;
    }
    runCommand(command, "");
  };

  const mentionItems: SuggestionItem[] = [
    ...connectorCandidates.map(({ entry, status }) => ({
      key: `mention:${entry.key}`,
      primary: entry.name,
      secondary: entrySecondary(entry),
      icon: <Plug aria-hidden="true" className={cn("size-3.5 shrink-0", status.usable ? "text-primary" : "text-muted-foreground")} />,
      badge: entryBadge(entry, status),
    })),
    ...mentionCandidates.map((candidate): SuggestionItem => ({
      key: `${candidate.browser === true ? "browser:" : candidate.self === true ? "self:" : ""}${candidate.path}`,
      primary: candidate.self === true ? `${candidate.path}/` : candidate.kind === "directory" ? `${candidate.path}/` : candidate.path,
      ...(candidate.self === true ? { secondary: "mention this folder" } : {}),
      icon:
        candidate.browser === true ? (
          <Globe aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
        ) : candidate.kind === "directory" ? (
          <Folder aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
        ) : (
          <FileIcon aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
        ),
      ...(candidate.browser === true
        ? { secondary: "the page open in the preview", badge: "Preview" }
        : candidate.self === true
          ? {}
          : candidate.kind === "directory"
            ? { badge: "Tab to open ›" }
            : candidate.recent === true
              ? { badge: "Recent" }
              : {}),
    })),
  ];

  const mentionStatus: ReactNode =
    mentionState.status === "unavailable" && connectorCandidates.length === 0 ? (
      <span data-testid="composer-mentions-unavailable">{mentionState.message}</span>
    ) : connectorToken !== null ? (
      // The connector half needs no file search: its names are already in memory, so the list is
      // complete the moment it is shown and there is nothing to wait for.
      connectorCandidates.length === 0 ? "No matching connectors, skills or MCP servers." : null
    ) : mentionState.status === "loading" || (mentionState.status === "ready" && mentionState.query !== mentionQuery) || mentionState.status === "idle" ? (
      <LoadingLine>Searching files…</LoadingLine>
    ) : mentionState.status === "error" ? (
      <span role="alert">Could not search files: {mentionState.message}</span>
    ) : mentionItems.length === 0 ? (
      "No matching files or folders."
    ) : mentionState.status === "ready" && !mentionState.complete ? (
      "More matches exist — keep typing to narrow them."
    ) : null;

  const commandSuggestionItems: SuggestionItem[] = commandItems.map((command) => {
    const registered = command as RegisteredCommand;
    return {
      key: command.name,
      primary: `/${command.name}${registered.argsHint !== undefined ? ` ${registered.argsHint}` : ""}`,
      secondary: command.description,
      icon: <Slash aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />,
      badge: command.kind === "action" ? "Action" : registered.mode !== undefined ? registered.mode[0]!.toUpperCase() + registered.mode.slice(1) : "Prompt",
    };
  });

  /* --------------------------------------------------------- keyboard */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (listOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (listLength > 0) setActive((activeIndex + (event.key === "ArrowDown" ? 1 : listLength - 1)) % listLength);
        return;
      }
      if (event.key === "Escape" || event.key === "Esc") {
        event.preventDefault();
        event.stopPropagation();
        if (mentionOpen && token !== null) setDismissedMention(token.start);
        else setDismissedCommand(draftRef.current.text);
        return;
      }
      if (!modifier && (event.key === "Enter" || event.key === "Tab") && activeIndex >= 0) {
        event.preventDefault();
        if (mentionOpen) pickMention(activeIndex, event.key === "Tab");
        else pickCommand(activeIndex);
        return;
      }
      if (event.key === "ArrowRight" && mentionOpen && activeIndex >= 0 && mentionCandidates[activeIndex]?.kind === "directory") {
        event.preventDefault();
        pickMention(activeIndex, true);
        return;
      }
    }
    if (event.key === "Enter" && modifier) {
      event.preventDefault();
      submitDraft();
      return;
    }
    if (event.key === "Escape" && error !== null) {
      setError(null);
      return;
    }
    const element = event.currentTarget;
    const atStart = element.selectionStart === 0 && element.selectionEnd === 0;
    const atEnd = element.selectionStart === element.value.length && element.selectionEnd === element.value.length;
    if (event.key === "ArrowUp" && !modifier && !event.shiftKey && !event.altKey && atStart && (draftRef.current.text.length === 0 || cursor.navigating)) {
      const previous = cursor.older(draftRef.current.text);
      if (previous !== null) {
        event.preventDefault();
        updateDraft((current) => ({ ...current, text: previous }));
      }
      return;
    }
    if (event.key === "ArrowDown" && !modifier && !event.shiftKey && !event.altKey && atEnd && cursor.navigating) {
      const next = cursor.newer();
      if (next !== null) {
        event.preventDefault();
        pendingCaret.current = next.length;
        updateDraft((current) => ({ ...current, text: next }));
      }
    }
  };

  /* ------------------------------------------------------ drag & drop */
  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!withAttachments || !acceptsDrag(event.dataTransfer.types)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragActive) setDragActive(true);
  };
  const onDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) return;
    setDragActive(false);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!withAttachments) return;
    const payload = event.dataTransfer.getData(WORKSPACE_DRAG_MIME);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (payload.length === 0 && files.length === 0) {
      setDragActive(false);
      return;
    }
    event.preventDefault();
    setDragActive(false);
    if (payload.length > 0) {
      addWorkspace(parseWorkspaceDrag(payload).map((item) => workspaceAttachment(item.path, item.kind, "drop")));
      return;
    }
    void addLocal(files);
  };

  /** Files pasted into the box (a screenshot, a copied file) attach like a drop. */
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!withAttachments) return;
    const data = event.clipboardData;
    const files = Array.from(data?.files ?? []);
    // Rich text copied from an editor can carry an image rendition too: text wins.
    if (files.length === 0 || (data?.getData("text/plain") ?? "").length > 0) return;
    event.preventDefault();
    void addLocal(files);
  };

  /*
   * Send / Queue on a phone: a tap used to move focus to the button first, so the textarea
   * blurred, the soft keyboard closed, the layout jumped, and the button slid out from under the
   * finger before `click` fired: the first tap only closed the keyboard. Now the press never
   * takes focus (pointer/mouse down is prevented while the box has focus), and a touch submits on
   * `touchend` itself (cancelled, so no emulated mouse events or click follow) before any
   * viewport resize can move the target. Focus stays in the field, so the keyboard stays up for
   * the next message, as in chat apps.
   */
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const keepFocus = (event: ReactPointerEvent<HTMLButtonElement> | ReactMouseEvent<HTMLButtonElement>): void => {
    if (textarea.current !== null && document.activeElement === textarea.current) event.preventDefault();
  };
  const sendPress = {
    onPointerDown: keepFocus,
    onMouseDown: keepFocus,
    onTouchStart: (event: ReactTouchEvent<HTMLButtonElement>): void => {
      const touch = event.touches[0];
      touchStart.current = event.touches.length === 1 && touch !== undefined ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchCancel: (): void => {
      touchStart.current = null;
    },
    onTouchEnd: (event: ReactTouchEvent<HTMLButtonElement>): void => {
      const start = touchStart.current;
      touchStart.current = null;
      const touch = event.changedTouches[0];
      if (start === null || touch === undefined || event.currentTarget.disabled) return;
      // A drag that started on the button (a scroll) is not a tap.
      if (Math.abs(touch.clientX - start.x) > 12 || Math.abs(touch.clientY - start.y) > 12) return;
      event.preventDefault();
      submitDraft();
    },
  };

  /* ----------------------------------------------------------- render */
  const counts = contextCounts(
    draft,
    draftMentions.map((mention) => mention.name),
  );
  const summary = describeCounts(counts);
  const hasDraft = draft.text.length > 0 || draft.attachments.length > 0;
  // A named connector/skill is context too, so it is reachable from the inspector even though it
  // adds no file (a dash of its own, since `describeCounts` counts files and folders only).
  const mentionSummary =
    draftMentions.length === 0 ? "" : `${String(draftMentions.length)} ${draftMentions.length === 1 ? "connector or skill" : "connectors or skills"}`;
  const summaryWithMentions = [summary, mentionSummary].filter((part) => part.length > 0).join(" · ");
  const queueing = running && canQueue;
  const canSend = !disabled && !busy && uploading === 0 && draft.text.trim().length > 0 && (!running || canQueue);
  const label_ = sendLabel ?? (hero ? "Create the website" : "Send the prompt");
  const sendName = queueing ? "Queue follow-up" : running || busy ? (hero || sendLabel !== undefined ? "Working…" : "Sending…") : label_;
  const sendTitle = disabled && disabledReason !== null ? disabledReason : queueing ? `Queue this to send after the current run (${shortcut})` : `${label_} (${shortcut})`;
  const attachedPaths = new Set(draft.attachments.map((item) => item.path).filter((path): path is string => path !== undefined));
  // No small print by default: the landing composer matches the workspace one (user request).
  const shownHint = hint ?? null;

  return (
    <div data-testid={ids.root} data-variant={variant} className={cn("w-full", className)}>
      <form
        data-testid={ids.form}
        onSubmit={(event) => {
          event.preventDefault();
          submitDraft();
        }}
      >
        {queue.length > 0 ? (
          <QueueList
            queue={queue}
            {...(onEditQueued === undefined
              ? {}
              : {
                  onEdit: (id: string, text: string) => {
                    const item = queue.find((entry) => entry.id === id);
                    if (item !== undefined) onEditQueued(id, { ...item.submission, text });
                  },
                })}
            {...(onRemoveQueued === undefined ? {} : { onRemove: onRemoveQueued })}
            {...(onMoveQueued === undefined ? {} : { onMove: onMoveQueued })}
            {...(onClearQueue === undefined ? {} : { onClear: onClearQueue })}
          />
        ) : null}
        {draftNotice !== null ? (
          <p data-testid="composer-draft-notice" role="status" className="bg-warning/10 border-warning/30 mb-1 flex items-start gap-1.5 rounded-md border px-1.5 py-1 text-[12px]">
            <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{draftNotice}</span>
            {onDismissDraftNotice !== undefined ? (
              <button
                type="button"
                data-testid="composer-draft-notice-dismiss"
                onClick={onDismissDraftNotice}
                className={cn(TOUCH_TARGET_BLOCK, "text-muted-foreground hover:text-foreground shrink-0 rounded px-1 text-[11.5px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-lg:px-2 max-lg:text-xs")}
              >
                Dismiss
              </button>
            ) : null}
          </p>
        ) : null}
        <div
          data-testid="composer-dropzone"
          data-drag-active={dragActive ? "true" : "false"}
          onDragEnter={onDragOver}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          // One rounded input area for the workspace chat and the landing page alike (user
          // request): the field and its toolbar sit in a subtle bordered box that rings on focus.
          className={cn(
            "bg-card/60 focus-within:border-primary/60 focus-within:ring-ring/30 relative rounded-xl border px-1.5 pt-1 pb-1.5 shadow-xs transition-colors focus-within:ring-[3px]",
            dragActive && "border-primary ring-primary/40 border-dashed ring-[3px]",
          )}
        >
          {listOpen ? (
            mentionOpen ? (
              <SuggestionList
                id={listboxId}
                testId="composer-mentions"
                label={
                  connectorToken !== null
                    ? "Connectors, skills and files"
                    : token?.query.endsWith("/") === true
                      ? `Files in ${token.query}`
                      : "Files and folders"
                }
                items={mentionItems}
                active={activeIndex}
                onPick={(index) => {
                  const file = mentionCandidates[index - connectorCandidates.length];
                  pickMention(index, file?.kind === "directory" && file?.self !== true);
                }}
                onHover={setActive}
                status={mentionStatus}
              />
            ) : (
              <SuggestionList
                id={listboxId}
                testId={ids.commands}
                label="Commands"
                items={commandSuggestionItems}
                active={activeIndex}
                onPick={pickCommand}
                onHover={setActive}
                status={commandSuggestionItems.length === 0 ? "No matching commands" : null}
              />
            )
          ) : null}
          {dragActive ? (
            <div aria-hidden="true" className="bg-primary/5 text-primary pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl text-[13px] font-medium">
              Drop to attach
            </div>
          ) : null}
          {withAttachments ? (
            <AttachmentChips attachments={draft.attachments} onRemove={(id) => {
              const attachment = draft.attachments.find((item) => item.id === id);
              if (attachment !== undefined) remove(attachment);
            }} onOpen={openInExplorer} />
          ) : null}
          <label htmlFor={inputId} className="sr-only">
            {label}
          </label>
          <textarea
            id={inputId}
            data-testid={ids.input}
            ref={(element) => {
              textarea.current = element;
              focusRef?.(element);
            }}
            value={draft.text}
            onChange={(event) => {
              cursor.reset();
              setCaret(event.target.selectionStart);
              // A dismissal lasts while that mention is being typed; once it is gone, `@` works again.
              const nextToken = mentionAt(event.target.value, event.target.selectionStart);
              if (dismissedMention !== null && nextToken?.start !== dismissedMention) setDismissedMention(null);
              updateDraft((current) => ({ ...current, text: event.target.value }));
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onFocus={(event) => {
              setCaret(event.currentTarget.selectionStart);
              // On a phone the keyboard rises over the box unless the browser keeps it in view.
              if (!hero) event.currentTarget.scrollIntoView?.({ block: "nearest" });
            }}
            onBlur={() => setCaret(null)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            autoFocus={autoFocus}
            rows={1}
            aria-autocomplete={withMentions || withCommands ? "list" : undefined}
            aria-controls={listOpen ? listboxId : undefined}
            aria-activedescendant={listOpen && activeIndex >= 0 ? `${listboxId}-option-${String(activeIndex)}` : undefined}
            // Writable even while sending is gated (the prompt survives setup): the send
            // control and `submitDraft` enforce availability, never the box.
            enterKeyHint="enter"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={placeholder ?? (hero ? "Describe the website you want to create…" : "Ask for a change — @ to mention a file, / for commands")}
            className={cn(
              "placeholder:text-muted-foreground block w-full resize-none overflow-y-hidden bg-transparent outline-none disabled:opacity-60",
              // 16 px wherever iOS would zoom into a smaller field: every width below `lg`
              // (a landscape phone is wider than `sm`) and any coarse pointer above it.
              // The placeholder is deliberately smaller than typed text (user request): iOS
              // zooms on the field's own font-size, never the `::placeholder` pseudo-element's,
              // so the hint can drop to 13 px (11.5 px for the desktop mono chat box) while the
              // field stays at 16 px. A snug line height keeps a wrapped hint compact at 390 px.
              "placeholder:leading-snug",
              "min-h-[38px] px-1.5 py-1 font-mono text-[12.5px] max-lg:min-h-11 max-lg:py-2 max-lg:text-base pointer-coarse:text-base placeholder:text-[11.5px] max-lg:placeholder:text-[13px] pointer-coarse:placeholder:text-[13px]",
            )}
          />
          <div className="flex items-center justify-between gap-1.5 px-0.5 pt-1">
            {/* Wraps instead of scrolling: an `overflow-x` container also clips vertically, which hid
                the Mode menu and Attach picker that open above this row. */}
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              {withAttachments ? (
                <div ref={pickerAnchor} className="relative shrink-0">
                  <IconButton
                    testId="composer-attach"
                    label="Attach files or folders"
                    hint="Attach files or folders (or drop them here)"
                    aria-haspopup="dialog"
                    aria-expanded={pickerOpen}
                    onClick={() => setPickerOpen((open) => !open)}
                  >
                    <Paperclip aria-hidden="true" />
                  </IconButton>
                  <AttachPicker
                    open={pickerOpen}
                    onClose={() => setPickerOpen(false)}
                    anchorRef={pickerAnchor}
                    wide={wide}
                    service={service}
                    attachedPaths={attachedPaths}
                    onAddWorkspace={(entries: PickerEntry[]) =>
                      addWorkspace(entries.map((entry) => workspaceAttachment(entry.path, entry.kind === "directory" ? "directory" : "file", "picker", entry.kind === "directory" ? undefined : entry.size)))
                    }
                    onAddLocal={(files) => {
                      setPickerOpen(false);
                      void addLocal(files);
                    }}
                  />
                </div>
              ) : null}
              {/* Renders nothing without a connector service. */}
              <ComposerConnectors {...(sessionId === undefined ? {} : { sessionId })} />
              {withModes ? <ModeSelector mode={draft.mode} onChange={(mode) => updateDraft((current) => ({ ...current, mode }))} /> : null}
              {summaryWithMentions.length > 0 ? (
                <div ref={inspectorAnchor} className="relative shrink-0">
                  {/* The chips already show what is attached (user request: no "Context · 1 file"
                      text). This icon keeps the inspector (per-item status, limits, import)
                      reachable, with the counts in its accessible name and tooltip. */}
                  <IconButton
                    testId="composer-context-summary"
                    label={`Inspect the attached context (${summaryWithMentions})`}
                    aria-haspopup="dialog"
                    aria-expanded={inspectorOpen}
                    onClick={() => setInspectorOpen((open) => !open)}
                  >
                    <Layers aria-hidden="true" />
                  </IconButton>
                  <ContextInspector
                    open={inspectorOpen}
                    onClose={() => setInspectorOpen(false)}
                    anchorRef={inspectorAnchor}
                    wide={wide}
                    draft={draft}
                    localFiles={localFiles}
                    service={service}
                    mentionContext={{ catalog: connectorCatalog, snapshot: connectorSnapshot, sessionId: connectorSessionId }}
                    onRemove={remove}
                    onRemoveMention={(name) => updateDraft((current) => ({ ...current, text: removeMention(current.text, name) }))}
                    {...(importLocal === undefined ? {} : { onImport: importLocal })}
                  />
                </div>
              ) : null}
              {uploading > 0 ? (
                <span data-testid="composer-uploading" role="status" className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-[11.5px]">
                  <LoadingLine>Saving to uploads/…</LoadingLine>
                </span>
              ) : null}
              {shownHint !== null ? <span className="text-muted-foreground hidden truncate text-[11px] sm:block">{shownHint}</span> : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {hasDraft ? (
                <IconButton testId="composer-clear-draft" label="Clear the draft" hint="Clear the draft (text and attachments)" onClick={clearDraft}>
                  <Eraser aria-hidden="true" />
                </IconButton>
              ) : null}
              {running && onStop !== undefined ? (
                <IconButton testId={ids.stop} label="Stop the run" hint="Stop the agent after the current tool call" tone="stop" onClick={onStop}>
                  <CircleStop aria-hidden="true" />
                </IconButton>
              ) : null}
              <Button type="submit" size="icon" data-testid={ids.send} {...sendPress} aria-label={sendName} title={sendTitle} disabled={!canSend} className="size-9 lg:size-8">
                {queueing ? (
                  <ListPlus aria-hidden="true" className="size-4" />
                ) : running || busy ? (
                  <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
                ) : (
                  <Send aria-hidden="true" className="size-4" />
                )}
              </Button>
            </div>
          </div>
        </div>
        {error !== null || note !== null ? (
          <p data-testid="composer-error" role="alert" className="text-destructive-text mt-1 flex items-start gap-1 text-[12px]">
            <span className="min-w-0 flex-1">{error ?? note}</span>
            <button
              type="button"
              data-inline="true"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={() => {
                setError(null);
                setNote(null);
              }}
              className={cn(TOUCH_TARGET_ICON, "hover:bg-muted inline-flex size-6 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </p>
        ) : null}
        {children}
      </form>
    </div>
  );
}
