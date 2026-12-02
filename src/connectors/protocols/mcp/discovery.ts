/**
 * MCP tool definitions → {@link CapabilityDefinition} (PRD 05 §8.3, §11.1, §11.4).
 *
 * A `tools/list` entry is untrusted input from a server the user typed the URL of. Before it can
 * become a capability it is validated (name, schema), cleaned (description, annotations) and
 * classified (permission category, sensitivity). A tool that fails is rejected with a reason
 * rather than registered in a weakened form.
 *
 * Classification is deliberately conservative. MCP annotations are *hints* from the server, so
 * only the hints that make a tool safer to run without asking (`readOnlyHint`) are trusted to
 * lower its category, and a server that says nothing gets `execute`: sensitive, approval
 * required.
 */

import type { CapabilityDefinition, PermissionCategory } from "@/connectors/core/types";

import { cleanUntrustedText, convertToolInputSchema, humanizeName } from "./schemas";

export const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
export const MAX_TOOL_DESCRIPTION = 1024;
const MAX_TITLE = 120;
const MAX_ANNOTATIONS = 32;

export type CapabilityConversion =
  | { ok: true; capability: CapabilityDefinition; dropped: string[] }
  | { ok: false; name: string; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------------------------

const SEARCH_WORDS = new Set(["search", "find", "query", "lookup"]);
const VERB_TABLE: readonly (readonly [PermissionCategory, ReadonlySet<string>])[] = [
  ["delete", new Set(["delete", "remove", "destroy", "archive", "drop", "purge", "erase"])],
  [
    "execute",
    new Set([
      "send", "post", "publish", "merge", "push", "run", "execute", "exec", "trigger", "deploy",
      "invite", "pay", "transfer", "submit", "approve", "close", "cancel", "start", "stop",
    ]),
  ],
  ["update", new Set(["update", "edit", "set", "modify", "rename", "patch", "move", "replace", "upsert", "change"])],
  ["create", new Set(["create", "add", "new", "insert", "make", "upload", "write"])],
  ["search", SEARCH_WORDS],
  ["read", new Set(["get", "list", "read", "fetch", "show", "describe", "view", "retrieve", "download", "count", "check", "status", "info"])],
];

/** `listPullRequests` / `list-pull_requests` → ["list", "pull", "requests"]. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

const categoryOf = (word: string): PermissionCategory | undefined =>
  VERB_TABLE.find(([, verbs]) => verbs.has(word))?.[0];

/**
 * A delete or execute verb anywhere in the name wins (`get_and_delete_file` is a delete);
 * otherwise the first verb decides (`list_new_issues` is a read, not a create).
 */
function classifyByVerbs(nameWords: readonly string[]): PermissionCategory | undefined {
  const found = nameWords.map(categoryOf).filter((category): category is PermissionCategory => category !== undefined);
  if (found.includes("delete")) return "delete";
  if (found.includes("execute")) return "execute";
  return found[0];
}

/**
 * Decide a tool's permission category and whether it needs the user's approval.
 *
 * Order: `readOnlyHint: true` → read (or search); `destructiveHint: true` → delete; otherwise the
 * verbs in the name (a delete/execute verb anywhere, else the first verb); nothing recognized →
 * execute. Sensitive means anything other than read/search.
 */
export function classifyPermission(
  name: string,
  annotations?: Readonly<Record<string, unknown>> | null,
): { permission: PermissionCategory; sensitive: boolean } {
  const nameWords = words(name);
  let permission: PermissionCategory | undefined;
  if (annotations?.readOnlyHint === true) {
    permission = nameWords.some((word) => SEARCH_WORDS.has(word)) ? "search" : "read";
  } else if (annotations?.destructiveHint === true) {
    permission = "delete";
  } else {
    permission = classifyByVerbs(nameWords);
  }
  permission ??= "execute";
  return { permission, sensitive: permission !== "read" && permission !== "search" };
}

// ---------------------------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------------------------

/** Keep only JSON-safe primitive annotation values; strings are cleaned and bounded. */
function cleanAnnotations(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_ANNOTATIONS) break;
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key) || key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (typeof value === "boolean" || value === null) out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string") out[key] = cleanUntrustedText(value, 200);
    else continue;
    count += 1;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function pickTitle(tool: Record<string, unknown>, annotations: Record<string, unknown> | undefined, name: string): string {
  for (const candidate of [annotations?.title, tool.title]) {
    if (typeof candidate === "string") {
      const cleaned = cleanUntrustedText(candidate.replace(/\n+/g, " "), MAX_TITLE);
      if (cleaned.length > 0) return cleaned;
    }
  }
  return humanizeName(name);
}

/**
 * Validate and convert one `tools/list` entry.
 *
 * Returns `dropped` (optional input properties the subset could not represent) alongside the
 * capability so callers can surface it; the capability itself is fully usable without them.
 */
export function capabilityFromMcpTool(tool: unknown): CapabilityConversion {
  if (!isRecord(tool)) return { ok: false, name: "(unnamed)", reason: "the tool definition is not an object" };
  const rawName = tool.name;
  if (typeof rawName !== "string" || !TOOL_NAME.test(rawName)) {
    const shown = typeof rawName === "string" ? cleanUntrustedText(rawName, 64) || "(unnamed)" : "(unnamed)";
    return { ok: false, name: shown, reason: "the tool name is missing or contains unsupported characters" };
  }
  const name = rawName;

  const converted = convertToolInputSchema(tool.inputSchema);
  if (!converted.ok) return { ok: false, name, reason: converted.reason };

  const annotations = cleanAnnotations(tool.annotations);
  const title = pickTitle(tool, annotations, name);
  const description =
    typeof tool.description === "string" ? cleanUntrustedText(tool.description, MAX_TOOL_DESCRIPTION) : "";
  const { permission, sensitive } = classifyPermission(name, annotations);

  const capability: CapabilityDefinition = {
    name,
    title,
    description: description.length > 0 ? description : title,
    permission,
    sensitive,
    inputSchema: converted.schema,
    defaultEnabled: permission !== "delete",
    ...(annotations === undefined ? {} : { annotations }),
    ...(isRecord(tool.outputSchema) ? { outputSchema: tool.outputSchema } : {}),
  };
  return { ok: true, capability, dropped: converted.dropped };
}
