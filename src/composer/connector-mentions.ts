/**
 * `@` mentions of the user's connectors — MCP servers, plugins and skills — the pure parts.
 *
 * `src/composer/mentions.ts` owns the `@path` token and the workspace file search. This module
 * owns the other half of the same menu: the names the connectors platform knows about, the
 * matching that lets a name contain a space, and the text a turn carries when the user points at
 * one. Nothing here renders.
 *
 * Four rules shape it, and each exists because the obvious alternative is dishonest:
 *
 * 1. **A mention is context, not a switch.** Naming `@Lauren Framework` does not turn its tools
 *    on. The switches in the composer's connector control decide that, per conversation, and a
 *    mention that silently overrode them would make a switch the user can see wrong. What a
 *    mention does is say *what this request is about* — and, when the app cannot be used, *why*.
 * 2. **A connector has two mentionable names.** A user-added connector is an app ("Lauren
 *    Framework") whose MCP server lives at a URL. Both are offered, because a user who thinks in
 *    terms of the server will type the host, and a name that exists but is never offered is
 *    invisible. An MCP-server mention resolves to the same connector.
 * 3. **A name with a space is one name.** `mentionAt` stops at whitespace on purpose (an email
 *    address is not a mention), so a name like `Lauren Framework` is matched as a *phrase*
 *    against the catalog, never by loosening the tokenizer — which would turn every word after
 *    an `@` into a mention.
 * 4. **A disabled connector is still listed.** Typing a name the menu never offers is how a user
 *    concludes the feature is broken. The mention's honest answer ("Connector disabled") is
 *    better than silence. A switched-off *skill* is not listed: an instruction the user turned
 *    off on purpose is not something `@` should offer to add back.
 */

import { isSessionConnectionEnabled, summarizePermissions } from "@/connectors/core/permissions";
import type { ConnectorsSnapshot } from "@/connectors/core/service";
import type { ConnectorSkill } from "@/connectors/core/types";
import { liveConnections, STATUS_LABEL } from "@/connectors/ui/format";
import type { MentionToken } from "@/composer/mentions";
import type { ComposerMentionRef } from "@/composer/types";

export type ConnectorMentionKind = ComposerMentionRef["kind"];

export interface ConnectorMentionEntry {
  /** Stable identity: `connector:<id>`, `server:<id>` or `skill:<id>`. */
  key: string;
  kind: ConnectorMentionKind;
  /** The name the user types after `@`: the connector's, the server's host, or the skill's. */
  name: string;
  /** What the menu shows under the name. */
  description: string;
  connectorId?: string;
  skillId?: string;
  /** Connector icon key or URL, for the suggestion row. */
  icon?: string;
}

/** Why an entry cannot be used right now, or that it can and how much it brings. */
export interface ConnectorMentionStatus {
  usable: boolean;
  /** A sentence for the inspector and the prompt block; null when usable. */
  reason: string | null;
  /** Tools the mention puts in reach, for the usable connector case. */
  tools?: number;
}

export const KIND_LABEL: Record<ConnectorMentionKind, string> = {
  connector: "Connector",
  server: "MCP server",
  skill: "Skill",
};

/** The MCP server's host, as a mentionable name; null when the connector has no URL. */
export function serverName(connector: { serverUrl?: string }): string | null {
  if (connector.serverUrl === undefined || connector.serverUrl.trim() === "") return null;
  try {
    const host = new URL(connector.serverUrl).host;
    return host.length === 0 ? null : host;
  } catch {
    return null;
  }
}

/**
 * Everything `@` can name right now: connectors by app name, their MCP servers by host, and the
 * user's enabled skills. A name is offered once, first one wins (an app whose name happens to be
 * a hostname keeps the app's entry).
 */
export function connectorMentionCatalog(snapshot: ConnectorsSnapshot | null): ConnectorMentionEntry[] {
  if (snapshot === null) return [];
  const out: ConnectorMentionEntry[] = [];
  const taken = new Set<string>();
  const add = (entry: ConnectorMentionEntry): void => {
    const name = entry.name.trim();
    if (name.length === 0 || taken.has(name.toLowerCase())) return;
    taken.add(name.toLowerCase());
    out.push({ ...entry, name });
  };
  for (const connector of snapshot.connectors) {
    add({
      key: `connector:${connector.id}`,
      kind: "connector",
      name: connector.name,
      description: connector.description,
      connectorId: connector.id,
      ...(connector.icon === undefined ? {} : { icon: connector.icon }),
    });
    const server = serverName(connector);
    if (server !== null) {
      add({
        key: `server:${connector.id}`,
        kind: "server",
        name: server,
        description: connector.serverUrl ?? "",
        connectorId: connector.id,
        ...(connector.icon === undefined ? {} : { icon: connector.icon }),
      });
    }
  }
  for (const skill of snapshot.skills) {
    if (!skill.enabled) continue;
    add({
      key: `skill:${skill.id}`,
      kind: "skill",
      name: skill.name,
      description: skill.description,
      skillId: skill.id,
    });
  }
  return out;
}

