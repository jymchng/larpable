/**
 * HTTP/1.1 keep-alive connection reuse for the port gateway (PRD 07 §5.2, §16 "Efficient
 * connection handling", "Bounded memory").
 *
 * A dev-server page (Vite) loads dozens to hundreds of modules; opening a guest TCP connection
 * (a vsock round trip through the guest's kwtty plus the guest's own `connect()`) for each one
 * is the dominant cost of a small request. This pool keeps sockets whose last response was
 * cleanly delimited and hands them to the next request for the same port.
 *
 * The pool owns only **idle** sockets; `guestHttpRequest` (`http.ts`) decides when a socket may
 * come back (`release`) and closes it otherwise. The rules, in one place:
 *
 * - **per port, idle only**: at most `maxIdlePerPort` (default 6, a browser's per-host limit)
 *   and `maxIdleTotal` (default 32) idle sockets; there is no cap on sockets in use, so a burst
 *   of requests is never queued behind the pool. A socket released past a cap is closed.
 * - **short idle life**: an idle socket is closed after `idleTimeoutMs` (default 4 s). Node's
 *   `http.Server` — what Vite, Next and most dev servers use — closes keep-alive sockets after
 *   5 s of silence (`keepAliveTimeout`), Bun after 10 s; reusing only sockets idle for less than
 *   4 s keeps a margin for the vsock round trip, so the race with the server's own close is rare.
 *   When it happens anyway, `http.ts` retries an idempotent request once on a fresh connection.
 * - **watched while idle**: an idle socket has a read outstanding. Anything that arrives while
 *   no request is in flight — EOF (the server closed it), a reset, or stray bytes (a server that
 *   broke framing) — makes the socket unusable, and it is closed at once. The outstanding read is
 *   handed to the next request as its first read, so no byte is lost or read twice.
 * - **no pipelining**: a socket serves one request at a time; `acquire` removes it from the pool.
 * - **drained** by `closePort(port)` (the port went away) and `dispose()` (the gateway went
 *   away); a socket in use when that happens is closed when its request ends instead of
 *   returning.
 *
 * `connect` on the pool is an ordinary `GuestConnect` that always dials a fresh socket, so the
 * pool can be passed anywhere a `GuestConnect` is expected; `guestHttpRequest` recognises it
 * (`connectionPoolOf`) and reuses sockets through it.
 */

import type { GuestConnect, GuestSocketLike } from "../env/guest-connect";

export interface ConnectionPoolLimits {
  /** Idle sockets kept per guest port. Default 6. */
  maxIdlePerPort: number;
  /** Idle sockets kept across all ports. Default 32. */
  maxIdleTotal: number;
  /** An idle socket is closed after this long. Default 4 s (below Node's 5 s keep-alive). */
  idleTimeoutMs: number;
}

export const DEFAULT_CONNECTION_POOL_LIMITS: Readonly<ConnectionPoolLimits> = {
  maxIdlePerPort: 6,
  maxIdleTotal: 32,
  idleTimeoutMs: 4_000,
};

type ReadResult = ReadableStreamReadResult<Uint8Array>;

/**
 * One guest socket with its stream locks held for its whole life, so it can serve several
 * requests in turn. Created by `http.ts` for every exchange, pooled or not.
 */
export class PooledSocket {
  readonly port: number;
  readonly socket: GuestSocketLike;
  readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  /** Requests this socket has carried, the current one included. */
  uses = 0;
  /** The pool generation of its port when it was opened; a drained port bumps it. */
  readonly generation: number;
  #closed = false;
  #idle = false;
  /** The read left outstanding while idle; the next request's first read. */
  #peek: Promise<ReadResult> | null = null;
  #idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(port: number, socket: GuestSocketLike, generation = 0) {
    this.port = port;
    this.socket = socket;
    this.generation = generation;
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  get closed(): boolean {
    return this.#closed;
  }

  get idle(): boolean {
    return this.#idle;
  }

  /** The next read: the one left outstanding while idle, if any, else a new one. */
  read(): Promise<ReadResult> {
    const peek = this.#peek;
    if (peek !== null) {
      this.#peek = null;
      return peek;
    }
    return this.reader.read();
  }

  /** Close both ways. Idempotent; never throws. */
  destroy(reason?: unknown): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#idle = false;
    this.#clearIdleTimer();
    void this.reader.cancel(reason).catch(() => undefined);
    void this.writer.abort(reason).catch(() => undefined);
    void this.socket.close().catch(() => undefined);
  }

  /** @internal Park the socket: start watching it and arm its idle timer. */
  park(idleTimeoutMs: number, onDead: () => void): void {
    this.#idle = true;
    const peek = this.reader.read();
    this.#peek = peek;
    const dead = () => {
      // Only while still idle: once acquired, the request owns whatever the read brings.
      if (this.#idle && this.#peek === peek) onDead();
    };
    peek.then(dead, dead);
    this.#idleTimer = setTimeout(onDead, idleTimeoutMs);
  }

  /** @internal Take the socket out of the pool for a request. */
  unpark(): void {
    this.#idle = false;
    this.#clearIdleTimer();
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer !== null) clearTimeout(this.#idleTimer);
    this.#idleTimer = null;
  }
}

