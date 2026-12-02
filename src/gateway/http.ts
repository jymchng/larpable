/**
 * An HTTP/1.1 client over one guest TCP socket (PRD 07 §5.2).
 *
 * unkernel's `kernel.fetch()` already speaks HTTP over `connect()`, but it hides what a reverse
 * proxy has to control: it refuses `101`, folds headers into a DOM `Headers` (which drops
 * `Set-Cookie` in browsers), and enforces no limits of ours. This client is small on purpose:
 *
 * - **one request per connection** (`Connection: close`), like `fetchOver` — keep-alive pooling
 *   is a later optimisation and would complicate cancellation;
 * - **streaming both ways**: a `ReadableStream` request body is sent chunked; the response body
 *   is a pull stream whose reads drive vsock credit, so a slow consumer slows the guest rather
 *   than filling memory;
 * - **limits with typed errors** (`GatewayError`): head size, request body size, time to first
 *   byte and idle time between body bytes;
 * - **cancellation**: the `AbortSignal` and the body stream's `cancel()` both close the socket,
 *   so an abandoned request does not leave a connection open inside the guest.
 *
 * Gateway credentials never reach the guest: the caller's headers are filtered
 * (`filterRequestHeaders`), and `Host` is always `localhost:<port>` — what the developer would
 * have typed.
 */

import type { GuestConnect, GuestSocketLike } from "../env/guest-connect";
import { assertGuestPort } from "../env/guest-connect";
import { GatewayError, toGatewayError } from "./errors";
import {
  filterRequestHeaders,
  guestHost,
  isSafeHeaderValue,
  isToken,
  type HeaderInput,
  type HeaderPairs,
} from "./headers";
import {
  ChunkedDecoder,
  LAST_CHUNK,
  ResponseHeadParser,
  bodyFramingOf,
  encodeChunk,
  type BodyFraming,
  type ResponseHead,
} from "./parse";

export interface GuestHttpLimits {
  /** Largest response head (status line + headers). Default 64 KiB. */
  maxHeaderBytes: number;
  /** Largest request body the gateway will send. Default 32 MiB. */
  maxRequestBodyBytes: number;
  /** Budget for connecting plus receiving the whole response head. Default 30 s. */
  headTimeoutMs: number;
  /**
   * Longest silence between response body bytes before the request is abandoned. Default
   * 5 min: long enough for SSE servers that send a keep-alive comment every 15–60 s, short
   * enough that a dead stream does not hold a socket forever.
   */
  idleTimeoutMs: number;
}

export const DEFAULT_GUEST_HTTP_LIMITS: Readonly<GuestHttpLimits> = {
  maxHeaderBytes: 64 * 1024,
  maxRequestBodyBytes: 32 * 1024 * 1024,
  headTimeoutMs: 30_000,
  idleTimeoutMs: 5 * 60_000,
};

export interface GuestHttpRequest {
  port: number;
  method: string;
  /** Origin-form request target: path and query, starting with `/`. No fragment. */
  target: string;
  /** Filtered before sending: hop-by-hop, `host`, `cookie`, `x-larpable-*` never pass. */
  headers?: HeaderInput;
  /**
   * The `Cookie` header, from the gateway's own per-port jar (`cookies.ts`). Separate from
   * `headers` so a browser-supplied cookie can never ride along.
   */
  cookie?: string | null;
  body?: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | null;
}

export interface GuestHttpOptions {
  signal?: AbortSignal;
  limits?: Partial<GuestHttpLimits>;
}

export interface GuestHttpResponse {
  status: number;
  statusText: string;
  /** Lower-cased names in order, framing headers included (filter before forwarding). */
  headers: HeaderPairs;
  /** How the body was delimited, for diagnostics. */
  framing: BodyFraming["kind"];
  /** The body, or null when the response has none (HEAD, 204, 304, `Content-Length: 0`). */
  body: ReadableStream<Uint8Array> | null;
}

const encoder = new TextEncoder();

