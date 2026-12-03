/**
 * Files the user uploads from their device in the Composer (attach button, drop, paste) are
 * saved into the guest workspace under `uploads/` (i.e. `/workspace/uploads/<name>`), so the
 * agent can open them with its own file tools — a binary file included. The message then
 * carries a workspace attachment (a path), exactly like a file attached from the Explorer.
 *
 * Names are sanitized (no path separators, no `..`, no control characters, bounded length) and
 * never overwrite: a clash becomes `name (1).ext`, `name (2).ext`, … When there is no machine
 * (or the write fails), the caller keeps the file in memory as a local attachment instead.
 */

import type { WorkspaceService } from "@/workspace/types";

/** The workspace-relative directory uploads are written to. */
export const UPLOADS_DIRECTORY = "uploads";

/** Longest file name kept, in characters (the extension is preserved within it). */
export const UPLOAD_NAME_MAX = 120;

/** And in UTF-8 bytes, well under the guest's 255-byte name limit (room for ` (n)`). */
const UPLOAD_NAME_MAX_BYTES = 200;

const utf8Length = (value: string): number => new TextEncoder().encode(value).byteLength;

/** How many `name (n).ext` variants are tried before giving up. */
const MAX_SUFFIX = 999;

/**
 * A safe single-segment file name: separators, control characters and characters shells and
 * Windows dislike become `_`; leading dots are dropped (no `..`, no hidden files); the result is
 * bounded to {@link UPLOAD_NAME_MAX} characters with the extension kept.
 */
export function sanitizeUploadName(raw: string): string {
  // Keep only the last segment of anything path-like ("C:\\x\\a.txt", "../../etc/passwd").
  const last = raw.split(/[\\/]/).pop() ?? "";
  let name = last
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .trim();
  if (name.length === 0 || /^[._ ]*$/.test(name)) name = "upload";
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
  let stem = extension.length > 0 ? name.slice(0, dot) : name;
  const fits = (): boolean => stem.length + extension.length <= UPLOAD_NAME_MAX && utf8Length(`${stem}${extension}`) <= UPLOAD_NAME_MAX_BYTES;
  if (!fits()) {
    stem = Array.from(stem).slice(0, Math.max(1, UPLOAD_NAME_MAX - extension.length)).join("");
    while (!fits() && stem.length > 1) stem = Array.from(stem).slice(0, -1).join("");
    name = `${stem.trimEnd()}${extension}`;
  }
  return name;
}

/** `report.pdf`, `report (1).pdf`, `report (2).pdf`, … (`n` = 0 is the name itself). */
export function numberedName(name: string, n: number): string {
  if (n === 0) return name;
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  return `${stem} (${String(n)})${extension}`;
}

/** Whether the service can take an upload right now. */
export function canSaveUploads(service: WorkspaceService | null | undefined): service is WorkspaceService {
  return service !== null && service !== undefined && service.available();
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Save one file into `uploads/` under a free, sanitized name and return its workspace-relative
 * path (`uploads/<name>`). `taken` lets a batch avoid handing two files the same name before
 * either is written. Throws when the workspace refuses (the caller falls back to memory).
 */
export async function saveUpload(
  service: WorkspaceService,
  name: string,
  bytes: Uint8Array,
  options: { signal?: AbortSignal; taken?: Set<string> } = {},
): Promise<string> {
  const base = sanitizeUploadName(name);
  const taken = options.taken ?? new Set<string>();
  for (let n = 0; n <= MAX_SUFFIX; n += 1) {
    const candidate = numberedName(base, n);
    const path = `${UPLOADS_DIRECTORY}/${candidate}`;
    if (taken.has(path)) continue;
    if (await service.exists(path, { signal: options.signal })) continue;
    try {
      const written = await service.upload(UPLOADS_DIRECTORY, [{ path: candidate, bytes }], { signal: options.signal });
      const saved = written[0] ?? path;
      taken.add(saved);
      return saved;
    } catch (error) {
      // Someone else took the name between the check and the write: try the next one.
      if (errorCode(error) === "ALREADY_EXISTS") continue;
      throw error;
    }
  }
  throw new Error(`No free name for ${base} in ${UPLOADS_DIRECTORY}/.`);
}
