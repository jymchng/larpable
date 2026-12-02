/**
 * Raw TCP into the guest's loopback: the primitive the port gateway is built on (PRD 07 §3,
 * "Unkernel adapter").
 *
 * unkernel exposes `connect(port, opts)` on both the inline kernel and the worker kernel
 * (`KernelHandle.connect`, `WorkerKernel.connect`): a byte duplex to `127.0.0.1:<port>` *inside*
 * the guest, carried over vsock through the guest's kwtty. It always dials the guest's own
 * loopback — there is no host parameter — so a caller can reach a workspace service and nothing
 * else (no host services, no metadata endpoints, no SSRF by construction).
 *
 * `kernel.fetch()` is the same thing with an HTTP/1.1 client on top (`fetchOver(connect)`), which
 * refuses `101 Switching Protocols` and always sends `Connection: close`. The gateway needs
 * headers, bodies, streaming and — in Phase 2 — upgrades, so it speaks HTTP itself over this
 * socket (`src/gateway/http.ts`).
 *
 * Everything here is structural: no unkernel type leaks out, and a test can hand in an
 * in-memory duplex (`tests/gateway/fake-socket.ts`).
 */

/**
 * A connected byte stream to a guest TCP port — the shape of unkernel's `GuestSocket`.
 *
 * `readable` ends when the server shuts down its sending side; cancelling it ends the
 * connection. `writable.close()` is a half-close; `writable.abort()` resets. `close()` closes
 * both ways and resolves once the connection is gone.
 */
export interface GuestSocketLike {
  readonly port?: number;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
  readonly closed?: Promise<"closed" | "reset">;
}

export interface GuestConnectOptions {
  /** Aborts connecting. Once connected, close the socket instead. */
  signal?: AbortSignal;
  /** Budget for the guest-side TCP connect, in ms. unkernel's default is 30 s. */
  timeoutMs?: number;
}

/** Open one connection to a guest loopback port. */
export type GuestConnect = (port: number, options?: GuestConnectOptions) => Promise<GuestSocketLike>;

/** The kernel's own method, as `KernelLike` declares it (unkernel's `ConnectOptions`). */
export type KernelConnect = (
  port: number,
  opts?: { timeout?: number; signal?: AbortSignal },
) => Promise<GuestSocketLike>;

export type GuestConnectErrorCode =
  /** Not an integer in 1–65535. */
  | "invalid-port"
  /** This environment (or its kernel) has no way to open a guest TCP connection. */
  | "unsupported"
  /** Nothing listens on the port inside the guest. */
  | "connection-refused"
  | "timeout"
  | "aborted"
  /** The guest reset or aborted the connection while it was being set up. */
  | "reset"
  /** Anything else the guest reported (EREMOTE, EPROTO, …), with its message. */
  | "failed";

/** Why a guest connection could not be opened. `code` is stable; `message` is for people. */
export class GuestConnectError extends Error {
  override readonly name = "GuestConnectError";
  readonly code: GuestConnectErrorCode;
  readonly port: number | null;

  constructor(code: GuestConnectErrorCode, message: string, port: number | null = null, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.port = port;
  }
}

/** The lowest and highest TCP ports a route may name. */
export const MIN_GUEST_PORT = 1;
export const MAX_GUEST_PORT = 65_535;

/** True for an integer TCP port in 1–65535. */
export function isValidGuestPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= MIN_GUEST_PORT && port <= MAX_GUEST_PORT;
}

/** Throws `GuestConnectError("invalid-port")` unless `port` is an integer in 1–65535. */
export function assertGuestPort(port: unknown): number {
  if (!isValidGuestPort(port)) {
    throw new GuestConnectError(
      "invalid-port",
      `Port ${String(port)} is not a TCP port: it must be a whole number from ${String(MIN_GUEST_PORT)} to ${String(MAX_GUEST_PORT)}.`,
      null,
    );
  }
  return port;
}

/** unkernel's `PtyError` codes (`ECONNREFUSED`, …) onto ours. */
function codeOf(error: unknown): GuestConnectErrorCode {
  const raw =
    typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "";
  switch (raw) {
    case "ECONNREFUSED":
      return "connection-refused";
    case "ETIMEDOUT":
      return "timeout";
    case "ABORTED":
    case "ABORT_ERR":
      return "aborted";
    case "ECONNRESET":
    case "ECONNABORTED":
      return "reset";
    default:
      if (error instanceof Error && error.name === "AbortError") return "aborted";
      if (error instanceof Error && error.name === "TimeoutError") return "timeout";
      return "failed";
  }
}

/** A message that says what happened in the user's terms, not kwtty's. */
function describe(code: GuestConnectErrorCode, port: number, error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "connection-refused":
      return (
        `Nothing is listening on port ${String(port)} inside the workspace (connection refused). ` +
        "Start the server in the terminal, or check that it listens on 127.0.0.1 / 0.0.0.0 rather than an IPv6-only address."
      );
    case "timeout":
      return `The workspace did not accept a connection to port ${String(port)} in time (${detail}).`;
    case "aborted":
      return `The connection to port ${String(port)} was cancelled.`;
    case "reset":
      return `The workspace reset the connection to port ${String(port)} (${detail}).`;
    default:
      return `Could not connect to port ${String(port)} inside the workspace: ${detail}`;
  }
}

/** Any error from a kernel's `connect()` as a `GuestConnectError`. Idempotent. */
export function toGuestConnectError(error: unknown, port: number): GuestConnectError {
  if (error instanceof GuestConnectError) return error;
  const code = codeOf(error);
  return new GuestConnectError(code, describe(code, port, error), port, error);
}

/**
 * Wrap a kernel's `connect` into a `GuestConnect`: validates the port before the kernel sees it,
 * maps options, and turns every failure into a `GuestConnectError`.
 */
export function guestConnectFrom(connect: KernelConnect): GuestConnect {
  return async (port, options = {}) => {
    assertGuestPort(port);
    if (options.signal?.aborted === true) {
      throw new GuestConnectError("aborted", `The connection to port ${String(port)} was cancelled.`, port);
    }
    try {
      return await connect(port, {
        ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (error) {
      throw toGuestConnectError(error, port);
    }
  };
}

/** The `GuestConnect` of an environment that has none: every call says so. */
export function unsupportedGuestConnect(reason: string): GuestConnect {
  return async (port) => {
    assertGuestPort(port);
    throw new GuestConnectError("unsupported", reason, port);
  };
}
