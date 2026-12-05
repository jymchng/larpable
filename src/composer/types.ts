/**
 * The Composer contract (PRD 06 §5). The Composer is one component used on the landing page and
 * in the workspace; it owns the *draft* (text, attachments, mode) and hands a
 * {@link ComposerSubmission} to its host. The host (App → `useAgentChat`) owns runs and the
 * queue: the Composer never runs an agent loop itself.
 *
 * Context is **resolved when the turn starts**, not when it is typed or queued
 * (`resolveSubmission` in `src/composer/context.ts`), so a queued message still sends the
 * latest version of an attached file.
 */

export type ComposerMode = "agent" | "plan" | "ask";

export const COMPOSER_MODES: readonly { mode: ComposerMode; label: string; description: string }[] = [
  { mode: "agent", label: "Agent", description: "Plans, edits files, runs commands and builds." },
  { mode: "plan", label: "Plan", description: "Reads the project and proposes a plan. Cannot change files or run commands." },
  { mode: "ask", label: "Ask", description: "Answers questions about the project. Cannot change files or run commands." },
];

/**
 * `browser-page` is the preview the user is looking at (PRD 07 §9.3). It is an *attachment* rather
 * than a special case in the envelope so it travels the same path as everything else: it appears in
 * the context inspector, it counts against the same budgets, and it is reported when it is limited.
 */
export type ComposerAttachmentKind =
  | "workspace-file"
  | "workspace-directory"
  | "local-file"
  | "browser-page";

/** §5.4. Workspace attachments are references (a path), never a copy of the content. */
export interface ComposerAttachment {
  id: string;
  kind: ComposerAttachmentKind;
  name: string;
  /** Workspace-relative, for workspace attachments. */
  path?: string;
  mimeType?: string;
  size?: number;
  /**
   * How it got here, for the context inspector. `upload` is a device file the Composer saved
   * into the workspace's `uploads/` directory (`src/composer/uploads.ts`).
   */
  source?: "explorer" | "picker" | "drop" | "mention" | "local" | "upload" | "browser";
  /**
   * The text a `browser-page` attachment contributes, produced when the message is sent.
   *
   * It lives on the attachment rather than being looked up during resolution because the page can
   * change (or close) between pressing send and the turn starting; the user attached *that* page, so
   * that is what the agent is told about. `describePageContext` is what fills it.
   */
  pageContext?: string;
}

/**
 * Bytes of local (OS) files live in memory only, keyed by attachment id. They are the fallback
 * for when a device file could not be saved into the workspace's `uploads/` directory (no
 * machine, or the write failed); the user can still import them later.
 */
export type LocalFileStore = ReadonlyMap<string, Uint8Array>;

export interface ComposerDraft {
  text: string;
  attachments: readonly ComposerAttachment[];
  mode: ComposerMode;
}

export const EMPTY_DRAFT: ComposerDraft = { text: "", attachments: [], mode: "agent" };

/**
 * A connector (MCP server / plugin) or skill the user named with `@` (PRD 06 §5.6).
 *
 * It travels on the submission rather than being looked up when the turn starts for the same
 * reason the preview page does: the user pointed at *that* app, and by the time a queued message
 * runs it may have been renamed, disabled or removed. What the name meant when they pressed send
 * is the honest answer — and `src/composer/context.ts` still re-checks the availability, so the
 * prompt never claims a switched-off connector is usable.
 */
export interface ComposerMentionRef {
  /** Stable identity: `connector:<id>`, `server:<id>` or `skill:<id>`. */
  key: string;
  kind: "connector" | "server" | "skill";
  /** The name as it was typed, for the inspector and for keeping it out of the file mentions. */
  name: string;
}

