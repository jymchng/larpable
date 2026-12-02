/**
 * A WebSocket client over one guest TCP socket (PRD 07 §5.3): the gateway's end of a preview
 * frame's `new WebSocket("ws://localhost:5173/")`.
 *
 * The browser cannot open a WebSocket into the machine — the guest has no inbound network — but
 * `connect(port)` gives a raw byte stream to the guest's loopback, so the page speaks RFC 6455
 * itself: the HTTP/1.1 upgrade (`websocket-handshake.ts`), framing (`websocket-frames.ts`), and
 * the connection's lifecycle here:
 *
 * - **open**: connect, send the upgrade, validate `101` + `Sec-WebSocket-Accept` within
 *   `handshakeTimeoutMs`; bytes the server sent right after its head (an immediate "hello") are
 *   kept for `start()`;
 * - **messages**: whole messages are handed to `onMessage` one at a time, and the next socket read
 *   waits for the handler's promise — so a slow consumer (the frame) slows the guest through
 *   vsock credit instead of filling memory (backpressure);
 * - **control frames**: ping → pong automatically; a keep-alive ping after `pingIntervalMs` of
 *   silence, and the connection is failed (1006) when the server stays silent `pingTimeoutMs`
 *   longer — a dead server must not hold a socket forever (PRD §15 "prevent unbounded streaming
 *   connections" without an idle limit that would kill a quiet HMR socket);
 * - **close**: the closing handshake both ways, with the server's code and reason reported, a
 *   `closeTimeoutMs` budget for the server's answer, and 1006 for a connection that just ends;
 * - **failures**: a protocol violation sends the close code the RFC prescribes (1002, 1007,
 *   1009) and ends the connection, reporting that code.
 *
 * Messages are never fragmented on send (one frame per message, which every server accepts), and
 * no extensions are offered — `permessage-deflate` would cost a deflate implementation here for
 * loopback traffic that is not bandwidth-bound.
 */

import type { GuestConnect, GuestSocketLike } from "../env/guest-connect";
import { assertGuestPort } from "../env/guest-connect";
import { GatewayError, toGatewayError } from "./errors";
import { headerValues } from "./headers";
import { ResponseHeadParser, type ResponseHead } from "./parse";
import {
  CLOSE,
  MessageReader,
  OPCODE,
  WebSocketProtocolError,
  encodeClientFrame,
  encodeClosePayload,
  isValidCloseCode,
} from "./websocket-frames";
import {
  WebSocketHandshakeError,
  buildHandshakeRequest,
  generateWebSocketKey,
  validateHandshakeResponse,
  validateSubprotocols,
} from "./websocket-handshake";

export interface GuestWebSocketLimits {
  /** Connect + upgrade budget. Default 30 s (a cold dev server compiles on its first request). */
  handshakeTimeoutMs: number;
  /** Largest response head. Default 64 KiB. */
  maxHeaderBytes: number;
  /** Largest message either way. Default 16 MiB; larger incoming ones close with 1009. */
  maxMessageBytes: number;
  /** How long `close()` waits for the server's close frame. Default 5 s. */
  closeTimeoutMs: number;
  /** Silence before a keep-alive ping. Default 30 s; 0 disables keep-alive. */
  pingIntervalMs: number;
  /** Further silence after that ping before the connection is failed. Default 30 s. */
  pingTimeoutMs: number;
}

export const DEFAULT_GUEST_WEBSOCKET_LIMITS: Readonly<GuestWebSocketLimits> = {
  handshakeTimeoutMs: 30_000,
  maxHeaderBytes: 64 * 1024,
  maxMessageBytes: 16 * 1024 * 1024,
  closeTimeoutMs: 5_000,
  pingIntervalMs: 30_000,
  pingTimeoutMs: 30_000,
};

