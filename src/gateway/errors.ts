/**
 * The gateway's failures, each with a stable `code` and a sentence a person can act on.
 *
 * The browser pane maps codes to states (PRD 07 §16: "Connection refused", "Port unavailable",
 * …), so a code is part of the contract; a message is not.
 */

import { GuestConnectError, type GuestConnectErrorCode } from "../env/guest-connect";

export type GatewayErrorCode =
  | GuestConnectErrorCode
  /** The request itself cannot be sent (bad method, header injection, bad target). */
  | "invalid-request"
  /** A limit was exceeded: request body, response head. */
  | "too-large"
  /** The guest's server answered with something that is not HTTP/1.x. */
  | "malformed-response"
  /** The guest closed the connection before the response (or its body) was complete. */
  | "connection-closed"
  /** `101 Switching Protocols`: WebSocket tunnelling is not part of the HTTP path. */
  | "upgrade-not-supported"
  /** A WebSocket upgrade the server refused or answered wrongly (not 101, a bad accept key, …). */
  | "handshake-failed";

export class GatewayError extends Error {
  override readonly name = "GatewayError";
  readonly code: GatewayErrorCode;

  constructor(code: GatewayErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
  }
}

/** Any failure as a `GatewayError`; a `GuestConnectError` keeps its code and message. */
export function toGatewayError(error: unknown, fallback: GatewayErrorCode = "failed"): GatewayError {
  if (error instanceof GatewayError) return error;
  if (error instanceof GuestConnectError) return new GatewayError(error.code, error.message, error);
  if (error instanceof Error && error.name === "AbortError") {
    return new GatewayError("aborted", "The request was cancelled.", error);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new GatewayError(fallback, message, error);
}

/** The HTTP status the browser should see for a gateway failure. */
export function statusForGatewayError(code: GatewayErrorCode): number {
  switch (code) {
    case "invalid-port":
    case "invalid-request":
      return 400;
    case "too-large":
      return 413;
    case "timeout":
      return 504;
    case "unsupported":
      return 501;
    case "connection-refused":
      return 502;
    default:
      return 502;
  }
}
