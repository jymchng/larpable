import { describe, expect, it, vi } from "vitest";

import { GatewayError } from "../../src/gateway/errors";
import { guestHttpRequest, keepsAlive, readAllBytes, type GuestHttpRequest } from "../../src/gateway/http";
import { installPortGateway } from "../../src/gateway/install";
import { connectionPoolOf, createConnectionPool, type ConnectionPoolLimits } from "../../src/gateway/pool";
import type { PreviewWorkerContainer, PreviewWorkerRegistration } from "../../src/preview/client";
import { bytesOf, fakeConnect, slices, textOf, type FakeServer } from "./fake-socket";

/** Request heads the client has written on this socket so far. */
function headsOn(server: FakeServer): number {
  return server.written().split("\r\n\r\n").length - 1;
}

/** Wait for the `n`-th request head on `server`, then send `text`. */
async function answerNth(server: FakeServer, n: number, text: string, sizes?: number[]): Promise<void> {
  await vi.waitFor(() => expect(headsOn(server)).toBeGreaterThanOrEqual(n));
  const bytes = bytesOf(text);
  if (sizes === undefined) server.send(bytes);
  else for (const piece of slices(bytes, sizes)) server.send(piece.slice());
}

/**
 * A guest whose every connection answers each request in turn with `answers(i)` (`i` counts
 * requests on that connection), or does nothing when it returns null.
 */
function scripted(answers: (i: number, server: FakeServer) => string | null, limits?: Partial<ConnectionPoolLimits>) {
  const fake = fakeConnect(async (server) => {
    for (let i = 0; ; i += 1) {
      // A socket left idle when a test ends simply stops being served.
      const next = await vi
        .waitFor(() => expect(headsOn(server) > i || server.closed).toBe(true), { timeout: 5_000 })
        .then(() => true, () => false);
      if (!next || server.closed) return;
      const answer = answers(i, server);
      if (answer === null) return;
      server.send(answer);
    }
  });
  const pool = createConnectionPool(fake.connect, limits);
  return { fake, pool };
}

const get = (target = "/", port = 3000): GuestHttpRequest => ({ port, method: "GET", target });

async function text(response: Awaited<ReturnType<typeof guestHttpRequest>>): Promise<string> {
  return textOf(await readAllBytes(response.body));
}

