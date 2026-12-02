/**
 * Typed connector errors (PRD 05 §18).
 *
 * Every failure that leaves the connector subsystem is a {@link ConnectorError}: a stable code,
 * a sentence a person can read, an optional recovery action, and diagnostic detail that has
 * already been sanitized. `normalizeError` is the single funnel that turns anything thrown —
 * an HTTP response, a DOMException, an MCP error, a string — into one, so no stack trace,
 * header or token can reach the user or the model by way of an unexpected exception.
 */

import type { ConnectorErrorCode, RecoveryAction } from "./types";

export const DEFAULT_ERROR_MESSAGES: Record<ConnectorErrorCode, string> = {
  AUTH_REQUIRED: "This app needs to be connected before it can be used.",
  AUTH_EXPIRED: "The connection's authorization has expired. Reconnect to continue.",
  AUTH_REVOKED: "The authorization was revoked by the provider. Reconnect to continue.",
  PERMISSION_DENIED: "This operation is not permitted by the current connector permissions.",
  CONNECTION_FAILED: "The service could not be reached.",
  CAPABILITY_NOT_FOUND: "This connector does not offer that operation.",
  INVALID_ARGUMENTS: "The operation was called with invalid arguments.",
  RATE_LIMITED: "The service is rate limiting requests. Try again later.",
  TIMEOUT: "The service did not respond in time.",
  SERVER_ERROR: "The service returned an error.",
  INVALID_RESPONSE: "The service returned a response that could not be understood.",
  CANCELLED: "The operation was cancelled.",
};

export interface ConnectorErrorOptions {
  recovery?: RecoveryAction;
  /** Sanitized before it is stored. */
  details?: string;
  /** For RATE_LIMITED: how long the provider asked us to wait. */
  retryAfterMs?: number;
  /** HTTP status, when there was one. */
  status?: number;
}

export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode;
  readonly recovery: RecoveryAction | undefined;
  readonly details: string | undefined;
  readonly retryAfterMs: number | undefined;
  readonly status: number | undefined;

  constructor(code: ConnectorErrorCode, message?: string, options: ConnectorErrorOptions = {}) {
    super(sanitizeText(message ?? DEFAULT_ERROR_MESSAGES[code]));
    this.name = "ConnectorError";
    this.code = code;
    this.recovery = options.recovery;
    this.details = options.details === undefined ? undefined : sanitizeText(options.details);
    this.retryAfterMs = options.retryAfterMs;
    this.status = options.status;
  }

  /** A plain, serializable view. Contains no stack. */
  toJSON(): { code: ConnectorErrorCode; message: string; recovery?: RecoveryAction; details?: string } {
    return {
      code: this.code,
      message: this.message,
      ...(this.recovery === undefined ? {} : { recovery: this.recovery }),
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

export function isConnectorError(value: unknown): value is ConnectorError {
  return value instanceof ConnectorError;
}

const MAX_DIAGNOSTIC_LENGTH = 500;

/**
 * Patterns that look like credentials. Applied to every message and diagnostic, in addition to
 * the exact-value redaction the vault and the agent loop do with known secrets.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(bearer|token|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(authorization|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password)\s*[:=]\s*["']?[^\s"',;]{4,}/gi,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  /\bya29\.[A-Za-z0-9._-]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /([?&](?:access_token|token|code|key|api_key|client_secret|refresh_token)=)[^&\s#]+/gi,
];

/**
 * Remove anything credential-shaped and any stack trace, and bound the length.
 *
 * Deliberately aggressive: a diagnostic that lost a harmless word is better than one that kept
 * a token.
 */
export function sanitizeText(text: string, extraSecrets: readonly string[] = []): string {
  let result = text;
  for (const secret of extraSecrets) {
    if (secret.length >= 4) result = result.split(secret).join("[redacted]");
  }
  // Stack frames: "    at fn (file:1:2)".
  result = result
    .split(/\r?\n/)
    .filter((line) => !/^\s+at\s/.test(line))
    .join("\n");
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (match: string, prefix?: string) =>
      typeof prefix === "string" && prefix.startsWith("?") || typeof prefix === "string" && prefix.startsWith("&")
        ? `${prefix}[redacted]`
        : redactMatch(match),
    );
  }
  if (result.length > MAX_DIAGNOSTIC_LENGTH) result = `${result.slice(0, MAX_DIAGNOSTIC_LENGTH)}…`;
  return result.trim();
}