/** Bytes for the request line and headers. Throws `invalid-request` for anything injectable. */
export function serializeRequestHead(options: {
  method: string;
  target: string;
  port: number;
  headers: HeaderPairs;
  framing: { kind: "none" } | { kind: "length"; length: number } | { kind: "chunked" };
}): Uint8Array {
  const method = options.method.toUpperCase();
  if (!isToken(method)) throw new GatewayError("invalid-request", `Invalid HTTP method: ${JSON.stringify(options.method)}`);
  if (!options.target.startsWith("/") || /[\s\0]/.test(options.target) || options.target.includes("#")) {
    throw new GatewayError(
      "invalid-request",
      `Invalid request target ${JSON.stringify(options.target)}: it must be a path starting with "/", with no spaces or fragment.`,
    );
  }
  let head = `${method} ${options.target} HTTP/1.1\r\nHost: ${guestHost(options.port)}\r\n`;
  for (const [name, value] of options.headers) {
    if (!isToken(name) || !isSafeHeaderValue(value)) {
      throw new GatewayError("invalid-request", `Invalid request header ${JSON.stringify(name)}.`);
    }
    head += `${name}: ${value}\r\n`;
  }
  // A body the browser can display must not be compressed: a Response built in a service worker
  // is not decoded by the browser, whatever its Content-Encoding says.
  head += "Accept-Encoding: identity\r\n";
  if (options.framing.kind === "chunked") head += "Transfer-Encoding: chunked\r\n";
  else if (options.framing.kind === "length") head += `Content-Length: ${String(options.framing.length)}\r\n`;
  else if (method === "POST" || method === "PUT" || method === "PATCH") head += "Content-Length: 0\r\n";
  head += "Connection: close\r\n\r\n";
  // Latin-1: header values are octets. Anything above U+00FF is replaced rather than mangled.
  const bytes = new Uint8Array(head.length);
  for (let i = 0; i < head.length; i += 1) {
    const code = head.charCodeAt(i);
    bytes[i] = code > 0xff ? 0x3f : code;
  }
  return bytes;
}

function abortReason(signal: AbortSignal | undefined): GatewayError {
  return new GatewayError("aborted", "The request was cancelled.", signal?.reason);
}

/**
 * Send one request to a guest port and return its response with a streaming body.
 *
 * Resolves once the response head has arrived. Rejects with a `GatewayError`: the connect
 * failures of `GuestConnectError` (`connection-refused`, …), `invalid-request`, `too-large`,
 * `timeout`, `aborted`, `malformed-response`, `connection-closed` and `upgrade-not-supported`.
 * The body stream errors with a `GatewayError` too (an early close, an idle timeout, an abort).
 */