/** Let pending microtasks and stream callbacks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function errorOf(promise: Promise<unknown>): Promise<GatewayError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GatewayError);
    return error as GatewayError;
  }
  throw new Error("expected a rejection");
}

describe("connection pool: reuse", () => {
  it("reuses a socket after a Content-Length body and asks for keep-alive", async () => {
    const { fake, pool } = scripted((i) => `HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nbody-${String(i)}`);
    expect(connectionPoolOf(pool.connect)).toBe(pool);

    expect(await text(await guestHttpRequest(pool.connect, get("/a")))).toBe("body-0");
    expect(pool.idleCount(3000)).toBe(1);
    expect(await text(await guestHttpRequest(pool.connect, get("/b")))).toBe("body-1");

    expect(fake.calls).toHaveLength(1);
    const written = fake.servers[0]?.written() ?? "";
    expect(written).toContain("GET /a HTTP/1.1\r\n");
    expect(written).toContain("GET /b HTTP/1.1\r\n");
    expect(written).toContain("Connection: keep-alive\r\n");
    expect(written).not.toContain("Connection: close");
    expect(fake.servers[0]?.closed).toBe(false);
    expect(pool.stats()).toEqual({ opened: 1, reused: 1, idle: 1 });
    pool.dispose();
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it.each([[1], [3], [64]])("reuses a socket after a chunked body read in %i-byte pieces", async (size) => {
    const fake = fakeConnect(async (server) => {
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n", [size]);
      await answerNth(server, 2, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\ntwo\r\n0\r\nX-Trailer: 1\r\n\r\n", [size]);
    });
    const pool = createConnectionPool(fake.connect);
    expect(await text(await guestHttpRequest(pool.connect, get()))).toBe("Wikipedia");
    expect(await text(await guestHttpRequest(pool.connect, get()))).toBe("two");
    expect(fake.calls).toHaveLength(1);
    expect(pool.idleCount()).toBe(1);
    pool.dispose();
  });

  it("reuses a socket after bodiless 204 and 304 answers, but not after HEAD", async () => {
    const answers = [
      "HTTP/1.1 204 No Content\r\n\r\n",
      "HTTP/1.1 304 Not Modified\r\nETag: \"x\"\r\n\r\n",
      "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n",
      "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n",
    ];
    const { fake, pool } = scripted((i) => answers[i] ?? null);
    for (let i = 0; i < 3; i += 1) {
      const response = await guestHttpRequest(pool.connect, get());
      expect(response.body).toBe(null);
    }
    expect(fake.calls).toHaveLength(1);
    const head = await guestHttpRequest(pool.connect, { port: 3000, method: "HEAD", target: "/" });
    expect(head.body).toBe(null);
    expect(fake.servers[0]?.closed).toBe(true);
    expect(pool.idleCount()).toBe(0);
  });

  it("keeps HTTP/1.0 connections only with Connection: keep-alive", () => {
    expect(keepsAlive({ version: "1.1", status: 200, statusText: "", headers: [] })).toBe(true);
    expect(keepsAlive({ version: "1.1", status: 200, statusText: "", headers: [["connection", "Keep-Alive, Close"]] })).toBe(false);
    expect(keepsAlive({ version: "1.0", status: 200, statusText: "", headers: [] })).toBe(false);
    expect(keepsAlive({ version: "1.0", status: 200, statusText: "", headers: [["connection", "keep-alive"]] })).toBe(true);
  });

  it("does not reuse after an HTTP/1.0 answer without keep-alive", async () => {
    const { fake, pool } = scripted(() => "HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nok");
    expect(await text(await guestHttpRequest(pool.connect, get()))).toBe("ok");
    expect(await text(await guestHttpRequest(pool.connect, get()))).toBe("ok");
    expect(fake.calls).toHaveLength(2);
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it("serves concurrent requests on separate sockets (no pipelining)", async () => {
    const { fake, pool } = scripted(() => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    const all = await Promise.all([1, 2, 3].map(() => guestHttpRequest(pool.connect, get()).then(text)));
    expect(all).toEqual(["ok", "ok", "ok"]);
    expect(fake.calls).toHaveLength(3);
    for (const server of fake.servers) expect(headsOn(server)).toBe(1);
    expect(pool.idleCount(3000)).toBe(3);
    pool.dispose();
  });

  it("reuses a socket after a POST whose body was fully sent", async () => {
    const created = "HTTP/1.1 201 Created\r\nContent-Length: 0\r\n\r\n";
    const fake = fakeConnect(async (server) => {
      await server.waitFor("\r\n\r\n{}");
      server.send(created);
      // The server answers once it has the whole chunked body.
      await server.waitFor("3\r\nabc\r\n0\r\n\r\n");
      server.send(created);
    });
    const pool = createConnectionPool(fake.connect);
    const first = await guestHttpRequest(pool.connect, { port: 3000, method: "POST", target: "/", body: bytesOf("{}") });
    expect(first.status).toBe(201);
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf("abc"));
        controller.close();
      },
    });
    const second = guestHttpRequest(pool.connect, { port: 3000, method: "PUT", target: "/", body: streamed });
    expect((await second).status).toBe(201);
    await settle();
    expect(fake.calls).toHaveLength(1);
    expect(fake.servers[0]?.written()).toContain("3\r\nabc\r\n0\r\n\r\n");
    expect(pool.idleCount()).toBe(1);
    pool.dispose();
  });
});

describe("connection pool: sockets that must not be reused", () => {
  it("closes after Connection: close", async () => {
    const { fake, pool } = scripted(() => "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\nok");
    expect(await text(await guestHttpRequest(pool.connect, get()))).toBe("ok");
    expect(fake.servers[0]?.closed).toBe(true);
    expect(pool.idleCount()).toBe(0);
    await guestHttpRequest(pool.connect, get()).then(text);
    expect(fake.calls).toHaveLength(2);
  });

  it("closes after a close-delimited body", async () => {
    const fake = fakeConnect(async (server) => {
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\n\r\nuntil close");
      server.end();
    });
    const pool = createConnectionPool(fake.connect);
    const response = await guestHttpRequest(pool.connect, get());
    expect(response.framing).toBe("close");
    expect(await text(response)).toBe("until close");
    expect(fake.servers[0]?.closed).toBe(true);
    expect(pool.idleCount()).toBe(0);
  });

  it("closes when bytes follow the end of a Content-Length or chunked body", async () => {
    const { fake, pool } = scripted((i) =>
      i === 0 ? "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nokEXTRA" : "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\n\r\nEXTRA",
    );
    expect(await text(await guestHttpRequest(pool.connect, get()))).toBe("ok");
    expect(fake.servers[0]?.closed).toBe(true);
    const fake2 = fakeConnect(async (server) => {
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\n\r\nEXTRA");
    });
    const pool2 = createConnectionPool(fake2.connect);
    expect(await text(await guestHttpRequest(pool2.connect, get()))).toBe("ok");
    expect(fake2.servers[0]?.closed).toBe(true);
    expect(pool.idleCount() + pool2.idleCount()).toBe(0);
  });

  it("closes after a body that was cancelled part-way", async () => {
    const fake = fakeConnect(async (server) => {
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nhello");
    });
    const pool = createConnectionPool(fake.connect);
    const response = await guestHttpRequest(pool.connect, get());
    const reader = response.body!.getReader();
    expect(textOf((await reader.read()).value!)).toBe("hello");
    await reader.cancel();
    expect(fake.servers[0]?.closed).toBe(true);
    expect(pool.idleCount()).toBe(0);
  });

  it("closes a socket whose body was never read (the response is abandoned via abort)", async () => {
    const fake = fakeConnect(async (server) => {
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n");
    });
    const pool = createConnectionPool(fake.connect);
    const controller = new AbortController();
    const response = await guestHttpRequest(pool.connect, get(), { signal: controller.signal });
    expect(response.body).not.toBe(null);
    controller.abort();
    await settle();
    expect(fake.servers[0]?.closed).toBe(true);
    expect(pool.idleCount()).toBe(0);
  });

  it("closes after an error: early close mid-body, malformed answers, an aborted head", async () => {
    const early = fakeConnect(async (server) => {
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc");
      server.end();
    });
    const pool = createConnectionPool(early.connect);
    const response = await guestHttpRequest(pool.connect, get());
    expect((await errorOf(readAllBytes(response.body))).code).toBe("connection-closed");
    expect(pool.idleCount()).toBe(0);

    const malformed = fakeConnect(async (server) => answerNth(server, 1, "NOT HTTP\r\n\r\n"));
    const pool2 = createConnectionPool(malformed.connect);
    expect((await errorOf(guestHttpRequest(pool2.connect, get()))).code).toBe("malformed-response");
    expect(malformed.servers[0]?.closed).toBe(true);
    expect(pool2.idleCount()).toBe(0);

    const silent = fakeConnect();
    const pool3 = createConnectionPool(silent.connect);
    const controller = new AbortController();
    const pending = guestHttpRequest(pool3.connect, get(), { signal: controller.signal });
    await vi.waitFor(() => expect(silent.servers[0] && headsOn(silent.servers[0])).toBe(1));
    controller.abort();
    expect((await errorOf(pending)).code).toBe("aborted");
    expect(silent.servers[0]?.closed).toBe(true);
    expect(pool3.idleCount()).toBe(0);
  });

  it("closes an answer that came before the request body was fully sent", async () => {
    let more!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        more = controller;
        controller.enqueue(bytesOf("part"));
      },
    });
    const fake = fakeConnect(async (server) => {
      await server.waitFor("4\r\npart\r\n");
      server.send("HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\n\r\n");
    });
    const pool = createConnectionPool(fake.connect);
    const response = await guestHttpRequest(pool.connect, { port: 3000, method: "POST", target: "/", body });
    expect(response.status).toBe(413);
    await settle();
    expect(fake.servers[0]?.closed).toBe(true);
    expect(pool.idleCount()).toBe(0);
    more.close();
  });

  it("drops an idle socket the server closes, resets or writes to", async () => {
    for (const misbehave of [
      (server: FakeServer) => server.end(),
      (server: FakeServer) => server.reset(),
      (server: FakeServer) => server.send("HTTP/1.1 200 OK\r\n\r\nstray"),
    ]) {
      const { fake, pool } = scripted(() => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
      await guestHttpRequest(pool.connect, get()).then(text);
      expect(pool.idleCount()).toBe(1);
      misbehave(fake.servers[0]!);
      await vi.waitFor(() => expect(pool.idleCount()).toBe(0));
      expect(fake.servers[0]?.closed).toBe(true);
      expect(await guestHttpRequest(pool.connect, get()).then(text)).toBe("ok");
      expect(fake.calls).toHaveLength(2);
      pool.dispose();
    }
  });
});

describe("connection pool: stale sockets", () => {
  /** A guest whose first connection answers once and then dies when the next request arrives. */
  function dyingAfterFirst(die: (server: FakeServer) => void) {
    let connections = 0;
    const fake = fakeConnect(async (server) => {
      connections += 1;
      if (connections === 1) {
        await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nfirst");
        await vi.waitFor(() => expect(headsOn(server)).toBe(2));
        die(server);
        return;
      }
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nfresh");
    });
    return { fake, pool: createConnectionPool(fake.connect) };
  }

  it.each([
    ["closed", (server: FakeServer) => server.end()],
    ["reset", (server: FakeServer) => server.reset()],
  ])("retries an idempotent request once on a fresh connection when the reused one was %s", async (_name, die) => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      const { fake, pool } = dyingAfterFirst(die);
      await guestHttpRequest(pool.connect, get()).then(text);
      const retried = await guestHttpRequest(pool.connect, { port: 3000, method, target: "/again" });
      expect(retried.status).toBe(200);
      if (method !== "HEAD") expect(await text(retried)).toBe("fresh");
      expect(fake.calls).toHaveLength(2);
      expect(fake.servers[1]?.written()).toContain(`${method} /again HTTP/1.1`);
      pool.dispose();
    }
  });

  it("does not retry a POST whose request was already sent", async () => {
    const { fake, pool } = dyingAfterFirst((server) => server.end());
    await guestHttpRequest(pool.connect, get()).then(text);
    const error = await errorOf(guestHttpRequest(pool.connect, { port: 3000, method: "POST", target: "/", body: bytesOf("x=1") }));
    expect(error.code).toBe("connection-closed");
    expect(fake.calls).toHaveLength(1);
  });

  it("retries at most once", async () => {
    // Every connection answers its first request and dies on the next; the retry's fresh
    // connection dies at once too, and that error reaches the caller.
    let dials = 0;
    const fake = fakeConnect(async (server) => {
      dials += 1;
      if (dials === 1) {
        await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
        await vi.waitFor(() => expect(headsOn(server)).toBe(2));
      } else {
        await vi.waitFor(() => expect(headsOn(server)).toBe(1));
      }
      server.end();
    });
    const pool = createConnectionPool(fake.connect);
    await guestHttpRequest(pool.connect, get()).then(text);
    expect((await errorOf(guestHttpRequest(pool.connect, get()))).code).toBe("connection-closed");
    expect(fake.calls).toHaveLength(2);
    pool.dispose();
  });

  it("does not retry after part of an answer arrived", async () => {
    const fake = fakeConnect(async (server) => {
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
      await answerNth(server, 2, "HTTP/1.1 200 O");
      server.end();
    });
    const pool = createConnectionPool(fake.connect);
    await guestHttpRequest(pool.connect, get()).then(text);
    expect((await errorOf(guestHttpRequest(pool.connect, get()))).code).toBe("connection-closed");
    expect(fake.calls).toHaveLength(1);
  });
});

