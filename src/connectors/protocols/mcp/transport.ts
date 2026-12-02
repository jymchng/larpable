/**
 * The MCP Streamable HTTP transport, bound to one connection's fetch (PRD 05 §8.1, §12.4, §18).
 *
 * Only Streamable HTTP is used. There is no fallback to SSE or WebSocket: a server that does
 * not speak Streamable HTTP is reported as such (`CONNECTION_FAILED`), never silently retried
 * over another transport.
 *
 * Every request goes through the {@link ConnectionFetch} the vault handed us, so the SDK never
 * sees a credential and the vault's URL policy, redirect checks, timeouts and size limits apply
 * to MCP traffic exactly as to anything else.
 *
 * The optional standalone GET stream (server-initiated messages) is not opened: the fetch
 * adapter answers it locally with 405, which the spec defines as "this server has no GET
 * stream". Larpable does not handle server-to-client requests (sampling, elicitation) or list
 * change notifications yet, and an unbounded stream would otherwise sit inside the vault's
 * timeout and response-size limits. Responses to requests still arrive on their POST (JSON or
 * SSE), so nothing the client uses is lost.
 */

import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

import {
  ConnectorError,
  DEFAULT_ERROR_MESSAGES,
  codeForStatus,
  isAbortError,
  isTimeoutError,
  normalizeError,
  parseRetryAfter,
  recoveryFor,
} from "@/connectors/core/errors";
import type { ConnectionFetch, ConnectorErrorCode } from "@/connectors/core/types";

import { cleanUntrustedText } from "./schemas";

export interface McpTransportOptions {
  serverUrl: string;
  fetch: ConnectionFetch;
  /** Per-request budget; the vault is given a little more so the protocol timeout fires first. */
  requestTimeoutMs: number;
  now?: () => number;
}

/** What the fetch adapter remembers about the last response, for error mapping. */
export interface TransportObservations {
  /** `Retry-After` of the last 429, in ms. */
  retryAfterMs?: number;
}

export interface McpTransportHandle {
  transport: StreamableHTTPClientTransport;
  observations: TransportObservations;
}

/** Margin added to the vault's timeout so the SDK's own request timeout reports first. */
const VAULT_TIMEOUT_MARGIN_MS = 5_000;

/** Validate the server URL: absolute http(s) only. The vault enforces the network policy. */
export function parseServerUrl(serverUrl: string): URL {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    throw new ConnectorError("CONNECTION_FAILED", "The MCP server URL is not a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConnectorError("CONNECTION_FAILED", "The MCP server URL must use https.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConnectorError("CONNECTION_FAILED", "The MCP server URL must not contain a user name or password.");
  }
  return url;
}

/** Build a Streamable HTTP transport whose every request goes through the connection's fetch. */
export function createMcpTransport(options: McpTransportOptions): McpTransportHandle {
  const url = parseServerUrl(options.serverUrl);
  const now = options.now ?? Date.now;
  const observations: TransportObservations = {};
  const fetchAdapter = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") {
      // See the module comment: no standalone server-to-client stream.
      return new Response(null, { status: 405, statusText: "Method Not Allowed" });
    }
    const response = await options.fetch(typeof input === "string" ? input : input.href, {
      ...init,
      timeoutMs: options.requestTimeoutMs + VAULT_TIMEOUT_MARGIN_MS,
    });
    if (response.status === 429) {
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), now());
      if (retryAfterMs === undefined) delete observations.retryAfterMs;
      else observations.retryAfterMs = retryAfterMs;
    }
    return response;
  };
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: fetchAdapter,
    // Only reached for interrupted POST SSE streams; keep it short.
    reconnectionOptions: {
      initialReconnectionDelay: 500,
      maxReconnectionDelay: 2_000,
      reconnectionDelayGrowFactor: 2,
      maxRetries: 1,
    },
  });
  return { transport, observations };
}

// ---------------------------------------------------------------------------------------------
// Error mapping
// ---------------------------------------------------------------------------------------------

export interface MapErrorContext {
  /** `connect`: during initialize. `request`: an established session. */
  phase: "connect" | "request";
  signal?: AbortSignal;
  observations?: TransportObservations;
}

const NOT_STREAMABLE_HTTP =
  "This URL is not a Streamable HTTP MCP endpoint. Check the server URL (it often ends in /mcp).";

function make(code: ConnectorErrorCode, message: string | undefined, details: string | undefined, extra: { status?: number; retryAfterMs?: number } = {}): ConnectorError {
  const recovery = recoveryFor(code, undefined, extra.retryAfterMs);
  return new ConnectorError(code, message, {
    ...(details === undefined ? {} : { details }),
    ...(recovery === undefined ? {} : { recovery }),
    ...(extra.status === undefined ? {} : { status: extra.status }),
    ...(extra.retryAfterMs === undefined ? {} : { retryAfterMs: extra.retryAfterMs }),
  });
}