export async function guestHttpRequest(
  connect: GuestConnect,
  request: GuestHttpRequest,
  options: GuestHttpOptions = {},
): Promise<GuestHttpResponse> {
  const limits: GuestHttpLimits = { ...DEFAULT_GUEST_HTTP_LIMITS, ...options.limits };
  const signal = options.signal;
  const method = request.method.toUpperCase();

  try {
    assertGuestPort(request.port);
  } catch (error) {
    throw toGatewayError(error);
  }
  const headers = filterRequestHeaders(request.headers);
  if (request.cookie !== undefined && request.cookie !== null && request.cookie.length > 0) {
    headers.push(["cookie", request.cookie]);
  }

  let bodyBytes: Uint8Array | null = null;
  let bodyStream: ReadableStream<Uint8Array> | null = null;
  const body = request.body ?? null;
  if (body instanceof ReadableStream) bodyStream = body;
  else if (body instanceof ArrayBuffer) bodyBytes = new Uint8Array(body);
  else if (body !== null) bodyBytes = body;
  if (bodyBytes !== null && bodyBytes.length > limits.maxRequestBodyBytes) {
    throw new GatewayError(
      "too-large",
      `The request body (${String(bodyBytes.length)} bytes) is larger than the ${String(limits.maxRequestBodyBytes)}-byte limit.`,
    );
  }
  if ((method === "GET" || method === "HEAD") && bodyBytes !== null && bodyBytes.length === 0) bodyBytes = null;

  const head = serializeRequestHead({
    method,
    target: request.target,
    port: request.port,
    headers,
    framing:
      bodyStream !== null
        ? { kind: "chunked" }
        : bodyBytes !== null
          ? { kind: "length", length: bodyBytes.length }
          : { kind: "none" },
  });

  if (signal?.aborted === true) throw abortReason(signal);

  // One controller for the whole exchange: the caller's signal, the head timeout and (later) the
  // body's idle timer and cancel() all end here, and ending closes the socket.
  const lifetime = new AbortController();
  let failure: GatewayError | null = null;
  let socket: GuestSocketLike | null = null;
  let settledSocket = false;

  const closeSocket = () => {
    if (settledSocket) return;
    settledSocket = true;
    if (socket !== null) void socket.close().catch(() => undefined);
  };
  const fail = (error: GatewayError) => {
    failure ??= error;
    if (!lifetime.signal.aborted) lifetime.abort(error);
    closeSocket();
  };

  const onCallerAbort = () => fail(abortReason(signal));
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  let headTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    fail(
      new GatewayError(
        "timeout",
        `The server on port ${String(request.port)} did not answer within ${String(Math.round(limits.headTimeoutMs / 1000))} s.`,
      ),
    );
  }, limits.headTimeoutMs);
  const clearHeadTimer = () => {
    if (headTimer !== null) clearTimeout(headTimer);
    headTimer = null;
  };

  const detach = () => {
    clearHeadTimer();
    signal?.removeEventListener("abort", onCallerAbort);
  };

  /** Race a promise against the exchange's failure. */
  const raced = <T>(promise: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (lifetime.signal.aborted) {
        reject(failure ?? abortReason(signal));
        return;
      }
      const onFail = () => reject(failure ?? abortReason(signal));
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

  try {
    const pending = connect(request.port, { signal: lifetime.signal, timeoutMs: limits.headTimeoutMs });
    // A socket that connects after we gave up must still be closed.
    pending.then(
      (late) => {
        if (lifetime.signal.aborted && socket === null) void late.close().catch(() => undefined);
      },
      () => undefined,
    );
    socket = await raced(pending);
  } catch (error) {
    detach();
    throw failure ?? toGatewayError(error);
  }
  if (lifetime.signal.aborted) {
    closeSocket();
    detach();
    throw failure ?? abortReason(signal);
  }

  const connected = socket;
  let responded = false;
  const writer = connected.writable.getWriter();
  const reader = connected.readable.getReader();
  lifetime.signal.addEventListener(
    "abort",
    () => {
      void reader.cancel(failure ?? undefined).catch(() => undefined);
      void writer.abort(failure ?? undefined).catch(() => undefined);
    },
    { once: true },
  );

  // Upload concurrently with reading the answer: a server may answer (413, a redirect) before it
  // reads the body, and waiting for the upload first would deadlock on a full vsock window.
  void (async () => {
    try {
      await writer.write(head);
      if (bodyBytes !== null && bodyBytes.length > 0) await writer.write(bodyBytes);
      if (bodyStream !== null) {
        const source = bodyStream.getReader();
        let sent = 0;
        try {
          for (;;) {
            if (lifetime.signal.aborted) {
              await source.cancel().catch(() => undefined);
              return;
            }
            const next = await source.read();
            if (next.done) break;
            if (next.value.length === 0) continue;
            sent += next.value.length;
            if (sent > limits.maxRequestBodyBytes) {
              await source.cancel().catch(() => undefined);
              fail(
                new GatewayError(
                  "too-large",
                  `The request body is larger than the ${String(limits.maxRequestBodyBytes)}-byte limit.`,
                ),
              );
              return;
            }
            await writer.write(encodeChunk(next.value));
          }
        } finally {
          source.releaseLock();
        }
        await writer.write(LAST_CHUNK);
      }
    } catch (error) {
      // The server may have answered and closed before reading the body; the response decides.
      if (!lifetime.signal.aborted && failure === null && responded === false) {
        fail(toGatewayError(error, "connection-closed"));
      }
    }
  })();

  const parser = new ResponseHeadParser(limits.maxHeaderBytes);
  let parsed: { head: ResponseHead; rest: Uint8Array } | null = null;
  try {
    for (;;) {
      const next = await raced(reader.read());
      if (next.done) {
        throw new GatewayError(
          "connection-closed",
          parser.buffered === 0
            ? `The server on port ${String(request.port)} closed the connection without answering.`
            : `The server on port ${String(request.port)} closed the connection in the middle of its response headers.`,
        );
      }
      let rest: Uint8Array = next.value;
      let done = false;
      // Interim 1xx responses (100 Continue, 103 Early Hints) are skipped; 101 is an upgrade.
      while (!done) {
        const result = parser.push(rest);
        if (result === null) break;
        if (result.head.status === 101) {
          throw new GatewayError(
            "upgrade-not-supported",
            "The server switched protocols (101). WebSocket upgrades are not carried by the HTTP gateway.",
          );
        }
        if (result.head.status >= 200) {
          parsed = result;
          done = true;
        } else {
          rest = result.rest;
          if (rest.length === 0) break;
        }
      }
      if (parsed !== null) break;
    }
  } catch (error) {
    const reason = failure ?? toGatewayError(error);
    fail(reason);
    detach();
    throw reason;
  }
  responded = true;
  clearHeadTimer();
  if (parsed === null) {
    // Unreachable: the loop above only exits with a head or by throwing.
    detach();
    throw new GatewayError("malformed-response", "No response head.");
  }

  const { head: responseHead, rest } = parsed;
  let framing: BodyFraming;
  try {
    framing = bodyFramingOf(method, responseHead);
  } catch (error) {
    const reason = toGatewayError(error);
    fail(reason);
    detach();
    throw reason;
  }

  if (framing.kind === "none") {
    detach();
    closeSocket();
    return { status: responseHead.status, statusText: responseHead.statusText, headers: responseHead.headers, framing: "none", body: null };
  }

  const responseBody = bodyStream_(framing, rest);
  return {
    status: responseHead.status,
    statusText: responseHead.statusText,
    headers: responseHead.headers,
    framing: framing.kind,
    body: responseBody,
  };

  function bodyStream_(bodyFraming: BodyFraming, initial: Uint8Array): ReadableStream<Uint8Array> {
    const chunked = bodyFraming.kind === "chunked" ? new ChunkedDecoder() : null;
    let remaining = bodyFraming.kind === "length" ? bodyFraming.length : Infinity;
    let received = 0;
    let pendingBytes: Uint8Array | null = initial.length > 0 ? initial : null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let finished = false;

    const armIdle = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        fail(
          new GatewayError(
            "timeout",
            `The server on port ${String(request.port)} sent nothing for ${String(Math.round(limits.idleTimeoutMs / 1000))} s.`,
          ),
        );
      }, limits.idleTimeoutMs);
    };
    const disarmIdle = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = null;
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = null;
      detach();
      closeSocket();
    };

    /** Decode one read's bytes; returns the body pieces and whether the body is complete. */
    const decode = (bytes: Uint8Array): { pieces: Uint8Array[]; complete: boolean } => {
      if (chunked !== null) {
        const pieces = chunked.push(bytes);
        return { pieces, complete: chunked.done };
      }
      if (bodyFraming.kind === "length") {
        const take = bytes.subarray(0, Math.min(bytes.length, remaining));
        remaining -= take.length;
        return { pieces: take.length > 0 ? [take] : [], complete: remaining === 0 };
      }
      return { pieces: [bytes], complete: false };
    };

    return new ReadableStream<Uint8Array>(
      {
        start() {
          lifetime.signal.addEventListener(
            "abort",
            () => {
              if (idleTimer !== null) clearTimeout(idleTimer);
              idleTimer = null;
            },
            { once: true },
          );
        },
        async pull(controller) {
          try {
            for (;;) {
              let bytes: Uint8Array;
              if (pendingBytes !== null) {
                bytes = pendingBytes;
                pendingBytes = null;
              } else {
                // The idle budget runs only while we wait on the server, not while the consumer
                // is slow to read: backpressure is not silence.
                armIdle();
                const next = await raced(reader.read());
                disarmIdle();
                if (next.done) {
                  if (bodyFraming.kind === "close") {
                    finish();
                    controller.close();
                    return;
                  }
                  throw new GatewayError(
                    "connection-closed",
                    bodyFraming.kind === "length"
                      ? `The server on port ${String(request.port)} closed the connection after ${String(received)} of ${String(bodyFraming.length)} body bytes.`
                      : `The server on port ${String(request.port)} closed the connection before the last chunk of its response.`,
                  );
                }
                bytes = next.value;
              }
              const { pieces, complete } = decode(bytes);
              let enqueued = false;
              for (const piece of pieces) {
                if (piece.length === 0) continue;
                received += piece.length;
                // A copy: the reader's buffer may be reused, and the consumer may transfer it.
                controller.enqueue(piece.slice());
                enqueued = true;
              }
              if (complete) {
                finish();
                controller.close();
                return;
              }
              if (enqueued) return;
            }
          } catch (error) {
            const reason = failure ?? toGatewayError(error);
            fail(reason);
            finish();
            controller.error(reason);
          }
        },
        cancel(reason) {
          fail(new GatewayError("aborted", "The response body was cancelled.", reason));
          finish();
        },
      },
      { highWaterMark: 0 },
    );
  }
}

/** Read a whole body (for tests and small answers). Rejects past `maxBytes`. */
export async function readAllBytes(body: ReadableStream<Uint8Array> | null, maxBytes = Infinity): Promise<Uint8Array> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new GatewayError("too-large", `The body is larger than ${String(maxBytes)} bytes.`);
    }
    parts.push(next.value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
