/**
 * The page's half of a *streamed* forward: request body in, response head and body out, over a
 * `MessageChannel` the page opens when it claims a request.
 *
 * The original forward protocol (`forwarder.ts`) answered with one message holding the whole body
 * as an `ArrayBuffer`, which cannot carry Server-Sent Events, a large download, or anything a dev
 * server flushes progressively. This channel can:
 *
 * ```text
 * worker                                   page
 *   ── forward {requestId, url, method, headers, hasBody, stream:true} ─▶ (broadcast)
 *   ◀── claim {requestId, stream:true} + port ───────────────────────────
 *   ── {t:"body", body}            (port; once, ArrayBuffer or null) ──▶
 *   ◀── {t:"head", status, statusText, headers, hasBody} ───────────────
 *   ── {t:"pull"} ─────────────────────────────────────────────────────▶
 *   ◀── {t:"chunk", bytes} (transferred)  … one per pull …
 *   ◀── {t:"end"}  |  {t:"error", message}
 *   ── {t:"cancel"}  (the frame stopped reading: navigation, abort) ───▶
 * ```
 *
 * One chunk per `pull` is the backpressure: the worker's `ReadableStream` pulls only when the
 * browser wants bytes, so a slow frame slows the page's read of the guest socket, which slows the
 * guest (vsock credit) — memory stays bounded end to end. The port is created by the *claiming*
 * page because a request is broadcast to every window and a port can be transferred only once.
 *
 * The worker side lives in `public/preview-sw.js` (`streamForwardReply`); the message shapes here
 * are the contract between them.
 */

/** Ordered, lower-cased header pairs, as the gateway uses them. */
export type ForwardHeaders = Array<[string, string]>;

export type WorkerToPageMessage =
  | { t: "body"; body: ArrayBuffer | null }
  | { t: "pull" }
  | { t: "cancel"; reason?: string };

export type PageToWorkerMessage =
  | { t: "head"; status: number; statusText: string; headers: ForwardHeaders; hasBody: boolean }
  | { t: "chunk"; bytes: ArrayBuffer }
  | { t: "end" }
  | { t: "error"; message: string };

/** The slice of a `MessagePort` used here, so tests can pass Node's or a hand-rolled one. */
export interface PortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

/** What the page tells the worker: status, headers, and a body to stream (or none). */
export interface StreamedAnswer {
  status: number;
  statusText?: string;
  headers: ForwardHeaders;
  body: ReadableStream<Uint8Array> | Uint8Array | null;
}

export interface ForwardStream {
  /** The request body the worker sent (null for none). */
  body(): Promise<ArrayBuffer | null>;
  /** Aborts when the worker cancels the response (the frame stopped reading). */
  readonly signal: AbortSignal;
  /** Send the answer and stream its body. Resolves when the body ended, failed or was cancelled. */
  respond(answer: StreamedAnswer): Promise<void>;
}

/** An `ArrayBuffer` holding exactly `bytes`, so it can be transferred without exposing a larger buffer. */
export function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

/**
 * How long the page waits for the worker to ask for the next chunk before it gives up. A worker
 * that was stopped mid-response never says "cancel"; without this the guest connection would stay
 * open for as long as the tab lives.
 */
export const FORWARD_STALL_MS = 5 * 60_000;

/** Wrap the page's end of the channel. */
export function openForwardStream(port: PortLike, options: { stallMs?: number } = {}): ForwardStream {
  const stallMs = options.stallMs ?? FORWARD_STALL_MS;
  const cancel = new AbortController();
  let resolveBody!: (body: ArrayBuffer | null) => void;
  const bodyPromise = new Promise<ArrayBuffer | null>((resolve) => {
    resolveBody = resolve;
  });
  /** Pulls the worker sent that no chunk has answered yet. */
  let credits = 0;
  let creditWaiter: (() => void) | null = null;

  port.onmessage = (event) => {
    const message = event.data as Partial<WorkerToPageMessage> | null;
    if (message === null || typeof message !== "object") return;
    if (message.t === "body") {
      resolveBody((message as { body?: ArrayBuffer | null }).body ?? null);
    } else if (message.t === "pull") {
      credits += 1;
      creditWaiter?.();
    } else if (message.t === "cancel") {
      resolveBody(null);
      if (!cancel.signal.aborted) cancel.abort((message as { reason?: string }).reason ?? "cancelled");
      creditWaiter?.();
    }
  };

  const post = (message: PageToWorkerMessage, transfer?: Transferable[]) => {
    try {
      if (transfer === undefined) port.postMessage(message);
      else port.postMessage(message, transfer);
    } catch {
      // A closed port: the worker is gone, nothing left to tell.
    }
  };

  const waitForCredit = (): Promise<boolean> =>
    new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = (value: boolean) => {
        if (timer !== null) clearTimeout(timer);
        creditWaiter = null;
        resolve(value);
      };
      const check = () => {
        if (cancel.signal.aborted) {
          done(false);
        } else if (credits > 0) {
          credits -= 1;
          done(true);
        } else {
          creditWaiter = check;
          timer ??= setTimeout(() => {
            if (!cancel.signal.aborted) cancel.abort("the preview stopped asking for data");
            done(false);
          }, stallMs);
        }
      };
      check();
    });

  return {
    body: () => bodyPromise,
    signal: cancel.signal,
    async respond(answer) {
      const body =
        answer.body instanceof Uint8Array
          ? answer.body.length === 0
            ? null
            : singleChunk(answer.body)
          : answer.body;
      post({
        t: "head",
        status: answer.status,
        statusText: answer.statusText ?? "",
        headers: answer.headers,
        hasBody: body !== null,
      });
      if (body === null) {
        port.close();
        return;
      }
      const reader = body.getReader();
      try {
        for (;;) {
          if (!(await waitForCredit())) {
            await reader.cancel("the preview stopped reading").catch(() => undefined);
            return;
          }
          let next: ReadableStreamReadResult<Uint8Array>;
          try {
            next = await reader.read();
          } catch (error) {
            post({ t: "error", message: error instanceof Error ? error.message : String(error) });
            return;
          }
          if (next.done) {
            post({ t: "end" });
            return;
          }
          const buffer = exactBuffer(next.value);
          post({ t: "chunk", bytes: buffer }, [buffer]);
        }
      } finally {
        reader.releaseLock();
        port.close();
      }
    },
  };
}

function singleChunk(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** The `source` of a forward message, as far as a claim needs it. */
export interface ClaimTarget {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

/**
 * Claim a forwarded request *with* a stream: open a channel, hand one end to the worker in the
 * claim, and return the page's end. Returns null where `MessageChannel` does not exist (the caller
 * then answers the old way, with one buffered reply).
 */
export function claimWithStream(
  source: ClaimTarget | null | undefined,
  requestId: string,
  claimType: string,
): ForwardStream | null {
  if (source === null || source === undefined || typeof MessageChannel === "undefined") return null;
  const channel = new MessageChannel();
  source.postMessage({ type: claimType, requestId, stream: true }, [channel.port2]);
  return openForwardStream(channel.port1 as unknown as PortLike);
}