/** What the Composer hands its host on submit. */
export interface ComposerSubmission {
  /** The user's text, exactly as typed (mentions included as `@path`). */
  text: string;
  attachments: readonly ComposerAttachment[];
  mode: ComposerMode;
  /** Local file bytes for `local-file` attachments. */
  localFiles?: LocalFileStore;
  /**
   * The connectors and skills the user named with `@`, when the Composer could resolve them.
   * Their prompt block is built by `buildMentionContext` at send time.
   */
  mentions?: readonly ComposerMentionRef[];
  /**
   * What the preview showed when this submission was made (PRD 07 §9.3).
   *
   * Carried on the submission rather than looked up during resolution: the user attached *that*
   * page, so a navigation or a closed pane before the turn starts must not change the answer.
   * `describePageContext` produces it.
   */
  pageContext?: string;
}

export type QueuedStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/** §5.10. A follow-up typed while a run is active. */
export interface QueuedMessage {
  id: string;
  submission: ComposerSubmission;
  status: QueuedStatus;
  createdAt: number;
}

/** What one attachment became when the turn started (shown in the context inspector). */
export type ContextItemStatus =
  | "included" // content sent to the model
  | "reference" // path and metadata sent; the agent reads it with its tools
  | "manifest" // directory: a bounded listing sent
  | "too-large" // over budget: reference only, and the user is told
  | "binary" // not text: reference only
  | "missing" // the path no longer exists
  | "unavailable"; // no machine to read it from

export interface ResolvedContextItem {
  attachment: ComposerAttachment;
  status: ContextItemStatus;
  /** Human sentence for the inspector and the warning line. */
  detail: string;
  /** Characters of content included. */
  includedChars?: number;
}

export interface ResolvedSubmission {
  /** What the agent receives: the user's text plus a structured `<attached_context>` block. */
  prompt: string;
  items: ResolvedContextItem[];
  /** True when anything could not be included in full. Never silent (§5.5). */
  limited: boolean;
  /**
   * The connectors/skills the user named with `@`, as they were when the turn started.
   * Empty (or absent) when the submission carried none; see `ComposerMentionRef`.
   * Structurally `MentionedConnector` from `src/composer/connector-mentions.ts` — declared here
   * to keep this module free of a cycle (that module reads `ComposerMentionRef` from this one).
   */
  mentions?: readonly {
    name: string;
    entry: { key: string; kind: "connector" | "server" | "skill"; name: string; description: string };
    status: { usable: boolean; reason: string | null; tools?: number };
  }[];
}

/** Budgets for context resolution (characters). */
export const CONTEXT_LIMITS = {
  /** Whole attached-context block. */
  totalChars: 60_000,
  /** One file's content. */
  fileChars: 20_000,
  /** One directory manifest (entries). */
  manifestEntries: 200,
  /** Files read for size/kind checks at most. */
  maxAttachments: 50,
} as const;

/**
 * §5.7. Commands are registered capabilities. `prompt` commands change what is submitted
 * (e.g. `/plan` sets the mode); `action` commands do something in the app and submit nothing.
 * A command whose capability is missing in this host is not listed at all.
 */
export interface ComposerCommand {
  name: string;
  description: string;
  aliases?: readonly string[];
  kind: "prompt" | "action";
  /** Shown only when this returns true for the host (e.g. `/build` needs a build port). */
  available?(host: ComposerHostCapabilities): boolean;
  execute(context: ComposerCommandContext): Promise<void> | void;
}

/** The host actions commands may call. Every one is optional: absent means "not offered". */
export interface ComposerHostCapabilities {
  openFiles?(): void;
  openTerminal?(): void;
  openPreview?(): void;
  build?(): void;
  /** Confirmation is the host's job. */
  clearConversation?(): void;
  openSettings?(): void;
  openConnectors?(): void;
  stop?(): void;
}

export interface ComposerCommandContext {
  host: ComposerHostCapabilities;
  /** The text after the command name. */
  args: string;
  draft: ComposerDraft;
  setDraft(next: ComposerDraft): void;
  /** Submit through the host (queues when a run is active). */
  submit(submission: ComposerSubmission): void;
}