export interface ConnectionPoolStats {
  /** Sockets dialled through the pool. */
  opened: number;
  /** Requests served on a socket that had served one before. */
  reused: number;
  /** Idle sockets right now. */
  idle: number;
}

export interface GuestConnectionPool {
  /** A `GuestConnect` that always dials a fresh socket; `guestHttpRequest` pools through it. */
  readonly connect: GuestConnect;
  readonly limits: Readonly<ConnectionPoolLimits>;
  /** An idle socket for `port`, taken out of the pool (most recently used first), or null. */
  acquire(port: number): PooledSocket | null;
  /** Wrap a freshly dialled socket so it can be released later. */
  adopt(port: number, socket: GuestSocketLike): PooledSocket;
  /** Return a socket after a cleanly delimited response. Returns false if it was closed instead. */
  release(socket: PooledSocket): boolean;
  /** Count a request served on a reused socket. */
  noteReuse(): void;
  /** Close every idle socket to `port`; sockets in use there close when they finish. */
  closePort(port: number): number;
  /** Close every idle socket and stop pooling. */
  dispose(): void;
  idleCount(port?: number): number;
  stats(): ConnectionPoolStats;
}

const pools = new WeakMap<GuestConnect, GuestConnectionPool>();

/** The pool behind a `GuestConnect` made by `createConnectionPool`, or null for a plain one. */
export function connectionPoolOf(connect: GuestConnect): GuestConnectionPool | null {
  return pools.get(connect) ?? null;
}

export function createConnectionPool(
  dial: GuestConnect,
  limits: Partial<ConnectionPoolLimits> = {},
): GuestConnectionPool {
  const config: ConnectionPoolLimits = { ...DEFAULT_CONNECTION_POOL_LIMITS, ...limits };
  /** Idle sockets per port, least recently used first. */
  const idle = new Map<number, PooledSocket[]>();
  const generations = new Map<number, number>();
  let total = 0;
  let disposed = false;
  let opened = 0;
  let reused = 0;

  const generationOf = (port: number) => generations.get(port) ?? 0;

  const remove = (entry: PooledSocket): boolean => {
    const list = idle.get(entry.port);
    if (list === undefined) return false;
    const index = list.indexOf(entry);
    if (index === -1) return false;
    list.splice(index, 1);
    if (list.length === 0) idle.delete(entry.port);
    total -= 1;
    return true;
  };

  const evictOldest = (): void => {
    let oldest: PooledSocket | null = null;
    let oldestPort = -1;
    // Each list's head is its least recently used; across ports the first found is good enough.
    for (const [port, list] of idle) {
      if (list.length > 0) {
        oldest = list[0] ?? null;
        oldestPort = port;
        break;
      }
    }
    if (oldest === null || oldestPort === -1) return;
    remove(oldest);
    oldest.destroy();
  };

  const connect: GuestConnect = async (port, options) => {
    const socket = await dial(port, options);
    opened += 1;
    return socket;
  };

  const pool: GuestConnectionPool = {
    connect,
    limits: config,
    acquire(port) {
      if (disposed) return null;
      const list = idle.get(port);
      while (list !== undefined && list.length > 0) {
        const entry = list.pop() as PooledSocket;
        total -= 1;
        if (list.length === 0) idle.delete(port);
        if (entry.closed) continue;
        entry.unpark();
        return entry;
      }
      return null;
    },
    adopt(port, socket) {
      return new PooledSocket(port, socket, generationOf(port));
    },
    release(entry) {
      if (entry.closed) return false;
      if (disposed || entry.generation !== generationOf(entry.port) || config.maxIdlePerPort <= 0 || config.maxIdleTotal <= 0) {
        entry.destroy();
        return false;
      }
      let list = idle.get(entry.port);
      if (list === undefined) {
        list = [];
        idle.set(entry.port, list);
      }
      if (list.length >= config.maxIdlePerPort) {
        const oldest = list.shift() as PooledSocket;
        total -= 1;
        oldest.destroy();
      }
      while (total >= config.maxIdleTotal) evictOldest();
      // evictOldest may have emptied and deleted this port's list.
      list = idle.get(entry.port) ?? [];
      idle.set(entry.port, list);
      list.push(entry);
      total += 1;
      entry.park(config.idleTimeoutMs, () => {
        remove(entry);
        entry.destroy();
      });
      return true;
    },
    noteReuse() {
      reused += 1;
    },
    closePort(port) {
      generations.set(port, generationOf(port) + 1);
      const list = idle.get(port) ?? [];
      idle.delete(port);
      total -= list.length;
      for (const entry of list) entry.destroy();
      return list.length;
    },
    dispose() {
      disposed = true;
      for (const port of [...idle.keys()]) pool.closePort(port);
    },
    idleCount(port) {
      if (port === undefined) return total;
      return idle.get(port)?.length ?? 0;
    },
    stats: () => ({ opened, reused, idle: total }),
  };
  pools.set(connect, pool);
  return pool;
}