export interface GuestWebSocketOptions {
  port: number;
  /** Origin-form target: path and query. */
  target: string;
  protocols?: readonly string[];
  /** The `Origin` the guest sees, e.g. `http://localhost:3000`. */
  origin?: string | null;
  /** From the gateway's per-port jar; never the Larpable origin's own cookies. */
  cookie?: string | null;
  headers?: Array<[string, string]>;
  /** Aborts the handshake; once open, aborting ends the connection (1006). */
  signal?: AbortSignal;
  limits?: Partial<GuestWebSocketLimits>;
}

export interface GuestWebSocketCloseEvent {
  code: number;
  reason: string;
  wasClean: boolean;
}

export interface GuestWebSocketHandlers {
  /** One whole message. The next read waits for a returned promise (backpressure). */
  onMessage(data: string | Uint8Array): void | Promise<void>;
  /** Exactly once, when the connection is gone. */
  onClose(event: GuestWebSocketCloseEvent): void;
}

export type GuestWebSocketState = "open" | "closing" | "closed";

export interface GuestWebSocket {
  readonly protocol: string;
  readonly extensions: string;
  /** `Set-Cookie` values from the `101` answer, for the caller's jar. */
  readonly setCookies: readonly string[];
  readonly state: GuestWebSocketState;
  /** Bytes queued for the socket but not yet written. */
  readonly bufferedAmount: number;
  /** Begin delivering messages. Call once, after wiring up whatever forwards them. */
  start(handlers: GuestWebSocketHandlers): void;
  /** Resolves once the frame is written to the guest; rejects when the connection is not open. */
  send(data: string | Uint8Array): Promise<void>;
  /** Start the closing handshake (default 1000). */
  close(code?: number, reason?: string): void;
  /** End the connection now, reporting `code` (default 1006) as not clean. */
  abort(code?: number, reason?: string): void;
}

const encoder = new TextEncoder();

/** A reason cut to the 123 bytes a close frame allows, on a character boundary. */
export function truncateCloseReason(reason: string): string {
  if (encoder.encode(reason).length <= 123) return reason;
  let out = "";
  for (const char of reason) {
    if (encoder.encode(out + char).length > 123) break;
    out += char;
  }
  return out;
}

/**
 * Open a WebSocket to `ws://localhost:<port><target>` inside the guest.
 *
 * Resolves once the server accepted the upgrade. Rejects with a `GatewayError`: the connect codes
 * (`connection-refused`, `timeout`, `aborted`, …), `invalid-request` (bad target, protocols or
 * headers), `handshake-failed` (not `101`, a wrong accept key, an unoffered subprotocol or
 * extension), `too-large`, `malformed-response`, `connection-closed`.
 */