/**
 * Why this entry cannot be used, in the same order and the same words as the composer's
 * per-connection switch (`unusableReason` in `composer-connectors.tsx`): the two appear inches
 * apart, and a user comparing them must not read two answers to one question.
 */
export function entryStatus(
  entry: ConnectorMentionEntry,
  snapshot: ConnectorsSnapshot | null,
  sessionId: string | null,
): ConnectorMentionStatus {
  if (entry.kind === "skill") {
    const skill: ConnectorSkill | undefined = snapshot?.skills.find((candidate) => candidate.id === entry.skillId);
    if (skill === undefined) return { usable: false, reason: "This skill has been deleted." };
    if (!skill.enabled) return { usable: false, reason: "This skill is switched off." };
    return { usable: true, reason: null };
  }
  if (snapshot === null) return { usable: false, reason: "Connectors are not available here." };
  const connector = snapshot.connectors.find((candidate) => candidate.id === entry.connectorId);
  if (connector === undefined) return { usable: false, reason: "This connector has been removed." };
  if (connector.disabled === true) return { usable: false, reason: "Connector disabled" };
  const connections = liveConnections(snapshot.connections, connector.id);
  if (connections.length === 0) return { usable: false, reason: "Not connected" };
  const connected = connections.filter((connection) => connection.status === "connected");
  if (connected.length === 0) return { usable: false, reason: STATUS_LABEL[connections[0]!.status] };
  const selected = connected.filter((connection) => isSessionConnectionEnabled(snapshot.sessions[sessionId ?? ""], connection.id));
  if (selected.length === 0) return { usable: false, reason: "Switched off for this conversation" };
  const tools = selected.reduce(
    (total, connection) => total + summarizePermissions(connection.capabilities, snapshot.permissions[connection.id]).enabled,
    0,
  );
  return { usable: true, reason: null, tools };
}

/* ------------------------------------------------------------- matching */

const collapse = (text: string): string => text.replace(/\s+/g, " ");

/**
 * The catalog entries a typed phrase could still be, longest name first.
 *
 * With `@Lauren` typed, "Lauren Framework" is the answer; a shorter name that also starts with
 * the phrase must not come first merely because it sorts earlier.
 */
export function matchConnectorMentions(text: string, catalog: readonly ConnectorMentionEntry[]): ConnectorMentionEntry[] {
  const phrase = collapse(text).trim().toLowerCase();
  return catalog
    .filter((entry) => phrase.length === 0 || collapse(entry.name).toLowerCase().startsWith(phrase))
    .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
}

/** The longest entry name `text` (everything after an `@`) begins with, or null. */
export function mentionedEntryAt(
  text: string,
  catalog: readonly ConnectorMentionEntry[],
): { entry: ConnectorMentionEntry; length: number } | null {
  if (text.length === 0) return null;
  const lower = text.toLowerCase();
  let best: { entry: ConnectorMentionEntry; length: number } | null = null;
  for (const entry of catalog) {
    const name = collapse(entry.name).toLowerCase();
    if (name.length === 0 || !lower.startsWith(name)) continue;
    if (best === null || name.length > best.length) best = { entry, length: name.length };
  }
  return best;
}

/**
 * The mention under the caret when the text after `@` is still a prefix of a catalog name — the
 * token to show the connector part of the menu for.
 *
 * This is the only place a mention may contain a space, and it stays an *exact prefix* test: as
 * soon as the user types something no name starts with (`@Lauren Framework is slow`), the token
 * is gone and the menu closes rather than swallowing the sentence.
 */
export function connectorTokenAt(
  text: string,
  caret: number,
  catalog: readonly ConnectorMentionEntry[],
): MentionToken | null {
  if (catalog.length === 0) return null;
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(before.charAt(at - 1))) return null;
  const phrase = before.slice(at + 1);
  if (phrase.includes("\n") || phrase.includes("@")) return null;
  if (matchConnectorMentions(phrase, catalog).length === 0) return null;
  return { query: collapse(phrase), start: at, end: caret };
}