function redactMatch(match: string): string {
  const keyed = /^([A-Za-z_-]+\s*[:=]\s*["']?)/.exec(match);
  if (keyed?.[1] !== undefined) return `${keyed[1]}[redacted]`;
  const scheme = /^(bearer|token|basic)\s+/i.exec(match);
  if (scheme?.[0] !== undefined) return `${scheme[0]}[redacted]`;
  return "[redacted]";
}

/** Map an HTTP status to an error code. */
export function codeForStatus(status: number): ConnectorErrorCode {
  if (status === 401) return "AUTH_EXPIRED";
  if (status === 403) return "PERMISSION_DENIED";
  if (status === 404) return "CAPABILITY_NOT_FOUND";
  if (status === 408 || status === 504) return "TIMEOUT";
  if (status === 422 || status === 400) return "INVALID_ARGUMENTS";
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500) return "SERVER_ERROR";
  return "INVALID_RESPONSE";
}

/** Parse `Retry-After` (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - now);
  return undefined;
}

/**
 * Build a ConnectorError from a non-OK HTTP response. Reads at most a little of the body for
 * the diagnostic, and never copies response headers.
 */
export async function errorFromResponse(
  response: Response,
  connectionId?: string,
  now: number = Date.now(),
): Promise<ConnectorError> {
  const code = codeForStatus(response.status);
  let detail = "";
  try {
    detail = (await response.text()).slice(0, 300);
  } catch {
    // Body unavailable; the status is enough.
  }
  const retryAfterMs = code === "RATE_LIMITED" ? parseRetryAfter(response.headers.get("retry-after"), now) : undefined;
  return new ConnectorError(code, messageFor(code, response.status, retryAfterMs), {
    details: `HTTP ${String(response.status)}${detail === "" ? "" : `: ${detail}`}`,
    status: response.status,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(recoveryFor(code, connectionId, retryAfterMs) === undefined
      ? {}
      : { recovery: recoveryFor(code, connectionId, retryAfterMs) as RecoveryAction }),
  });
}

function messageFor(code: ConnectorErrorCode, status: number, retryAfterMs?: number): string {
  if (code === "RATE_LIMITED" && retryAfterMs !== undefined) {
    return `The service is rate limiting requests. Try again in ${String(Math.ceil(retryAfterMs / 1000))} s.`;
  }
  if (code === "SERVER_ERROR") return `The service returned an error (HTTP ${String(status)}).`;
  return DEFAULT_ERROR_MESSAGES[code];
}

/** The default recovery for a code (PRD §18's table). */
export function recoveryFor(
  code: ConnectorErrorCode,
  connectionId?: string,
  retryAfterMs?: number,
): RecoveryAction | undefined {
  switch (code) {
    case "AUTH_REQUIRED":
    case "AUTH_EXPIRED":
      return connectionId === undefined ? undefined : { kind: "reauthenticate", connectionId };
    case "AUTH_REVOKED":
      return connectionId === undefined ? undefined : { kind: "reconnect", connectionId };
    case "RATE_LIMITED":
      return retryAfterMs === undefined ? { kind: "retry" } : { kind: "retry", afterMs: retryAfterMs };
    case "CONNECTION_FAILED":
    case "TIMEOUT":
    case "SERVER_ERROR":
      return { kind: "retry" };
    case "INVALID_ARGUMENTS":
      return { kind: "fix-arguments" };
    default:
      return undefined;
  }
}

/**
 * Turn anything thrown into a ConnectorError. The single funnel for unexpected failures.
 */
export function normalizeError(error: unknown, fallback: ConnectorErrorCode = "SERVER_ERROR"): ConnectorError {
  if (error instanceof ConnectorError) return error;
  if (isAbortError(error)) return new ConnectorError("CANCELLED");
  if (isTimeoutError(error)) return new ConnectorError("TIMEOUT", undefined, { recovery: { kind: "retry" } });
  if (error instanceof TypeError && /fetch|network|load failed|cors/i.test(error.message)) {
    return new ConnectorError(
      "CONNECTION_FAILED",
      "The service could not be reached. It may be offline, or it may not allow requests from a browser (CORS).",
      { details: error.message, recovery: { kind: "retry" } },
    );
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "Unknown error";
  return new ConnectorError(fallback, undefined, { details: message });
}

export function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export function isTimeoutError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "TimeoutError") ||
    (error instanceof Error && error.name === "TimeoutError")
  );
}

/** One sentence for the model, including what to do next. */
export function describeForModel(error: ConnectorError): string {
  const recovery = error.recovery;
  const next =
    recovery === undefined
      ? ""
      : recovery.kind === "reauthenticate" || recovery.kind === "reconnect"
        ? " Ask the user to reconnect this app in Connectors; do not retry until they have."
        : recovery.kind === "retry"
          ? recovery.afterMs === undefined
            ? " You may retry once."
            : ` Wait at least ${String(Math.ceil(recovery.afterMs / 1000))} s before retrying.`
          : recovery.kind === "update-permissions"
            ? " The user has disabled this operation; tell them, and do not try to work around it."
            : recovery.kind === "fix-arguments"
              ? " Correct the arguments and call it again."
              : "";
  return `[${error.code}] ${error.message}${next}`;
}
