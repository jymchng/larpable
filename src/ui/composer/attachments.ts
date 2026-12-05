/**
 * Attachment helpers for the Composer UI: building attachments from workspace paths, Explorer
 * drag payloads and OS files, summarising them, and the words the chips and the context
 * summary use. Pure (plus one byte-reading helper), so the rules are testable without a DOM.
 */

import { extractMentions } from "@/composer/mentions";
import type { ComposerAttachment, ComposerDraft } from "@/composer/types";
import { WORKSPACE_DRAG_MIME } from "@/workspace/intents";

/** Local files are kept in memory; anything bigger is refused with a sentence, not dropped. */
export const LOCAL_FILE_MAX_BYTES = 5 * 1024 * 1024;

let counter = 0;
function localId(name: string): string {
  counter += 1;
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${String(counter)}`;
  return `local:${random}:${name}`;
}

const nameOf = (path: string): string => {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed;
};

export function workspaceAttachment(
  path: string,
  kind: "file" | "directory",
  source: ComposerAttachment["source"],
  size?: number,
): ComposerAttachment {
  const clean = path.replace(/\\/g, "/").replace(/^\.?\/+/, "").replace(/\/+$/, "");
  return {
    id: `ws:${clean}`,
    kind: kind === "directory" ? "workspace-directory" : "workspace-file",
    name: nameOf(clean),
    path: clean,
    source,
    ...(size === undefined ? {} : { size }),
  };
}

export function localAttachment(name: string, size: number, mimeType?: string): ComposerAttachment {
  return {
    id: localId(name),
    kind: "local-file",
    name,
    size,
    source: "local",
    ...(mimeType === undefined || mimeType === "" ? {} : { mimeType }),
  };
}

/** Add attachments, skipping workspace paths already attached. Returns the same draft when nothing changed. */
export function addAttachments(draft: ComposerDraft, items: readonly ComposerAttachment[]): ComposerDraft {
  const paths = new Set(draft.attachments.filter((item) => item.path !== undefined).map((item) => item.path));
  const ids = new Set(draft.attachments.map((item) => item.id));
  const added: ComposerAttachment[] = [];
  for (const item of items) {
    if (ids.has(item.id) || (item.path !== undefined && paths.has(item.path))) continue;
    ids.add(item.id);
    if (item.path !== undefined) paths.add(item.path);
    added.push(item);
  }
  return added.length === 0 ? draft : { ...draft, attachments: [...draft.attachments, ...added] };
}

export function removeAttachment(draft: ComposerDraft, id: string): ComposerDraft {
  return { ...draft, attachments: draft.attachments.filter((item) => item.id !== id) };
}

/** Remove every `@path` mention of `path` from the text (the inspector's "remove"). */
export function removeMention(text: string, path: string): string {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .replace(new RegExp(`(^|\\s)@(?:\\./)?${escaped}/?(?=$|[\\s.,;:!?)\\]}'"\`])`, "g"), "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Parse an Explorer drag payload (`[{ path, kind }]`); anything malformed yields nothing. */
export function parseWorkspaceDrag(raw: string): { path: string; kind: "file" | "directory" }[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.flatMap((item: unknown) => {
      const candidate = item as { path?: unknown; kind?: unknown } | null;
      if (candidate === null || typeof candidate !== "object" || typeof candidate.path !== "string" || candidate.path.length === 0) return [];
      return [{ path: candidate.path, kind: candidate.kind === "directory" ? ("directory" as const) : ("file" as const) }];
    });
  } catch {
    return [];
  }
}

/** Whether a drag carries something the Composer accepts. */
export function acceptsDrag(types: readonly string[] | DOMStringList): boolean {
  const list = Array.from(types as ArrayLike<string>);
  return list.includes(WORKSPACE_DRAG_MIME) || list.includes("Files");
}

export async function readFileBytes(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("The file could not be read."));
    reader.readAsArrayBuffer(file);
  });
}

/** What the chips and the inspector call a thing's type. */
export function typeLabel(attachment: ComposerAttachment): string {
  if (attachment.kind === "workspace-directory") return "Folder";
  const dot = attachment.name.lastIndexOf(".");
  const extension = dot > 0 ? attachment.name.slice(dot + 1).toUpperCase() : "";
  if (attachment.kind === "local-file") return extension.length > 0 ? `Local ${extension}` : "Local file";
  return extension.length > 0 ? extension : "File";
}

/** The parent directory shown under a chip's name, or null at the root / for local files. */
export function parentLabel(attachment: ComposerAttachment): string | null {
  if (attachment.path === undefined) return null;
  const at = attachment.path.lastIndexOf("/");
  return at <= 0 ? null : `${attachment.path.slice(0, at)}/`;
}

export interface ContextCounts {
  files: number;
  folders: number;
  local: number;
  mentions: number;
  total: number;
}

/**
 * Counts for the summary: attachments plus mentions not already attached.
 *
 * `connectorMentions` are the names `@` matched against the connectors platform. They are not
 * files, and the first word of one ("Lauren" in `@Lauren Framework`) must not be counted as a
 * file the user attached.
 */
export function contextCounts(draft: ComposerDraft, connectorMentions: readonly string[] = []): ContextCounts {
  const attached = new Set(draft.attachments.map((item) => item.path).filter((path): path is string => path !== undefined));
  // `extractMentions` stops at whitespace, so a name with a space reaches here as its first word
  // ("Lauren" for `@Lauren Framework`). A prefix of one of those names is the connector, not a file
  // — the same rule `collectContextItems` applies, so the count and the inspector cannot disagree.
  const notAFile = connectorMentions.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0);
  const isConnectorMention = (path: string): boolean => {
    const lower = path.toLowerCase();
    return notAFile.some((name) => name === lower || name.startsWith(`${lower} `));
  };
  const mentions = extractMentions(draft.text).filter(
    (path) => !attached.has(path.replace(/\/+$/, "")) && !isConnectorMention(path),
  );
  const files = draft.attachments.filter((item) => item.kind === "workspace-file").length + mentions.filter((path) => !path.endsWith("/")).length;
  const folders = draft.attachments.filter((item) => item.kind === "workspace-directory").length + mentions.filter((path) => path.endsWith("/")).length;
  const local = draft.attachments.filter((item) => item.kind === "local-file").length;
  return { files, folders, local, mentions: mentions.length, total: files + folders + local };
}

const plural = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** "3 files · 1 folder · 1 local file", or "" when nothing is attached or mentioned. */
export function describeCounts(counts: ContextCounts): string {
  return [
    counts.files > 0 ? plural(counts.files, "file", "files") : null,
    counts.folders > 0 ? plural(counts.folders, "folder", "folders") : null,
    counts.local > 0 ? plural(counts.local, "local file", "local files") : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}