export async function openGuestWebSocket(connect: GuestConnect, options: GuestWebSocketOptions): Promise<GuestWebSocket> {
  const limits: GuestWebSocketLimits = { ...DEFAULT_GUEST_WEBSOCKET_LIMITS, ...options.limits };
  const signal = options.signal;
  let request: Uint8Array;
  let protocols: string[];
  const key = generateWebSocketKey();
  try {
    assertGuestPort(options.port);
    protocols = validateSubprotocols(options.protocols ?? []);
    request = buildHandshakeRequest({
      port: options.port,
      target: options.target,
      key,
      protocols,
      origin: options.origin ?? null,
      cookie: options.cookie ?? null,
      ...(options.headers === undefined ? {} : { headers: options.headers }),
    });
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError(
      error instanceof Error && error.name === "GuestConnectError" ? "invalid-port" : "invalid-request",
      error instanceof Error ? error.message : String(error),
      error,
    );
  }
  if (signal?.aborted === true) throw new GatewayError("aborted", "The WebSocket was cancelled before it connected.");

  const lifetime = new AbortController();
  let failure: GatewayError | null = null;
  let socket: GuestSocketLike | null = null;
  const fail = (error: GatewayError) => {
    failure ??= error;
    if (!lifetime.signal.aborted) lifetime.abort(error);
    if (socket !== null) void socket.close().catch(() => undefined);
  };
  const onAbort = () => fail(new GatewayError("aborted", "The WebSocket was cancelled before it connected."));
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    fail(
      new GatewayError(
        "timeout",
        `The server on port ${String(options.port)} did not accept the WebSocket within ${String(Math.round(limits.handshakeTimeoutMs / 1000))} s.`,
      ),
    );
  }, limits.handshakeTimeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  };
  const raced = <T>(promise: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (lifetime.signal.aborted) {
        reject(failure);
        return;
      }
      const onFail = () => reject(failure);
      lifetime.signal.addEventListener("abort", onFail, { once: true });
      promise.then(
        (value) => {
          lifetime.signal.removeEventListener("abort", onFail);
          resolve(value);
        },
        (error: unknown) => {
          lifetime.signal.removeEventListener("abort", onFail);
          reject(error);
        },
      );
    });

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  try {
    const pending = connect(options.port, { signal: lifetime.signal, timeoutMs: limits.handshakeTimeoutMs });
    pending.then(
      (late) => {
        if (lifetime.signal.aborted && socket === null) void late.close().catch(() => undefined);
      },
      () => undefined,
    );
    socket = await raced(pending);
    if (lifetime.signal.aborted) throw failure;
    writer = socket.writable.getWriter();
    reader = socket.readable.getReader();
    await raced(writer.write(request));

    const parser = new ResponseHeadParser(limits.maxHeaderBytes);
    let parsed: { head: ResponseHead; rest: Uint8Array } | null = null;
    while (parsed === null) {
      const next = await raced(reader.read());
      if (next.done) {
        throw new GatewayError(
          "connection-closed",
          `The server on port ${String(options.port)} closed the connection instead of accepting the WebSocket.`,
        );
      }
      let rest: Uint8Array = next.value;
      for (;;) {
        const result = parser.push(rest);
        if (result === null) break;
        // Interim answers (100 Continue, 103 Early Hints) before the 101 are skipped.
        if (result.head.status !== 101 && result.head.status < 200) {
          rest = result.rest;
          if (rest.length === 0) break;
          continue;
        }
        parsed = result;
        break;
      }
    }
    let accepted: { protocol: string; extensions: string };
    try {
      accepted = await validateHandshakeResponse(parsed.head, { key, protocols });
    } catch (error) {
      if (error instanceof WebSocketHandshakeError) throw new GatewayError("handshake-failed", error.message, error);
      throw error;
    }
    cleanup();
    if (lifetime.signal.aborted) throw failure;
    return new Connection({
      socket,
      reader,
      writer,
      initial: parsed.rest.slice(),
      limits,
      protocol: accepted.protocol,
      extensions: accepted.extensions,
      setCookies: headerValues(parsed.head.headers, "set-cookie"),
      port: options.port,
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    cleanup();
    const reason = failure ?? toGatewayError(error);
    fail(reason);
    void reader?.cancel(reason).catch(() => undefined);
    void writer?.abort(reason).catch(() => undefined);
    throw reason;
  }
}

interface ConnectionInit {
  socket: GuestSocketLike;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  initial: Uint8Array;
  limits: GuestWebSocketLimits;
  protocol: string;
  extensions: string;
  setCookies: string[];
  port: number;
  signal?: AbortSignal;
}

class Connection implements GuestWebSocket {
  readonly protocol: string;
  readonly extensions: string;
  readonly setCookies: readonly string[];
  #state: GuestWebSocketState = "open";
  #buffered = 0;
  readonly #init: ConnectionInit;
  readonly #messages: MessageReader;
  #handlers: GuestWebSocketHandlers | null = null;
  #started = false;
  #writes: Promise<void> = Promise.resolve();
  #closeSent = false;
  #received: { code: number; reason: string } | null = null;
  #closeTimer: ReturnType<typeof setTimeout> | null = null;
  #keepAlive: ReturnType<typeof setTimeout> | null = null;
  #lastHeard = Date.now();
  #pingSentAt: number | null = null;
  #final: GuestWebSocketCloseEvent | null = null;
  #reported = false;
  readonly #onAbort = () => this.abort(CLOSE.abnormal, "The connection was cancelled.");

  constructor(init: ConnectionInit) {
    this.#init = init;
    this.protocol = init.protocol;
    this.extensions = init.extensions;
    this.setCookies = init.setCookies;
    this.#messages = new MessageReader({ maxMessageBytes: init.limits.maxMessageBytes });
    init.signal?.addEventListener("abort", this.#onAbort, { once: true });
  }

  get state(): GuestWebSocketState {
    return this.#state;
  }

  get bufferedAmount(): number {
    return this.#buffered;
  }

  start(handlers: GuestWebSocketHandlers): void {
    if (this.#started) throw new Error("start() was already called.");
    this.#started = true;
    this.#handlers = handlers;
    if (this.#final !== null) {
      this.#report();
      return;
    }
    this.#armKeepAlive();
    void this.#readLoop();
  }

  send(data: string | Uint8Array): Promise<void> {
    if (this.#state !== "open") {
      return Promise.reject(new GatewayError("connection-closed", "The WebSocket is not open."));
    }
    const payload = typeof data === "string" ? encoder.encode(data) : data;
    if (payload.length > this.#init.limits.maxMessageBytes) {
      this.#failWith(CLOSE.tooBig, `A message of ${String(payload.length)} bytes is larger than the ${String(this.#init.limits.maxMessageBytes)}-byte limit.`);
      return Promise.reject(new GatewayError("too-large", "The message is larger than the WebSocket limit."));
    }
    return this.#write(encodeClientFrame(typeof data === "string" ? OPCODE.text : OPCODE.binary, payload));
  }

  close(code: number = CLOSE.normal, reason = ""): void {
    if (this.#state !== "open") return;
    this.#state = "closing";
    const safeCode = isValidCloseCode(code) ? code : CLOSE.normal;
    this.#sendClose(safeCode, truncateCloseReason(reason));
    this.#closeTimer = setTimeout(() => {
      this.#finish({ code: CLOSE.abnormal, reason: "", wasClean: false });
    }, this.#init.limits.closeTimeoutMs);
  }

  abort(code: number = CLOSE.abnormal, reason = ""): void {
    this.#finish({ code, reason, wasClean: false });
  }

  #write(bytes: Uint8Array): Promise<void> {
    this.#buffered += bytes.length;
    const written = this.#writes.then(async () => {
      try {
        if (this.#state === "closed") throw new GatewayError("connection-closed", "The WebSocket closed before the message was sent.");
        await this.#init.writer.write(bytes);
      } finally {
        this.#buffered -= bytes.length;
      }
    });
    this.#writes = written.catch(() => undefined);
    written.catch((error: unknown) => {
      if (this.#state !== "closed") {
        this.#finish({ code: CLOSE.abnormal, reason: error instanceof Error ? truncateCloseReason(error.message) : "", wasClean: false });
      }
    });
    return written;
  }

  #sendClose(code: number | undefined, reason: string): void {
    if (this.#closeSent) return;
    this.#closeSent = true;
    let payload: Uint8Array;
    try {
      payload = encodeClosePayload(code, reason);
    } catch {
      payload = encodeClosePayload(code);
    }
    void this.#write(encodeClientFrame(OPCODE.close, payload)).catch(() => undefined);
  }

  /** Fail the connection (RFC 6455 §7.1.7): send `code`, end the socket, report `code`. */
  #failWith(code: number, reason: string): void {
    if (this.#state === "closed") return;
    this.#sendClose(code, truncateCloseReason(reason));
    // Let the close frame reach the writer before the socket goes.
    void this.#writes.then(() => this.#finish({ code, reason: truncateCloseReason(reason), wasClean: false }));
    this.#state = "closing";
  }

  #armKeepAlive(): void {
    const { pingIntervalMs, pingTimeoutMs } = this.#init.limits;
    if (pingIntervalMs <= 0) return;
    const check = () => {
      this.#keepAlive = null;
      if (this.#state === "closed") return;
      const now = Date.now();
      if (this.#pingSentAt !== null && this.#lastHeard < this.#pingSentAt) {
        if (now - this.#pingSentAt >= pingTimeoutMs) {
          this.abort(CLOSE.abnormal, `The server on port ${String(this.#init.port)} stopped answering.`);
          return;
        }
      } else if (now - this.#lastHeard >= pingIntervalMs && this.#state === "open") {
        this.#pingSentAt = now;
        void this.#write(encodeClientFrame(OPCODE.ping, new Uint8Array(0))).catch(() => undefined);
      }
      this.#keepAlive = setTimeout(check, Math.max(50, Math.min(pingIntervalMs, pingTimeoutMs) / 2));
    };
    this.#keepAlive = setTimeout(check, Math.max(50, Math.min(pingIntervalMs, pingTimeoutMs) / 2));
  }

  async #readLoop(): Promise<void> {
    let pending: Uint8Array | null = this.#init.initial.length > 0 ? this.#init.initial : null;
    for (;;) {
      if (this.#state === "closed") return;
      let bytes: Uint8Array;
      if (pending !== null) {
        bytes = pending;
        pending = null;
      } else {
        let next: ReadableStreamReadResult<Uint8Array>;
        try {
          next = await this.#init.reader.read();
        } catch {
          this.#ended();
          return;
        }
        if (next.done) {
          this.#ended();
          return;
        }
        bytes = next.value;
      }
      this.#lastHeard = Date.now();
      let events;
      try {
        events = this.#messages.push(bytes);
      } catch (error) {
        if (error instanceof WebSocketProtocolError) this.#failWith(error.closeCode, error.message);
        else this.#failWith(CLOSE.internalError, error instanceof Error ? error.message : String(error));
        return;
      }
      for (const event of events) {
        // (A method call, not `this.#state`: the handler's await may have closed the connection.)
        if (this.#isClosed()) return;
        switch (event.type) {
          case "text":
          case "binary":
            // After our close frame, data is dropped (as a browser does in CLOSING).
            if (this.#state !== "open") break;
            try {
              await this.#handlers?.onMessage(event.data);
            } catch {
              // A consumer failure is the consumer's; the connection carries on.
            }
            break;
          case "ping":
            if (!this.#closeSent) void this.#write(encodeClientFrame(OPCODE.pong, event.payload)).catch(() => undefined);
            break;
          case "pong":
            break;
          case "close":
            this.#received = { code: event.code, reason: event.reason };
            if (!this.#closeSent) {
              this.#state = "closing";
              // Echo the code (RFC 6455 §5.5.1); a 1005 ("no code") is echoed as an empty close.
              this.#sendClose(event.code === CLOSE.noStatus ? undefined : event.code, "");
            }
            // The server closes TCP first; give it a moment, then end it ourselves.
            void this.#writes.then(() => {
              this.#finish({ code: event.code, reason: event.reason, wasClean: true });
            });
            return;
        }
      }
    }
  }

  #isClosed(): boolean {
    return this.#state === "closed";
  }

  /** The socket ended: clean only after a close frame. */
  #ended(): void {
    if (this.#received !== null) {
      this.#finish({ code: this.#received.code, reason: this.#received.reason, wasClean: true });
    } else {
      this.#finish({ code: CLOSE.abnormal, reason: "", wasClean: false });
    }
  }

  #finish(event: GuestWebSocketCloseEvent): void {
    if (this.#final !== null) return;
    this.#final = event;
    this.#state = "closed";
    if (this.#closeTimer !== null) clearTimeout(this.#closeTimer);
    if (this.#keepAlive !== null) clearTimeout(this.#keepAlive);
    this.#closeTimer = null;
    this.#keepAlive = null;
    this.#init.signal?.removeEventListener("abort", this.#onAbort);
    void this.#init.reader.cancel().catch(() => undefined);
    void this.#init.writer.close().catch(() => undefined);
    void this.#init.socket.close().catch(() => undefined);
    if (this.#started) this.#report();
  }

  #report(): void {
    if (this.#reported || this.#final === null || this.#handlers === null) return;
    this.#reported = true;
    this.#handlers.onClose(this.#final);
  }
}