/**
 * Replace the token with `@name ` and return the new text and caret.
 *
 * Separate from `insertMention` because a name may contain spaces: the rest of a *word* is
 * replaced for a path (`@sr` → `@src/App.tsx`), but for a name the run of words that is still
 * being typed has to go too, or `@Lauren Fram` would become `@Lauren Framework Fram`.
 */
export function insertConnectorMention(
  text: string,
  token: MentionToken,
  name: string,
): { text: string; caret: number } {
  const rest = text.slice(token.end);
  const inserted = `@${name}`;
  // A trailing space when nothing follows, so the next word starts cleanly; otherwise keep the
  // separator that is already there, or add one when the rest begins mid-word (the caret was
  // inside the name).
  const separator = rest === "" ? " " : /^[\s.,;:!?)\]}]/.test(rest) ? "" : " ";
  const next = `${text.slice(0, token.start)}${inserted}${separator}${rest}`;
  return { text: next, caret: token.start + inserted.length + 1 };
}

/* ----------------------------------------------------------- extraction */

/** A connector or skill the user named in the prompt, with what it is *now*. */
export interface MentionedConnector {
  entry: ConnectorMentionEntry;
  name: string;
  status: ConnectorMentionStatus;
}

/**
 * Every connector/skill mention in a prompt, deduplicated, in the order written.
 *
 * An `@` at the start or after whitespace only — the same rule as `mentionAt` — so an email
 * address can never become a connector mention. Anything that is not a catalog name is a file
 * mention and is left to `extractMentions`.
 */
