/**
 * Deterministic, namespaced tool names (PRD 05 §10.2).
 *
 * A connector tool is called `<connector>_<capability>` — `acme_docs_search_files` — so the
 * model can tell services apart and two connectors cannot collide. Three things make that
 * harder than it looks, and each has a rule here:
 *
 * - **Two connections of one connector** (two GitHub accounts) expose the same capability
 *   twice; the account is then part of the name: `github_work_list_issues`.
 * - **Provider limits.** OpenAI-compatible APIs reject names longer than 64 characters or
 *   outside `[A-Za-z0-9_-]`. Long names are cut and given a short stable hash so they remain
 *   unique and stable across sessions.
 * - **The core tools.** A connector called "read" with a capability "file" would otherwise
 *   shadow `read_file`. Reserved names are never produced.
 *
 * The provider's original capability name is never lost: the runtime keeps a name → (connection,
 * capability) map, and that is what executes. The model's name is only a label.
 */

export const MAX_TOOL_NAME_LENGTH = 64;

/** Lowercase snake_case of arbitrary text, never empty. */
export function slugify(text: string, fallback = "app"): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");
  return slug.length === 0 ? fallback : slug;
}

/** FNV-1a, 32-bit, as 6 base-36 chars. Stable across runs; not a security primitive. */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(6, "0").slice(-6);
}

function fit(name: string, seed: string): string {
  if (name.length <= MAX_TOOL_NAME_LENGTH) return name;
  const hash = shortHash(seed);
  return `${name.slice(0, MAX_TOOL_NAME_LENGTH - hash.length - 1).replace(/_+$/, "")}_${hash}`;
}

export interface ToolNameRequest {
  connectorId: string;
  connectorName: string;
  connectionId: string;
  /** Used only when a connector has several exposed connections. */
  accountLabel: string;
  capability: string;
}

/**
 * Name a batch of connector tools at once, so collisions are resolved deterministically.
 *
 * The input order does not matter: requests are sorted by (connector, connection, capability)
 * before names are assigned, so the same set of tools always gets the same names.
 */
export function assignToolNames(
  requests: readonly ToolNameRequest[],
  reserved: ReadonlySet<string> = new Set(),
): Map<string, ToolNameRequest> {
  const connectionsPerConnector = new Map<string, Set<string>>();
  for (const request of requests) {
    const set = connectionsPerConnector.get(request.connectorId) ?? new Set<string>();
    set.add(request.connectionId);
    connectionsPerConnector.set(request.connectorId, set);
  }

  const sorted = [...requests].sort((a, b) =>
    a.connectorId === b.connectorId
      ? a.connectionId === b.connectionId
        ? a.capability.localeCompare(b.capability)
        : a.connectionId.localeCompare(b.connectionId)
      : a.connectorId.localeCompare(b.connectorId),
  );

  const result = new Map<string, ToolNameRequest>();
  for (const request of sorted) {
    const multi = (connectionsPerConnector.get(request.connectorId)?.size ?? 1) > 1;
    const parts = [slugify(request.connectorName)];
    if (multi) parts.push(slugify(request.accountLabel, "account"));
    parts.push(slugify(request.capability, "tool"));
    const seed = `${request.connectionId}\u0000${request.capability}`;
    let name = fit(parts.join("_"), seed);
    if (reserved.has(name) || result.has(name)) {
      name = fit(`${parts.join("_")}_${shortHash(seed)}`, `${seed}\u0000x`);
    }
    // A second collision is astronomically unlikely; keep it deterministic anyway.
    let attempt = 1;
    while (reserved.has(name) || result.has(name)) {
      attempt += 1;
      name = fit(`${parts.join("_")}_${shortHash(`${seed}\u0000${String(attempt)}`)}`, `${seed}${String(attempt)}`);
    }
    result.set(name, request);
  }
  return result;
}