/** True when the SDK reported an HTTP 404 for an established session (expired/unknown session). */
export function isSessionNotFound(error: unknown): boolean {
  return error instanceof StreamableHTTPError && error.code === 404;
}

/**
 * Turn anything the SDK, the transport or the vault threw into a {@link ConnectorError}.
 *
 * Abort wins over everything: the SDK reports an aborted request as a `RequestTimeout`
 * McpError, so the caller's signal is checked first.
 */
export function mapMcpError(error: unknown, context: MapErrorContext): ConnectorError {
  if (context.signal?.aborted === true || isAbortError(error)) return make("CANCELLED", undefined, undefined);
  if (error instanceof ConnectorError) return error;
  if (isTimeoutError(error)) return make("TIMEOUT", undefined, undefined);
  const rawMessage = error instanceof Error ? error.message : typeof error === "string" ? error : "Unknown error";
  const details = cleanUntrustedText(rawMessage, 300);

  if (error instanceof UnauthorizedError) {
    return make("AUTH_REQUIRED", "The MCP server requires authorization.", details, { status: 401 });
  }

  if (error instanceof StreamableHTTPError) {
    const status = error.code;
    if (status === undefined || status < 0) {
      // A 2xx answer that is neither JSON nor SSE: an HTML page, a proxy, a different API.
      return context.phase === "connect"
        ? make("CONNECTION_FAILED", NOT_STREAMABLE_HTTP, details)
        : make("INVALID_RESPONSE", undefined, details);
    }
    if (status === 401) return make("AUTH_REQUIRED", "The MCP server requires authorization.", details, { status });
    if (status === 403) return make("PERMISSION_DENIED", "The MCP server refused the request (HTTP 403).", details, { status });
    if (status === 404 || status === 405) {
      return context.phase === "connect"
        ? make("CONNECTION_FAILED", NOT_STREAMABLE_HTTP, details, { status })
        : make("CONNECTION_FAILED", "The MCP session ended. Reconnect and try again.", details, { status });
    }
    if (status === 429) {
      const retryAfterMs = context.observations?.retryAfterMs;
      const message =
        retryAfterMs === undefined
          ? DEFAULT_ERROR_MESSAGES.RATE_LIMITED
          : `The service is rate limiting requests. Try again in ${String(Math.ceil(retryAfterMs / 1000))} s.`;
      return make("RATE_LIMITED", message, details, { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
    }
    if (status >= 500) {
      return make("SERVER_ERROR", `The MCP server returned an error (HTTP ${String(status)}).`, details, { status });
    }
    if (context.phase === "connect" && status >= 400) {
      return make("CONNECTION_FAILED", `The MCP server rejected the connection (HTTP ${String(status)}).`, details, { status });
    }
    const code = codeForStatus(status);
    return make(code, undefined, details, { status });
  }

  if (error instanceof McpError) {
    // The server's own message, cleaned, is the useful part ("Tool x not found", "Invalid arguments: …").
    const serverMessage = cleanUntrustedText(rawMessage.replace(/^MCP error -?\d+:\s*/, ""), 300);
    switch (error.code) {
      case ErrorCode.InvalidParams:
        return make("INVALID_ARGUMENTS", `The MCP server rejected the arguments: ${serverMessage}`, details);
      case ErrorCode.MethodNotFound:
        return make("CAPABILITY_NOT_FOUND", "The MCP server does not support this operation.", details);
      case ErrorCode.RequestTimeout:
        return make("TIMEOUT", "The MCP server did not respond in time.", details);
      case ErrorCode.ConnectionClosed:
        return make("CONNECTION_FAILED", "The connection to the MCP server was closed.", details);
      case ErrorCode.ParseError:
      case ErrorCode.InvalidRequest:
        return make("INVALID_RESPONSE", `The MCP server could not process the request: ${serverMessage}`, details);
      default:
        return make("SERVER_ERROR", `The MCP server reported an error: ${serverMessage}`, details);
    }
  }

  if (/protocol version is not supported/i.test(rawMessage)) {
    return make("CONNECTION_FAILED", "The MCP server uses a protocol version Larpable does not support.", details);
  }
  if (error instanceof SyntaxError || (error instanceof Error && /zod/i.test(error.name))) {
    return context.phase === "connect"
      ? make("CONNECTION_FAILED", NOT_STREAMABLE_HTTP, details)
      : make("INVALID_RESPONSE", undefined, details);
  }
  if (error instanceof TypeError && /fetch|network|load failed|cors/i.test(error.message)) {
    return normalizeError(error);
  }
  return make(context.phase === "connect" ? "CONNECTION_FAILED" : "SERVER_ERROR", undefined, details);
}