export function mentionedConnectors(
  text: string,
  catalog: readonly ConnectorMentionEntry[],
): { entry: ConnectorMentionEntry; name: string }[] {
  if (catalog.length === 0) return [];
  const out: { entry: ConnectorMentionEntry; name: string }[] = [];
  const seen = new Set<string>();
  // Each `@` is examined separately, from its own position to the end of its line. Matching a
  // whole line per `@` would find only the first mention on a line, because the first match
  // consumes the rest of it.
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && !/\s/.test(text.charAt(at - 1))) continue;
    const lineEnd = text.indexOf("\n", at);
    const tail = text.slice(at + 1, lineEnd === -1 ? undefined : lineEnd);
    const found = mentionedEntryAt(tail, catalog);
    if (found === null) continue;
    // Keyed by the connector as well as by the entry: an app and its server are two names for one
    // connector, and the user wrote both. Keyed by `key` alone, the second one would vanish.
    const identity = found.entry.connectorId === undefined ? found.entry.key : `connector:${found.entry.connectorId}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    out.push({ entry: found.entry, name: found.entry.name });
  }
  return out;
}

/** The mentions in a draft, each with its status against the live snapshot. */
export function resolveConnectorMentions(
  text: string,
  catalog: readonly ConnectorMentionEntry[],
  snapshot: ConnectorsSnapshot | null,
  sessionId: string | null,
): MentionedConnector[] {
  return mentionedConnectors(text, catalog).map(({ entry, name }) => ({
    entry,
    name,
    status: entryStatus(entry, snapshot, sessionId),
  }));
}

/**
 * The names that are connector mentions, for `collectContextItems` to leave alone.
 *
 * Without this, `@Lauren Framework` is also a file mention of "Lauren" — a path that does not
 * exist — and the turn would carry "Lauren does not exist in the workspace any more" under a
 * request whose real subject is the app. Case-insensitive, because the menu matched that way.
 */
export function mentionNames(mentions: readonly ComposerMentionRef[] | undefined): string[] {
  return (mentions ?? []).map((mention) => mention.name.trim().toLowerCase()).filter((name) => name.length > 0);
}

/* --------------------------------------------------------------- prompt */

/** The fence, and the marker replaced inside the text so it cannot be closed from within. */
export const MENTION_FENCE = "﹏mentioned-apps";
const MENTION_FENCE_INNER = "[mentioned-apps marker removed]";

export function defangMentionText(text: string): string {
  return text.split(MENTION_FENCE).join(MENTION_FENCE_INNER);
}

/**
 * The `<mentioned_apps>`-style block for a turn, or "" when nothing was mentioned.
 *
 * It is prompt text, so names and reasons are defanged like every other user string that reaches
 * the model, and every sentence says what its status *means* for the answer rather than leaving
 * the model to infer it. An unusable app is named with its reason instead of being dropped:
 * "the user pointed at this and it is switched off" is information, and silence would only make
 * the model substitute something the user did not ask for.
 */
export function buildMentionBlock(mentions: readonly MentionedConnector[]): string {
  if (mentions.length === 0) return "";
  const lines = [
    "# Connectors and skills the user named in this request",
    "",
    "The user wrote `@name` for each item below. The name is a pointer, not a permission: it says",
    "what this request is about. It does not change which tools you have.",
    "",
  ];
  for (const mention of mentions) {
    const kind = KIND_LABEL[mention.entry.kind];
    const name = defangMentionText(mention.name);
    const description = defangMentionText(collapse(mention.entry.description).trim());
    const detail = description.length > 0 ? ` (${description})` : "";
    if (mention.status.usable) {
      if (mention.entry.kind === "skill") {
        lines.push(`- ${kind}: ${name}${detail} — switched on, so it already applies to this turn.`);
      } else {
        const tools = mention.status.tools ?? 0;
        lines.push(
          `- ${kind}: ${name}${detail} — available in this conversation, with ${String(tools)} ${tools === 1 ? "tool" : "tools"} you can call.`,
        );
      }
    } else {
      lines.push(
        `- ${kind}: ${name}${detail} — not usable right now: ${defangMentionText(mention.status.reason ?? "unavailable")}. Do not claim to have used it; if the request depends on it, say what is missing.`,
      );
    }
  }
  return `${MENTION_FENCE}\n${lines.join("\n").trimEnd()}\n${MENTION_FENCE}`;
}

export interface BuiltMentionContext {
  /** What travels on the submission, so resolution can tell these from file mentions. */
  refs: ComposerMentionRef[];
  /** The mentions as resolved now, for the suggestion/inspector previews. */
  mentions: MentionedConnector[];
}

/**
 * What a submission's mentions become, computed where the message is sent.
 *
 * Only the *identity* of each mention travels on the submission. Its status is resolved again when
 * the turn starts (`resolveMentionRefs` in `resolveSubmission`), exactly as a file mention is
 * `stat`-ed then: a queued message that runs ten minutes later must not tell the model that a
 * connector is usable when the user has since switched it off.
 */
export function buildMentionContext(
  text: string,
  catalog: readonly ConnectorMentionEntry[],
  snapshot: ConnectorsSnapshot | null,
  sessionId: string | null,
): BuiltMentionContext {
  const mentions = resolveConnectorMentions(text, catalog, snapshot, sessionId);
  return {
    refs: mentions.map((mention) => ({ key: mention.entry.key, kind: mention.entry.kind, name: mention.name })),
    mentions,
  };
}

/**
 * The mentions a submission carried, resolved against the catalog and snapshot of *now*.
 *
 * A ref whose entry no longer exists keeps its name and is reported as unavailable rather than
 * dropped: the user pointed at something, and "the app you named was removed" is the honest
 * answer — silence would leave the model to guess.
 */
export function resolveMentionRefs(
  refs: readonly ComposerMentionRef[] | undefined,
  catalog: readonly ConnectorMentionEntry[],
  snapshot: ConnectorsSnapshot | null,
  sessionId: string | null,
): MentionedConnector[] {
  if (refs === undefined || refs.length === 0) return [];
  const byKey = new Map(catalog.map((entry) => [entry.key, entry]));
  return refs.map((ref) => {
    const entry = byKey.get(ref.key);
    if (entry === undefined) {
      // An empty catalog cannot distinguish "the connector was deleted" from "there is no
      // connectors platform here" (a test, a static render). Saying "removed" would then be a
      // guess presented as a fact, so the answer names the only thing that is certain.
      const reason =
        catalog.length === 0
          ? "Connectors are not available here."
          : ref.kind === "skill"
            ? "This skill has been deleted."
            : "This connector has been removed.";
      return {
        entry: { key: ref.key, kind: ref.kind, name: ref.name, description: "" },
        name: ref.name,
        status: { usable: false, reason },
      };
    }
    return { entry, name: entry.name, status: entryStatus(entry, snapshot, sessionId) };
  });
}

/** The entry's secondary line for the suggestion row. */
export function entrySecondary(entry: ConnectorMentionEntry): string {
  return entry.description.trim().length > 0 ? entry.description.trim() : KIND_LABEL[entry.kind];
}

/** The badge next to an entry: its kind when usable, the reason when not. */
export function entryBadge(entry: ConnectorMentionEntry, status: ConnectorMentionStatus): string {
  return status.usable ? KIND_LABEL[entry.kind] : (status.reason ?? "unavailable");
}
