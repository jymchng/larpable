/**
 * How the Explorer treats a file, decided from its name (PRD 06 §6.6, §6.10). The bytes have the
 * final say — a `.ts` that is not UTF-8 still comes back `BINARY` from `readText` — but the name
 * decides which preview to try first and which editor language to load.
 *
 * The language table is data and extensible (`registerLanguage`): the editor maps a language id
 * to a CodeMirror extension loader, so adding a mode is one entry here and one loader there.
 */

import { extensionOf, nameOf } from "@/ui/explorer/paths";

export type PreviewKind = "image" | "svg" | "markdown" | "json" | "html" | "text" | "binary";

export interface LanguageInfo {
  /** Stable id the editor's loader map is keyed by. */
  id: string;
  label: string;
}

const PLAIN: LanguageInfo = { id: "plain", label: "Plain text" };

const languages = new Map<string, LanguageInfo>([
  ["ts", { id: "typescript", label: "TypeScript" }],
  ["mts", { id: "typescript", label: "TypeScript" }],
  ["cts", { id: "typescript", label: "TypeScript" }],
  ["tsx", { id: "tsx", label: "TypeScript JSX" }],
  ["js", { id: "javascript", label: "JavaScript" }],
  ["mjs", { id: "javascript", label: "JavaScript" }],
  ["cjs", { id: "javascript", label: "JavaScript" }],
  ["jsx", { id: "jsx", label: "JavaScript JSX" }],
  ["json", { id: "json", label: "JSON" }],
  ["jsonc", { id: "json", label: "JSON" }],
  ["html", { id: "html", label: "HTML" }],
  ["htm", { id: "html", label: "HTML" }],
  ["css", { id: "css", label: "CSS" }],
  ["md", { id: "markdown", label: "Markdown" }],
  ["markdown", { id: "markdown", label: "Markdown" }],
  ["py", { id: "python", label: "Python" }],
  ["svg", { id: "html", label: "SVG" }],
]);

/** Add or replace a language for an extension (without the dot). */
export function registerLanguage(extension: string, info: LanguageInfo): void {
  languages.set(extension.toLowerCase(), info);
}

export function languageFor(path: string): LanguageInfo {
  return languages.get(extensionOf(path)) ?? PLAIN;
}

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"]);
const BINARY = new Set([
  "zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "rar", "pdf", "wasm", "woff", "woff2", "ttf", "otf", "eot",
  "mp3", "mp4", "wav", "ogg", "webm", "mov", "avi", "exe", "dll", "so", "dylib", "bin", "class", "jar",
  "sqlite", "db", "psd", "node",
]);

export function previewKindFor(path: string): PreviewKind {
  const extension = extensionOf(path);
  if (IMAGE.has(extension)) return "image";
  if (extension === "svg") return "svg";
  if (extension === "md" || extension === "markdown") return "markdown";
  if (extension === "json") return "json";
  if (extension === "html" || extension === "htm") return "html";
  if (BINARY.has(extension)) return "binary";
  return "text";
}

/** Whether the name alone says the file cannot be text, so the editor should not try. */
export function isKnownBinary(path: string): boolean {
  const kind = previewKindFor(path);
  return kind === "binary" || kind === "image";
}

export function imageMimeFor(path: string): string {
  const extension = extensionOf(path);
  if (extension === "svg") return "image/svg+xml";
  if (extension === "jpg") return "image/jpeg";
  if (extension === "ico") return "image/x-icon";
  return `image/${extension || "png"}`;
}

/** A short human type for the metadata bar. */
export function typeLabelFor(path: string, kind: "file" | "directory" | "symlink" = "file"): string {
  if (kind === "directory") return "Folder";
  if (kind === "symlink") return "Symbolic link";
  const preview = previewKindFor(path);
  if (preview === "image") return `${extensionOf(path).toUpperCase()} image`;
  if (preview === "binary") return extensionOf(path) === "" ? "Binary file" : `${extensionOf(path).toUpperCase()} file`;
  const language = languageFor(path);
  if (language.id === "plain") {
    const name = nameOf(path);
    return name.startsWith(".") ? "Configuration" : "Plain text";
  }
  return language.label;
}

/** Largest file the Explorer reads into memory at all; bigger files offer a download only. */
export const MAX_READ_BYTES = 4 * 1024 * 1024;
/** Largest file the editor accepts edits for; bigger text opens read-only. */
export const MAX_EDIT_BYTES = 1024 * 1024;
/** Largest image rendered as a preview. */
export const MAX_IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024;
