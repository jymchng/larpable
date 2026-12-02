/**
 * An in-memory guest socket: the shape of unkernel's `GuestSocket`, with a scriptable server
 * on the other end. Tests write the guest's bytes with `server.send()` and read what the client
 * wrote with `server.request()`.
 */

import type { GuestConnect, GuestConnectOptions, GuestSocketLike } from "../../src/env/guest-connect";
import { GuestConnectError } from "../../src/env/guest-connect";

const encoder = new TextEncoder();
const decoder = new TextDecoder("latin1");

export interface FakeServer {
  /** Bytes the guest sends to the client. */
  send(bytes: Uint8Array | string): void;
  /** The guest shuts down its sending side (EOF for the client). */
  end(): void;
  /** The guest resets the connection: the client's reads error. */
  reset(message?: string): void;
  /** Everything the client wrote so far, decoded as latin1. */
  written(): string;
  /** Everything the client wrote so far, raw. */
  writtenBytes(): Uint8Array;
  /** Resolves once the client has written a full request head (and `bodyBytes` more). */
  request(bodyBytes?: number): Promise<string>;
  /** Resolves once the client wrote something containing `needle`. */
  waitFor(needle: string): Promise<string>;
  /** True once the client closed the socket. */
  readonly closed: boolean;
  /** True once the client cancelled its read side. */
  readonly readCancelled: boolean;
  /** True once the client closed (half-closed) its write side. */
  readonly writeClosed: boolean;
  /** Resolves when the client closes the socket. */
  readonly closedPromise: Promise<void>;
}

export interface FakeSocketPair {
  socket: GuestSocketLike;
  server: FakeServer;
}

export function fakeSocketPair(port = 3000): FakeSocketPair {
  let readController!: ReadableStreamDefaultController<Uint8Array>;
  let readableDone = false;
  const writtenChunks: Uint8Array[] = [];
  const waiters: Array<() => void> = [];
  let closed = false;
  let readCancelled = false;
  let writeClosed = false;
  let resolveClosed!: () => void;
  const closedPromise = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const notify = () => {
    for (const waiter of waiters.splice(0)) waiter();
  };

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      readController = controller;
    },
    cancel() {
      readCancelled = true;
      readableDone = true;
    },
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      if (closed) throw new Error("socket closed");
      writtenChunks.push(chunk.slice());
      notify();
    },
    close() {
      writeClosed = true;
      notify();
    },
    abort() {
      writeClosed = true;
      notify();
    },
  });

  const writtenBytes = () => {
    const total = writtenChunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of writtenChunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  };
  const written = () => decoder.decode(writtenBytes());

  const until = (predicate: () => boolean): Promise<string> =>
    new Promise((resolve) => {
      const check = () => {
        if (predicate()) resolve(written());
        else waiters.push(check);
      };
      check();
    });

  const server: FakeServer = {
    send(bytes) {
      if (readableDone) return;
      readController.enqueue(typeof bytes === "string" ? encoder.encode(bytes) : bytes);
    },
    end() {
      if (readableDone) return;
      readableDone = true;
      readController.close();
    },
    reset(message = "connection reset") {
      if (readableDone) return;
      readableDone = true;
      readController.error(Object.assign(new Error(message), { code: "ECONNRESET" }));
    },
    written,
    writtenBytes,
    request(bodyBytes = 0) {
      return until(() => {
        const text = written();
        const end = text.indexOf("\r\n\r\n");
        return end !== -1 && text.length >= end + 4 + bodyBytes;
      });
    },
    waitFor(needle) {
      return until(() => written().includes(needle));
    },
    get closed() {
      return closed;
    },
    get readCancelled() {
      return readCancelled;
    },
    get writeClosed() {
      return writeClosed;
    },
    closedPromise,
  };

  const socket: GuestSocketLike = {
    port,
    readable,
    writable,
    close() {
      if (!closed) {
        closed = true;
        if (!readableDone) {
          readableDone = true;
          try {
            readController.close();
          } catch {
            // already errored
          }
        }
        resolveClosed();
        notify();
      }
      return Promise.resolve();
    },
    closed: closedPromise.then(() => "closed" as const),
  };

  return { socket, server };
}

export interface FakeConnect {
  connect: GuestConnect;
  /** Every connect call, in order. */
  calls: Array<{ port: number; options: GuestConnectOptions | undefined }>;
  /** The server sides of the sockets handed out, in order. */
  servers: FakeServer[];
}

/**
 * A `GuestConnect` that hands out fake sockets. `onConnect` scripts the guest for each
 * connection (it may be async; it is not awaited by the client).
 */
export function fakeConnect(
  onConnect?: (server: FakeServer, port: number) => void | Promise<void>,
  options: { refuse?: readonly number[] } = {},
): FakeConnect {
  const calls: FakeConnect["calls"] = [];
  const servers: FakeServer[] = [];
  const connect: GuestConnect = (port, connectOptions) => {
    calls.push({ port, options: connectOptions });
    if (options.refuse?.includes(port)) {
      return Promise.reject(
        new GuestConnectError("connection-refused", `Nothing is listening on port ${String(port)}`, port),
      );
    }
    const pair = fakeSocketPair(port);
    servers.push(pair.server);
    void Promise.resolve().then(() => onConnect?.(pair.server, port));
    return Promise.resolve(pair.socket);
  };
  return { connect, calls, servers };
}

/** Split bytes into the given pieces' sizes (cycled), for boundary tests. */
export function slices(bytes: Uint8Array, sizes: readonly number[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  let offset = 0;
  let i = 0;
  while (offset < bytes.length) {
    const size = Math.max(1, sizes[i % sizes.length] ?? 1);
    out.push(bytes.subarray(offset, offset + size));
    offset += size;
    i += 1;
  }
  return out;
}

export function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

export function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
