/**
 * The WebSocket opening handshake (RFC 6455 §4), client side, as pure functions.
 *
 * A preview page's `new WebSocket("ws://localhost:3000/…")` is tunnelled to the guest's server
 * over a raw TCP stream, so the host writes the HTTP/1.1 upgrade request itself and checks the
 * server's `101 Switching Protocols` answer the way a browser would: the accept key must prove the
 * server read our key, no extension may appear (we offered none), and a subprotocol must be one we
 * asked for. A server that gets any of this wrong would be refused by a real browser too, and
 * accepting it here would make the preview behave differently from `localhost`.
 */

import { guestHost, headerValues, isSafeHeaderValue, isToken } from "./headers";
import type { ResponseHead } from "./parse";

/** The GUID every accept key is derived with (RFC 6455 §1.3). */
export const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export class WebSocketHandshakeError extends Error {
  override readonly name = "WebSocketHandshakeError";
  /** The server's status code when the failure is in its response; null before one arrived. */
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** base64 of 16 random bytes (24 chars). */
export function generateWebSocketKey(): string {
  return base64(crypto.getRandomValues(new Uint8Array(16)));
}

/** base64(SHA-1(key + GUID)) via crypto.subtle.digest. RFC 6455 example: key "dGhlIHNhbXBsZSBub25jZQ==" → "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=". */
export async function computeAcceptKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`${key}${WEBSOCKET_GUID}`));
  return base64(new Uint8Array(digest));
}

/**
 * Validate WebSocket constructor subprotocols: each an RFC 7230 token, no duplicates
 * (case-sensitive compare per spec). Throws SyntaxError, as `new WebSocket(url, protocols)`
 * does. Returns the list.
 */
export function validateSubprotocols(protocols: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const protocol of protocols) {
    if (!isToken(protocol)) throw new SyntaxError(`Invalid WebSocket subprotocol ${JSON.stringify(protocol)}.`);
    if (seen.has(protocol)) throw new SyntaxError(`The WebSocket subprotocol ${JSON.stringify(protocol)} is listed twice.`);
    seen.add(protocol);
  }
  return [...protocols];
}

/** Request headers the handshake writes itself; an extra header with one of these names is dropped. */
const HANDSHAKE_OWNED_HEADERS: ReadonlySet<string> = new Set([
  "host",
  "upgrade",
  "connection",
  "cookie",
  "origin",
  "content-length",
  "transfer-encoding",
]);

export interface HandshakeRequestOptions {
  port: number;
  /** origin-form target: starts with "/", no whitespace/NUL/'#' */
  target: string;
  key: string;
  protocols?: readonly string[];
  /** e.g. "http://localhost:3000"; omitted when null/undefined */
  origin?: string | null;
  cookie?: string | null;
  /**
   * extra safe headers (e.g. user-agent), filtered: reject names that are not tokens or values
   * with CR/LF/NUL (throw WebSocketHandshakeError); silently drop ones the handshake owns: host,
   * upgrade, connection, sec-websocket-*, cookie, origin, content-length, transfer-encoding
   */
  headers?: Array<[string, string]>;
}

/**
 * Bytes (latin1, like serializeRequestHead) of: `GET <target> HTTP/1.1\r\nHost: localhost:<port>\r\n
 * Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: <key>\r\nSec-WebSocket-Version: 13\r\n`
 * + `Sec-WebSocket-Protocol: a, b\r\n` when any + `Origin: ...\r\n` + `Cookie: ...\r\n` + extra
 * headers + `\r\n`. Throws WebSocketHandshakeError for an invalid target or a port outside
 * 1-65535, origin/cookie/key with CR/LF/NUL, or invalid subprotocols.
 */