describe("connection pool: limits and draining", () => {
  it("keeps at most maxIdlePerPort idle sockets per port", async () => {
    const { fake, pool } = scripted(() => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok", { maxIdlePerPort: 2 });
    await Promise.all([1, 2, 3, 4].map(() => guestHttpRequest(pool.connect, get()).then(text)));
    expect(fake.calls).toHaveLength(4);
    expect(pool.idleCount(3000)).toBe(2);
    expect(fake.servers.filter((server) => server.closed)).toHaveLength(2);
    pool.dispose();
  });

  it("keeps at most maxIdleTotal idle sockets across ports, evicting the oldest", async () => {
    const { fake, pool } = scripted(() => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok", { maxIdleTotal: 2 });
    for (const port of [3000, 3001, 3002]) await guestHttpRequest(pool.connect, get("/", port)).then(text);
    expect(pool.idleCount()).toBe(2);
    expect(pool.idleCount(3000)).toBe(0);
    expect(fake.servers[0]?.closed).toBe(true);
    expect(pool.idleCount(3002)).toBe(1);
    pool.dispose();
  });

  it("closes idle sockets after idleTimeoutMs", async () => {
    const { fake, pool } = scripted(() => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok", { idleTimeoutMs: 30 });
    await guestHttpRequest(pool.connect, get()).then(text);
    expect(pool.idleCount()).toBe(1);
    await vi.waitFor(() => expect(fake.servers[0]?.closed).toBe(true));
    expect(pool.idleCount()).toBe(0);
  });

  it("defaults: 6 per port, 32 in total, 4 s idle", () => {
    const pool = createConnectionPool(fakeConnect().connect);
    expect(pool.limits).toEqual({ maxIdlePerPort: 6, maxIdleTotal: 32, idleTimeoutMs: 4_000 });
  });

  it("closePort drains a port's idle sockets and keeps in-flight ones from returning", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, pool } = scripted((i) => (i === 0 ? "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok" : null));
    await guestHttpRequest(pool.connect, get("/", 3000)).then(text);
    await guestHttpRequest(pool.connect, get("/", 3001)).then(text);
    // 3000's idle socket is taken out as if a request were using it.
    const busy = pool.acquire(3000);
    expect(busy).not.toBe(null);
    const fresh = fakeConnect(async (server) => {
      await gate;
      await answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    });
    const pool2 = createConnectionPool(fresh.connect);
    const inFlight = guestHttpRequest(pool2.connect, get());
    await vi.waitFor(() => expect(fresh.servers[0] && headsOn(fresh.servers[0])).toBe(1));
    // The port goes away while a request is in flight: its socket closes when it ends.
    expect(pool2.closePort(3000)).toBe(0);
    release();
    expect(await text(await inFlight)).toBe("ok");
    expect(fresh.servers[0]?.closed).toBe(true);
    expect(pool2.idleCount()).toBe(0);

    // The first pool: 3001's idle socket is drained, 3000's acquired one is not returned.
    expect(pool.closePort(3001)).toBe(1);
    expect(fake.servers[1]?.closed).toBe(true);
    expect(pool.closePort(3000)).toBe(0);
    expect(pool.release(busy!)).toBe(false);
    expect(fake.servers[0]?.closed).toBe(true);
    // The port works again afterwards, on new sockets.
    await guestHttpRequest(pool.connect, get("/", 3000)).then(text);
    expect(pool.idleCount(3000)).toBe(1);
    pool.dispose();
  });

  it("dispose closes every idle socket and stops pooling", async () => {
    const { fake, pool } = scripted(() => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    await guestHttpRequest(pool.connect, get("/", 3000)).then(text);
    await guestHttpRequest(pool.connect, get("/", 3001)).then(text);
    expect(pool.idleCount()).toBe(2);
    pool.dispose();
    expect(pool.idleCount()).toBe(0);
    expect(fake.servers.every((server) => server.closed)).toBe(true);
    await guestHttpRequest(pool.connect, get()).then(text);
    expect(fake.servers[2]?.closed).toBe(true);
    expect(pool.idleCount()).toBe(0);
  });

  it("keeps head timeout semantics on a reused socket", async () => {
    const { fake, pool } = scripted((i) => (i === 0 ? "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok" : null));
    await guestHttpRequest(pool.connect, get()).then(text);
    const error = await errorOf(guestHttpRequest(pool.connect, get(), { limits: { headTimeoutMs: 30 } }));
    expect(error.code).toBe("timeout");
    expect(fake.servers[0]?.closed).toBe(true);
    expect(fake.calls).toHaveLength(1);
  });
});

describe("installPortGateway: keep-alive wiring", () => {
  const registration: PreviewWorkerRegistration = {
    active: { postMessage: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined },
    installing: null,
    waiting: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const container: PreviewWorkerContainer = {
    register: () => Promise.resolve(registration),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };

  it("pools HTTP connections, drains a closed port and disposes the pool", async () => {
    const fake = fakeConnect(async (server) => answerNth(server, 1, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"));
    const result = await installPortGateway({ container, connect: fake.connect, window: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const pool = result.gateway.connections!;
    expect(pool.limits.maxIdlePerPort).toBe(6);
    await guestHttpRequest(pool.connect, get()).then(text);
    expect(pool.idleCount(3000)).toBe(1);
    expect(result.gateway.closePort(3000)).toBe(0);
    expect(pool.idleCount(3000)).toBe(0);
    expect(fake.servers[0]?.closed).toBe(true);
    result.gateway.dispose();
  });

  it("can be turned off", async () => {
    const result = await installPortGateway({ container, connect: fakeConnect().connect, window: null, connectionPool: false });
    expect(result.ok && result.gateway.connections).toBe(null);
  });
});
