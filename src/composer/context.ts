/**
 * Context resolution (PRD 06 §5.5, §8.2): what one submission becomes when its turn starts.
 *
 * - The user's text is kept verbatim and comes first.
 * - Workspace attachments and `@path` mentions are checked against the workspace *now*
 *   (`stat`), so a queued message sends the latest version and a deleted file is reported.
 * - Small UTF-8 text files are included up to the per-file and total budgets. Anything else is
 *   sent as a reference the agent can open with its own filesystem tools — and the reason is
 *   stated, both in the envelope and in `items[].detail`. Nothing is truncated silently.
 * - Directories become a bounded manifest that skips ignored and generated directories.
 * - Device uploads are normally saved into `uploads/` first (`src/composer/uploads.ts`) and are
 *   then ordinary workspace files (`source="upload"`): the agent gets their path either way.
 * - Local (OS) files that could not be saved exist only in memory: text is included (bounded);
 *   binary files are not sent, and the user is told to import them into the workspace.
 */

import {
  CONTEXT_LIMITS,
  type ComposerAttachment,
  type ComposerSubmission,
  type ResolvedContextItem,
  type ResolvedSubmission,
} from "@/composer/types";
import type { ConnectorsSnapshot } from "@/connectors/core/service";
import { isBrowserMention } from "@/composer/browser-context";
import {
  buildMentionBlock,
  mentionNames,
  resolveMentionRefs,
  type ConnectorMentionEntry,
  type MentionedConnector,
} from "@/composer/connector-mentions";
import { extractMentions } from "@/composer/mentions";
import { DEFAULT_IGNORED, type WorkspaceEntry, type WorkspaceService } from "@/workspace/types";

export type ContextLimits = { [K in keyof typeof CONTEXT_LIMITS]: number };

/** The connectors platform as resolution needs it: what `@` can name, and the state behind it. */
export interface MentionResolutionContext {
  catalog: readonly ConnectorMentionEntry[];
  snapshot: ConnectorsSnapshot | null;
  sessionId: string | null;
}

/** Directory recursion depth for manifests. */
const MANIFEST_DEPTH = 4;

/* --------------------------------------------------------------- helpers */

