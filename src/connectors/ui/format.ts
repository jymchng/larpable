/**
 * Pure presentation rules for the connector UI: card states, labels, summaries.
 *
 * Kept out of the components so the PRD's tables (§5.1 card states, §11.1 permission
 * categories) are one function each, testable without rendering anything.
 */

import { isConnectorError } from "@/connectors/core/errors";
import type { BusyKind, ConnectorView } from "@/connectors/core/service";
import type {
  ConnectionAuthType,
  ConnectionStatus,
  ConnectorConnection,
  PermissionCategory,
} from "@/connectors/core/types";
import { isReadPermission } from "@/connectors/core/types";
import type { StatusTone } from "@/ui/components/status-dot";

/** PRD §5.1's six card states. */
export type ConnectorCardState =
  | "available"
  | "connected"
  | "connecting"
  | "auth_required"
  | "error"
  | "disabled";

export const CARD_STATE_LABEL: Record<ConnectorCardState, string> = {
  available: "Connect",
  connected: "Connected",
  connecting: "Connecting…",
  auth_required: "Reconnect",
  error: "Attention required",
  disabled: "Disabled",
};

/** The connections that still count: a `disconnected` one is history, not a connection. */
export function liveConnections(
  connections: readonly ConnectorConnection[],
  connectorId: string,
): ConnectorConnection[] {
  return connections.filter(
    (connection) => connection.connectorId === connectorId && connection.status !== "disconnected",
  );
}

/**
 * Which §5.1 state a connector's card shows. A problem outranks health: with one healthy and
 * one expired connection the card asks for attention rather than claiming all is well.
 */
export function cardStateFor(
  connector: Pick<ConnectorView, "id" | "disabled">,
  connections: readonly ConnectorConnection[],
  busy: Readonly<Record<string, BusyKind>>,
): ConnectorCardState {
  if (connector.disabled === true) return "disabled";
  const mine = liveConnections(connections, connector.id);
  if (busy[connector.id] === "connecting" || mine.some((connection) => connection.status === "connecting")) {
    return "connecting";
  }
  if (mine.some((connection) => connection.status === "error")) return "error";
  if (mine.some((connection) => connection.status === "expired")) return "auth_required";
  if (mine.some((connection) => connection.status === "connected")) return "connected";
  return "available";
}

export const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "Connecting…",
  connected: "Connected",
  expired: "Authentication required",
  error: "Attention required",
  disconnected: "Disconnected",
};

export const STATUS_TONE: Record<ConnectionStatus, StatusTone> = {
  connecting: "amber",
  connected: "green",
  expired: "amber",
  error: "red",
  disconnected: "grey",
};

export const AUTH_LABEL: Record<ConnectionAuthType, string> = {
  none: "No authentication",
  api_key: "API key",
  oauth: "OAuth",
};

export const PERMISSION_LABEL: Record<PermissionCategory, string> = {
  read: "Read",
  search: "Search",
  create: "Create",
  update: "Update",
  delete: "Delete",
  execute: "Execute",
};

/** The read/write classification PRD §5.3 asks the details view to show. */
export function accessKind(permission: PermissionCategory): "read" | "write" {
  return isReadPermission(permission) ? "read" : "write";
}

/** "Work account" or "Ada Lovelace (ada@example.com)". */
export function accountLabel(connection: Pick<ConnectorConnection, "label" | "account">): string {
  const { account } = connection;
  const who = account.email !== undefined && account.email !== account.name
    ? `${account.name} (${account.email})`
    : account.name;
  return connection.label !== undefined && connection.label.trim().length > 0 ? `${connection.label} · ${who}` : who;
}

/**
 * The sentence to show for a failed service call. A ConnectorError's message is already
 * sanitized and written for people; anything else is an unexpected failure, and its raw text
 * is not shown (it may carry details that were never meant for the screen).
 */
export function errorMessage(error: unknown): string {
  if (isConnectorError(error)) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "ConnectorError" &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return "Something went wrong. Try again.";
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", or a date. */
export function relativeTimeShort(at: number | undefined, now: number): string {
  if (at === undefined) return "Never";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${String(hours)} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return days === 1 ? "1 day ago" : `${String(days)} days ago`;
  return new Date(at).toLocaleDateString();
}

export function formatDate(at: number | undefined): string {
  if (at === undefined) return "—";
  return new Date(at).toLocaleString();
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${String(Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

/** "Expires in 3 days", "Expired", or null when the credential does not expire. */
export function expiryLabel(expiresAt: number | undefined, now: number): string | null {
  if (expiresAt === undefined) return null;
  if (expiresAt <= now) return "Expired";
  const minutes = Math.round((expiresAt - now) / 60_000);
  if (minutes < 60) return `Expires in ${String(Math.max(1, minutes))} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Expires in ${String(hours)} h`;
  return `Expires in ${String(Math.round(hours / 24))} days`;
}

/** Client-side URL check for the add form. The service validates again (and more strictly). */
export function validateServerUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "Enter the server's URL.";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "That is not a valid URL. It should look like https://example.com/mcp.";
  }
  // Plain http is only plausible for a server on this machine during development; whether
  // local addresses are allowed at all is the service's URL policy, so it decides those.
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return "The URL must start with https://.";
  if (url.username !== "" || url.password !== "") {
    return "Remove the user name and password from the URL. Use the API key option instead.";
  }
  return null;
}

export function validateWebsite(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "Enter a web address starting with https://.";
  } catch {
    return "Enter a web address starting with https://.";
  }
  return null;
}

/** Only these icon sources are ever put in an `<img>`; anything else gets the letter avatar. */
export function safeIconUrl(icon: string | undefined): string | null {
  if (icon === undefined) return null;
  const trimmed = icon.trim();
  if (/^https:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).protocol === "https:" ? trimmed : null;
    } catch {
      return null;
    }
  }
  if (/^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i.test(trimmed)) return trimmed;
  return null;
}

/** A stable hue from an id, so a connector keeps its colour across renders and reloads. */
export function hueFor(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

/** The first letter (or two) of a name, for the avatar. */
export function initialsFor(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return "?";
  const first = Array.from(words[0]!)[0] ?? "?";
  const second = words.length > 1 ? (Array.from(words[1]!)[0] ?? "") : "";
  return (first + second).toUpperCase();
}