export function buildHandshakeRequest(options: HandshakeRequestOptions): Uint8Array {
  const { port, target, key } = options;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WebSocketHandshakeError(`Invalid port ${String(port)}: it must be between 1 and 65535.`);
  }
  if (!target.startsWith("/") || /[\s\0]/.test(target) || target.includes("#")) {
    throw new WebSocketHandshakeError(
      `Invalid WebSocket target ${JSON.stringify(target)}: it must be a path starting with "/", with no spaces or fragment.`,
    );
  }
  if (key.length === 0 || !isSafeHeaderValue(key)) throw new WebSocketHandshakeError("Invalid Sec-WebSocket-Key.");
  let protocols: string[];
  try {
    protocols = validateSubprotocols(options.protocols ?? []);
  } catch (error) {
    // validateSubprotocols only throws SyntaxError.
    throw new WebSocketHandshakeError((error as SyntaxError).message);
  }

  let head =
    `GET ${target} HTTP/1.1\r\n` +
    `Host: ${guestHost(port)}\r\n` +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    `Sec-WebSocket-Key: ${key}\r\n` +
    "Sec-WebSocket-Version: 13\r\n";
  if (protocols.length > 0) head += `Sec-WebSocket-Protocol: ${protocols.join(", ")}\r\n`;
  if (options.origin !== null && options.origin !== undefined) {
    if (!isSafeHeaderValue(options.origin)) throw new WebSocketHandshakeError("The Origin header contains a line break.");
    head += `Origin: ${options.origin}\r\n`;
  }
  if (options.cookie !== null && options.cookie !== undefined) {
    if (!isSafeHeaderValue(options.cookie)) throw new WebSocketHandshakeError("The Cookie header contains a line break.");
    head += `Cookie: ${options.cookie}\r\n`;
  }
  for (const [name, value] of options.headers ?? []) {
    if (!isToken(name)) throw new WebSocketHandshakeError(`Invalid request header name: ${JSON.stringify(name)}`);
    if (!isSafeHeaderValue(value)) throw new WebSocketHandshakeError(`Request header ${name} contains a line break.`);
    const lower = name.toLowerCase();
    if (HANDSHAKE_OWNED_HEADERS.has(lower) || lower.startsWith("sec-websocket-")) continue;
    head += `${name}: ${value}\r\n`;
  }
  head += "\r\n";

  // Latin-1: header values are octets. Anything above U+00FF is replaced rather than mangled.
  const bytes = new Uint8Array(head.length);
  for (let i = 0; i < head.length; i += 1) {
    const code = head.charCodeAt(i);
    bytes[i] = code > 0xff ? 0x3f : code;
  }
  return bytes;
}

export interface HandshakeResult {
  /** The subprotocol the server selected, or "". */
  protocol: string;
  /** Always "": no extension is offered. */
  extensions: string;
}

/** Comma-separated list elements across every value of a header, trimmed, empties dropped. */
function listElements(values: readonly string[]): string[] {
  return values
    .flatMap((value) => value.split(","))
    .map((element) => element.trim())
    .filter((element) => element.length > 0);
}

/**
 * Validate the server's response head (ResponseHead from ./parse: lower-cased header names).
 * Throws WebSocketHandshakeError (with status set) when: status !== 101; Upgrade header missing
 * or not "websocket" (case-insensitive); Connection header has no "upgrade" token
 * (comma-separated list, case-insensitive); Sec-WebSocket-Accept missing or != computeAcceptKey(key);
 * Sec-WebSocket-Extensions present and non-empty (we offered none); Sec-WebSocket-Protocol present
 * but not one of `protocols` (or protocols was empty), or more than one value.
 * Returns {protocol: selected or "", extensions: ""}.
 */
export async function validateHandshakeResponse(
  head: ResponseHead,
  options: { key: string; protocols?: readonly string[] },
): Promise<HandshakeResult> {
  const fail = (message: string): never => {
    throw new WebSocketHandshakeError(message, head.status);
  };

  if (head.status !== 101) {
    const status = `${String(head.status)}${head.statusText.length > 0 ? ` ${head.statusText}` : ""}`;
    fail(`The server answered ${status} instead of switching to WebSocket.`);
  }

  const upgrade = listElements(headerValues(head.headers, "upgrade"));
  if (upgrade.length !== 1 || upgrade[0]?.toLowerCase() !== "websocket") {
    fail(
      upgrade.length === 0
        ? "The server's handshake response has no Upgrade header."
        : `The server's handshake response upgrades to ${JSON.stringify(upgrade.join(", "))}, not websocket.`,
    );
  }

  const connection = listElements(headerValues(head.headers, "connection")).map((token) => token.toLowerCase());
  if (!connection.includes("upgrade")) fail("The server's handshake response has no Connection: Upgrade header.");

  const accept = headerValues(head.headers, "sec-websocket-accept");
  if (accept.length === 0) fail("The server's handshake response has no Sec-WebSocket-Accept header.");
  const expected = await computeAcceptKey(options.key);
  if (accept.length !== 1 || accept[0]?.trim() !== expected) {
    fail("The server's Sec-WebSocket-Accept does not match the key that was sent.");
  }

  const extensions = listElements(headerValues(head.headers, "sec-websocket-extensions"));
  if (extensions.length > 0) {
    fail(`The server selected the WebSocket extension ${JSON.stringify(extensions.join(", "))}, which was not offered.`);
  }

  const offered = options.protocols ?? [];
  const selected = listElements(headerValues(head.headers, "sec-websocket-protocol"));
  if (selected.length > 1) fail("The server selected more than one WebSocket subprotocol.");
  const protocol = selected[0] ?? "";
  if (protocol !== "" && !offered.includes(protocol)) {
    fail(
      offered.length === 0
        ? `The server selected the subprotocol ${JSON.stringify(protocol)}, but none was requested.`
        : `The server selected the subprotocol ${JSON.stringify(protocol)}, which was not requested.`,
    );
  }

  return { protocol, extensions: "" };
}