export function formatBytes(size: number): string {
  if (size < 1024) return `${String(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const formatCount = (value: number): string => value.toLocaleString("en-US");

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new DOMException("Context resolution was cancelled.", "AbortError");
}

/** Escape a value for a double-quoted attribute. */
function attribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Neutralise anything in file content that could close (or open) the envelope's own tags, so a
 * file containing `</attached_context>` cannot end the block early and smuggle text out of it.
 */
export function escapeEnvelope(content: string): string {
  return content.replace(/<(\/?)(attached_context|file|directory|local_file)\b/gi, (_match, slash: string, tag: string) => `<\\${slash}${tag}`);
}

function looksBinary(text: string): boolean {
  return text.includes("\u0000");
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return looksBinary(text) ? null : text;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ the items */

/** The attachments plus the mentions not already attached, deduplicated by path. */
export function collectContextItems(submission: ComposerSubmission): ComposerAttachment[] {
  const out: ComposerAttachment[] = [];
  const paths = new Set<string>();
  // A connector name can contain words ("Lauren Framework") and a skill's name is a phrase too, so
  // `@Lauren Framework` would otherwise arrive here as a file mention of "Lauren" and the turn
  // would report that "Lauren" does not exist in the workspace — under a request whose real
  // subject is the app. `mentions` is what the Composer resolved at send time.
  const connectorNames = mentionNames(submission.mentions);
  for (const attachment of submission.attachments) {
    // A browser page has no path to de-duplicate on, and there can only be one preview: it is
    // either attached or it is not.
    if (attachment.kind === "browser-page") {
      out.push(attachment);
      continue;
    }
    if (attachment.kind !== "local-file") {
      const path = (attachment.path ?? "").replace(/\/+$/, "");
      if (paths.has(path)) continue;
      paths.add(path);
    }
    out.push(attachment);
  }
  for (const mention of extractMentions(submission.text)) {
    // The first word of a connector/skill name, not a path: `@Lauren Framework` names the app, and
    // reporting "Lauren does not exist in the workspace" would be a false statement about a
    // request that is really about the app.
    const lower = mention.toLowerCase();
    if (connectorNames.some((name) => name === lower || name.startsWith(`${lower} `))) continue;
    // `@browser` is the preview, not a file called "browser". Handled before the path logic, which
    // would otherwise stat() that name and report "does not exist in the workspace any more".
    if (isBrowserMention(mention) && !mention.includes("/")) {
      out.push({
        id: "browser:page",
        kind: "browser-page",
        name: "the preview",
        source: "browser",
        pageContext: submission.pageContext ?? "",
      });
      continue;
    }
    const directory = mention.endsWith("/");
    const path = mention.replace(/\/+$/, "");
    if (path.length === 0 || paths.has(path)) continue;
    paths.add(path);
    out.push({
      id: `mention:${path}`,
      kind: directory ? "workspace-directory" : "workspace-file",
      name: path.slice(path.lastIndexOf("/") + 1),
      path,
      source: "mention",
    });
  }
  return out;
}

interface Section {
  item: ResolvedContextItem;
  /** The envelope element for this item. */
  block: string;
}

function tagFor(item: ResolvedContextItem, body: string, extra: Record<string, string> = {}): string {
  const { attachment } = item;
  const local = attachment.kind === "local-file";
  const directory = attachment.kind === "workspace-directory";
  const tag = local ? "local_file" : directory ? "directory" : "file";
  const attrs: Record<string, string> = {
    ...(local ? { name: attachment.name } : { path: attachment.path ?? attachment.name }),
    status: item.status,
    ...(attachment.source === "mention" || attachment.source === "upload" ? { source: attachment.source } : {}),
    ...extra,
  };
  const rendered = Object.entries(attrs)
    .map(([key, value]) => `${key}="${attribute(value)}"`)
    .join(" ");
  return `<${tag} ${rendered}>\n${body}\n</${tag}>`;
}

async function manifest(
  service: WorkspaceService,
  root: string,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<{ lines: string[]; complete: boolean; skipped: string[] }> {
  const lines: string[] = [];
  const skipped = new Set<string>();
  let complete = true;
  const queue: { path: string; depth: number }[] = [{ path: root, depth: 0 }];
  while (queue.length > 0) {
    throwIfAborted(signal);
    const next = queue.shift()!;
    let entries: WorkspaceEntry[];
    try {
      entries = await service.list(next.path, { signal });
    } catch (error) {
      if (next.path === root) throw error;
      complete = false;
      continue;
    }
    for (const entry of entries) {
      if (entry.kind === "directory" && DEFAULT_IGNORED.includes(entry.name)) {
        skipped.add(entry.name);
        continue;
      }
      if (lines.length >= limit) {
        complete = false;
        break;
      }
      const relative = root === "" ? entry.path : entry.path.slice(root.length + 1);
      lines.push(entry.kind === "directory" ? `${relative}/` : `${relative} (${formatBytes(entry.size)})`);
      if (entry.kind === "directory") {
        if (next.depth + 1 < MANIFEST_DEPTH) queue.push({ path: entry.path, depth: next.depth + 1 });
        else complete = false;
      }
    }
    if (lines.length >= limit && queue.length > 0) complete = false;
    if (lines.length >= limit) break;
  }
  return { lines, complete, skipped: [...skipped].sort() };
}

/* ------------------------------------------------------------- resolve */

/**
 * Resolve one submission into the prompt the turn receives.
 *
 * `mentions` is the connectors platform as it is *now*: the catalog of mentionable names and the
 * snapshot their availability is read from. It is optional so every caller that predates the
 * feature (and every test) keeps working; without it, `@name` mentions of connectors stay plain
 * text and the submitted refs are reported as unavailable rather than silently dropped.
 */
export async function resolveSubmission(
  service: WorkspaceService | null,
  submission: ComposerSubmission,
  limits: ContextLimits = CONTEXT_LIMITS,
  signal?: AbortSignal,
  mentions?: MentionResolutionContext,
): Promise<ResolvedSubmission> {
  const attachments = collectContextItems(submission);
  const mentioned = resolveMentionRefs(
    submission.mentions,
    mentions?.catalog ?? [],
    mentions?.snapshot ?? null,
    mentions?.sessionId ?? null,
  );
  const mentionBlock = buildMentionBlock(mentioned);
  const withMentions = (prompt: string): string => (mentionBlock === "" ? prompt : `${prompt}\n\n${mentionBlock}`);
  // Only present when there are any: a submission without connector mentions resolves to exactly
  // the shape it always had, so no caller has to learn a new empty field to keep working.
  const mentionField = mentioned.length === 0 ? {} : { mentions: mentioned };
  if (attachments.length === 0) return { prompt: withMentions(submission.text), items: [], limited: false, ...mentionField };

  const sections: Section[] = [];
  let used = 0;
  let limited = false;
  const available = service !== null && service.available();

  const remaining = (): number => limits.totalChars - used;

  const includeText = (attachment: ComposerAttachment, text: string, size: number | undefined, label: string): Section => {
    const sizeAttr: Record<string, string> = size === undefined ? {} : { size: String(size) };
    if (text.length > limits.fileChars) {
      limited = true;
      const local = attachment.kind === "local-file";
      const item: ResolvedContextItem = {
        attachment,
        status: "too-large",
        detail: local
          ? `${label} is ${formatCount(text.length)} characters, over the ${formatCount(limits.fileChars)}-character limit for one file, so it was not sent. Import it into the workspace so the agent can read it.`
          : attachment.kind === "browser-page"
            // A page has no path to fall back on, so promising one would be a false statement.
            ? `${label} is ${formatCount(text.length)} characters, over the ${formatCount(limits.fileChars)}-character limit, so it was not sent. Ask for the part of the page you need.`
            : `${label} is ${formatCount(text.length)} characters, over the ${formatCount(limits.fileChars)}-character limit for one file. Only its path was sent; the agent can read it with its tools.`,
      };
      return { item, block: tagFor(item, item.detail, sizeAttr) };
    }
    if (text.length > remaining()) {
      limited = true;
      const local = attachment.kind === "local-file";
      const item: ResolvedContextItem = {
        attachment,
        status: "too-large",
        detail: local
          ? `${label} did not fit in the ${formatCount(limits.totalChars)}-character budget for attached context, so it was not sent. Import it into the workspace so the agent can read it.`
          : attachment.kind === "browser-page"
            ? `${label} did not fit in the ${formatCount(limits.totalChars)}-character budget for attached context, so it was not sent.`
            : `${label} did not fit in the ${formatCount(limits.totalChars)}-character budget for attached context. Only its path was sent; the agent can read it with its tools.`,
      };
      return { item, block: tagFor(item, item.detail, sizeAttr) };
    }
    used += text.length;
    const item: ResolvedContextItem = {
      attachment,
      status: "included",
      detail: `${label} is included in full (${formatCount(text.length)} characters).`,
      includedChars: text.length,
    };
    return { item, block: tagFor(item, escapeEnvelope(text), sizeAttr) };
  };

  for (const [index, attachment] of attachments.entries()) {
    throwIfAborted(signal);
    const label = attachment.kind === "local-file" ? attachment.name : (attachment.path ?? attachment.name);

    if (index >= limits.maxAttachments) {
      limited = true;
      const item: ResolvedContextItem = {
        attachment,
        status: attachment.kind === "local-file" ? "missing" : "reference",
        detail:
          attachment.kind === "local-file"
            ? `${label} was not sent: more than ${String(limits.maxAttachments)} items are attached.`
            : `${label} was not checked: more than ${String(limits.maxAttachments)} items are attached. Only its path was sent.`,
      };
      sections.push({ item, block: tagFor(item, item.detail) });
      continue;
    }

    /* ---------------------------------------------- local (OS) files */
    if (attachment.kind === "local-file") {
      const bytes = submission.localFiles?.get(attachment.id);
      if (bytes === undefined) {
        limited = true;
        const item: ResolvedContextItem = {
          attachment,
          status: "missing",
          detail: `${label} is no longer in memory (it is not kept across reloads), so it was not sent. Attach it again.`,
        };
        sections.push({ item, block: tagFor(item, item.detail) });
        continue;
      }
      const text = decodeUtf8(bytes);
      if (text === null) {
        limited = true;
        const item: ResolvedContextItem = {
          attachment,
          status: "binary",
          detail: `${label} is not a text file, so it was not sent. Import it into the workspace so the agent can read it.`,
        };
        sections.push({ item, block: tagFor(item, item.detail, { size: String(bytes.byteLength) }) });
        continue;
      }
      sections.push(includeText(attachment, text, bytes.byteLength, label));
      continue;
    }

    /* ---------------------------------------------- the preview page */
    if (attachment.kind === "browser-page") {
      // Not stat-ed: a page has no path in the workspace. Its text was captured when the message was
      // sent, because the preview can navigate or close before the turn actually starts.
      const text = attachment.pageContext ?? "";
      if (text.trim() === "") {
        // Reachable simply by typing `@browser` with no preview open. The honest answer names the
        // cause and the fix, rather than claiming a workspace file is missing.
        limited = true;
        const item: ResolvedContextItem = {
          attachment,
          status: "missing",
          detail:
            "The preview page was not sent: no page was open in the preview when the message was sent. Open one, then mention @browser again.",
        };
        sections.push({ item, block: tagFor(item, item.detail) });
        continue;
      }
      sections.push(
        includeText(
          attachment,
          text,
          text.length,
          `${label} (the page in the preview)`,
        ),
      );
      continue;
    }

    /* ---------------------------------------------- workspace items */
    const path = (attachment.path ?? "").replace(/\/+$/, "");
    if (!available) {
      limited = true;
      const item: ResolvedContextItem = {
        attachment,
        status: "unavailable",
        detail: `${label} could not be checked because the workspace is not available. Only its path was sent.`,
      };
      sections.push({ item, block: tagFor(item, item.detail) });
      continue;
    }

    let stat;
    try {
      stat = await service.stat(path, { signal });
    } catch (error) {
      throwIfAborted(signal);
      limited = true;
      const code = errorCode(error);
      const missing = code === "NOT_FOUND" || code === "INVALID_PATH";
      const item: ResolvedContextItem = {
        attachment,
        status: missing ? "missing" : "unavailable",
        detail: missing
          ? `${label} does not exist in the workspace any more.`
          : `${label} could not be checked (${error instanceof Error ? error.message : String(error)}). Only its path was sent.`,
      };
      sections.push({ item, block: tagFor(item, item.detail) });
      continue;
    }

    // A mention's kind is a guess from its spelling; the filesystem decides.
    const resolved: ComposerAttachment =
      stat.kind === "directory" && attachment.kind !== "workspace-directory"
        ? { ...attachment, kind: "workspace-directory" }
        : stat.kind !== "directory" && attachment.kind === "workspace-directory"
          ? { ...attachment, kind: "workspace-file" }
          : attachment;

    if (resolved.kind === "workspace-directory") {
      try {
        const listing = await manifest(service, path, limits.manifestEntries, signal);
        const shown = listing.lines.length;
        if (!listing.complete) limited = true;
        const skippedNote = listing.skipped.length > 0 ? ` Skipped ignored directories: ${listing.skipped.join(", ")}.` : "";
        const detail = listing.complete
          ? `${label}/ is listed (${String(shown)} ${shown === 1 ? "entry" : "entries"}); the agent reads files from it with its tools.${skippedNote}`
          : `${label}/ is listed only in part (the first ${String(shown)} entries; the listing limit is ${String(limits.manifestEntries)} entries, ${String(MANIFEST_DEPTH)} levels deep). The agent can list the rest with its tools.${skippedNote}`;
        const item: ResolvedContextItem = { attachment: resolved, status: "manifest", detail };
        const body = [
          ...listing.lines,
          ...(listing.complete ? [] : ["(listing incomplete: more entries exist)"]),
          ...(listing.skipped.length > 0 ? [`(ignored: ${listing.skipped.join(", ")})`] : []),
        ].join("\n");
        sections.push({
          item,
          block: tagFor(item, escapeEnvelope(body.length > 0 ? body : "(empty directory)"), {
            entries: String(shown),
            complete: String(listing.complete),
          }),
        });
      } catch (error) {
        throwIfAborted(signal);
        limited = true;
        const item: ResolvedContextItem = {
          attachment: resolved,
          status: "unavailable",
          detail: `${label}/ could not be listed (${error instanceof Error ? error.message : String(error)}). Only its path was sent.`,
        };
        sections.push({ item, block: tagFor(item, item.detail) });
      }
      continue;
    }

    // Files. Over budget by size alone: do not even read it.
    const maxBytes = limits.fileChars * 4;
    if (stat.size > maxBytes) {
      limited = true;
      const item: ResolvedContextItem = {
        attachment: resolved,
        status: "too-large",
        detail: `${label} is ${formatBytes(stat.size)}, over the ${formatCount(limits.fileChars)}-character limit for one file. Only its path was sent; the agent can read it with its tools.`,
      };
      sections.push({ item, block: tagFor(item, item.detail, { size: String(stat.size) }) });
      continue;
    }
    try {
      const { text } = await service.readText(path, { signal, maxBytes });
      if (looksBinary(text)) throw Object.assign(new Error("binary"), { code: "BINARY" });
      sections.push(includeText(resolved, text, stat.size, label));
    } catch (error) {
      throwIfAborted(signal);
      limited = true;
      const code = errorCode(error);
      const item: ResolvedContextItem =
        code === "BINARY"
          ? {
              attachment: resolved,
              status: "binary",
              detail: `${label} is not a text file. Only its path was sent; the agent can open it with its tools.`,
            }
          : code === "TOO_LARGE"
            ? {
                attachment: resolved,
                status: "too-large",
                detail: `${label} is too large to include. Only its path was sent; the agent can read it with its tools.`,
              }
            : code === "NOT_FOUND"
              ? { attachment: resolved, status: "missing", detail: `${label} does not exist in the workspace any more.` }
              : {
                  attachment: resolved,
                  status: "unavailable",
                  detail: `${label} could not be read (${error instanceof Error ? error.message : String(error)}). Only its path was sent.`,
                };
      sections.push({ item, block: tagFor(item, item.detail, { size: String(stat.size) }) });
    }
  }

  const root = service?.root ?? "/workspace";
  const header = [
    `The user attached the context below. Workspace paths are relative to ${root}.`,
    "Each item says whether its content is included; for anything that is a reference only, use your filesystem tools to read the current version.",
    ...(limited ? ["Some items could not be included in full; their status and reason are stated on each item."] : []),
  ].join("\n");
  const prompt = `${submission.text}\n\n<attached_context>\n${header}\n${sections.map((section) => section.block).join("\n")}\n</attached_context>`;
  return { prompt: withMentions(prompt), items: sections.map((section) => section.item), limited, ...mentionField };
}

/** One sentence for the conversation when anything was not included in full, or null. */
export function describeLimitations(resolved: ResolvedSubmission): string | null {
  if (!resolved.limited) return null;
  const notes = resolved.items
    .filter((item) => item.status !== "included" && !(item.status === "manifest" && !/only in part/.test(item.detail)))
    .map((item) => `${item.attachment.kind === "local-file" ? item.attachment.name : (item.attachment.path ?? item.attachment.name)} (${STATUS_LABELS[item.status]})`);
  if (notes.length === 0) return null;
  return `Not all attached context was included in full: ${notes.join(", ")}.`;
}

export const STATUS_LABELS: Record<ResolvedContextItem["status"], string> = {
  included: "included",
  reference: "reference only",
  manifest: "listing",
  "too-large": "too large",
  binary: "not text",
  missing: "missing",
  unavailable: "unavailable",
};
