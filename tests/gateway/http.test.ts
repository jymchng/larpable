import { afterEach, describe, expect, it, vi } from "vitest";

import { GuestConnectError } from "../../src/env/guest-connect";
import { GatewayError } from "../../src/gateway/errors";
import { guestHttpRequest, readAllBytes, serializeRequestHead } from "../../src/gateway/http";
import { bytesOf, fakeConnect, slices, textOf, type FakeServer } from "./fake-socket";

async function errorOf(promise: Promise<unknown>): Promise<GatewayError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GatewayError);
    return error as GatewayError;
  }
  throw new Error("expected a rejection");
}

function respond(server: FakeServer, text: string, sizes?: number[]) {
  const bytes = bytesOf(text);
  if (sizes === undefined) server.send(bytes);
  else for (const piece of slices(bytes, sizes)) server.send(piece.slice());
}

afterEach(() => {
  vi.useRealTimers();
});

describe("serializeRequestHead", () => {
  it("writes the request line, Host, the caller's headers and the framing", () => {
    const head = textOf(
      serializeRequestHead({
        method: "post",
        target: "/api?x=1",
        port: 3000,
        headers: [["content-type", "application/json"]],
        framing: { kind: "length", length: 7 },
      }),
    );
    expect(head).toBe(
      "POST /api?x=1 HTTP/1.1\r\nHost: localhost:3000\r\ncontent-type: application/json\r\n" +
        "Accept-Encoding: identity\r\nContent-Length: 7\r\nConnection: close\r\n\r\n",
    );
  });

  it("sends Content-Length: 0 for a bodiless POST and chunked for a stream", () => {
    expect(textOf(serializeRequestHead({ method: "PUT", target: "/", port: 1, headers: [], framing: { kind: "none" } }))).toContain(
      "Content-Length: 0\r\n",
    );
    expect(
      textOf(serializeRequestHead({ method: "POST", target: "/", port: 1, headers: [], framing: { kind: "chunked" } })),
    ).toContain("Transfer-Encoding: chunked\r\n");
    expect(textOf(serializeRequestHead({ method: "GET", target: "/", port: 1, headers: [], framing: { kind: "none" } }))).not.toContain(
      "Content-Length",
    );
  });

  it("refuses injectable methods, targets and headers", () => {
    const base = { port: 1, headers: [] as Array<[string, string]>, framing: { kind: "none" } as const };
    expect(() => serializeRequestHead({ ...base, method: "GET /x", target: "/" })).toThrow(/Invalid HTTP method/);
    expect(() => serializeRequestHead({ ...base, method: "GET", target: "http://evil/" })).toThrow(/Invalid request target/);
    expect(() => serializeRequestHead({ ...base, method: "GET", target: "/a b" })).toThrow(/Invalid request target/);
    expect(() => serializeRequestHead({ ...base, method: "GET", target: "/a#frag" })).toThrow(/Invalid request target/);
    expect(() =>
      serializeRequestHead({ ...base, method: "GET", target: "/", headers: [["x", "a\r\nInjected: 1"]] }),
    ).toThrow(/Invalid request header/);
    expect(() => serializeRequestHead({ ...base, method: "GET", target: "/", headers: [["a b", "1"]] })).toThrow(
      /Invalid request header/,
    );
  });

  it("replaces characters outside latin1 rather than mangling bytes", () => {
    const head = serializeRequestHead({ method: "GET", target: "/", port: 1, headers: [["x-name", "Zoë ☃"]], framing: { kind: "none" } });
    expect(new TextDecoder("latin1").decode(head)).toContain("x-name: Zoë ?\r\n");
  });
});

describe("guestHttpRequest", () => {
  it("sends a GET and streams a Content-Length body", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 11\r\n\r\nhello world");
    });
    const response = await guestHttpRequest(fake.connect, {
      port: 3000,
      method: "GET",
      target: "/hello?x=1",
      headers: { Accept: "text/plain", Cookie: "larpable-session=secret", "X-Larpable-Token": "t", Connection: "keep-alive" },
    });
    expect(response.status).toBe(200);
    expect(response.statusText).toBe("OK");
    expect(response.framing).toBe("length");
    expect(textOf(await readAllBytes(response.body))).toBe("hello world");

    const written = fake.servers[0]?.written() ?? "";
    expect(written.startsWith("GET /hello?x=1 HTTP/1.1\r\nHost: localhost:3000\r\n")).toBe(true);
    expect(written).toContain("accept: text/plain\r\n");
    expect(written).not.toMatch(/cookie|x-larpable|keep-alive/i);
    expect(written).toContain("Connection: close\r\n");
    expect(fake.calls[0]?.port).toBe(3000);
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it.each([[1], [2], [5], [17]])("parses a chunked response delivered in %i-byte reads", async (size) => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(
        server,
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\n\r\n" +
          "4\r\nWiki\r\n5\r\npedia\r\nE\r\n in\r\n\r\nchunks.\r\n0\r\n\r\n",
        [size],
      );
    });
    const response = await guestHttpRequest(fake.connect, { port: 8080, method: "GET", target: "/" });
    expect(response.framing).toBe("chunked");
    expect(response.headers.filter(([name]) => name === "set-cookie")).toEqual([
      ["set-cookie", "a=1"],
      ["set-cookie", "b=2"],
    ]);
    expect(textOf(await readAllBytes(response.body))).toBe("Wikipedia in\r\n\r\nchunks.");
  });

  it("delivers a chunked body incrementally (SSE) without waiting for the end", async () => {
    let server!: FakeServer;
    const fake = fakeConnect(async (s) => {
      server = s;
      await s.request();
      respond(s, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n");
      respond(s, "b\r\ndata: one\n\n\r\n");
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/events" });
    const reader = response.body!.getReader();
    expect(textOf((await reader.read()).value!)).toBe("data: one\n\n");
    respond(server, "b\r\ndata: two\n\n\r\n");
    expect(textOf((await reader.read()).value!)).toBe("data: two\n\n");
    respond(server, "0\r\n\r\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("reads until close when the response has no framing", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.0 200 OK\r\n\r\npart one, ");
      respond(server, "part two");
      server.end();
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" });
    expect(response.framing).toBe("close");
    expect(textOf(await readAllBytes(response.body))).toBe("part one, part two");
  });

  it("returns no body for HEAD, 204 and 304 and closes the socket", async () => {
    for (const [method, status] of [
      ["HEAD", "200 OK\r\nContent-Length: 50"],
      ["GET", "204 No Content"],
      ["GET", "304 Not Modified\r\nContent-Length: 50"],
    ] as const) {
      const fake = fakeConnect(async (server) => {
        await server.request();
        respond(server, `HTTP/1.1 ${status}\r\n\r\n`);
      });
      const response = await guestHttpRequest(fake.connect, { port: 3000, method, target: "/" });
      expect(response.body).toBeNull();
      expect(response.framing).toBe("none");
      expect(fake.servers[0]?.closed).toBe(true);
    }
  });

  it("skips interim 1xx responses, even in the same read as the final one", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 103 Early Hints\r\nLink: </a.css>\r\n\r\nHTTP/1.1 100 Continue\r\n\r\n");
      respond(server, "HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\nok");
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "POST", target: "/", body: bytesOf("x") });
    expect(response.status).toBe(201);
    expect(textOf(await readAllBytes(response.body))).toBe("ok");
  });

  it("sends a byte body with Content-Length", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request(7);
      respond(server, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    });
    await guestHttpRequest(fake.connect, {
      port: 3000,
      method: "POST",
      target: "/submit",
      headers: [["content-type", "text/plain"], ["content-length", "999"]],
      body: bytesOf("payload").buffer as ArrayBuffer,
    });
    const written = fake.servers[0]?.written() ?? "";
    expect(written).toContain("Content-Length: 7\r\n");
    expect(written).not.toContain("999");
    expect(written.endsWith("\r\n\r\npayload")).toBe(true);
  });

  it("drops an empty body on GET", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 204 No Content\r\n\r\n");
    });
    await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/", body: new Uint8Array(0) });
    expect(fake.servers[0]?.written()).not.toContain("Content-Length");
  });

  it("streams a ReadableStream body chunked", async () => {
    const fake = fakeConnect(async (server) => {
      await server.waitFor("0\r\n\r\n");
      respond(server, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf("abc"));
        controller.enqueue(new Uint8Array(0));
        controller.enqueue(bytesOf("defgh"));
        controller.close();
      },
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "PUT", target: "/up", body });
    expect(textOf(await readAllBytes(response.body))).toBe("ok");
    const written = fake.servers[0]?.written() ?? "";
    expect(written).toContain("Transfer-Encoding: chunked\r\n");
    expect(written.endsWith("\r\n\r\n3\r\nabc\r\n5\r\ndefgh\r\n0\r\n\r\n")).toBe(true);
  });

  it("refuses a byte body over the limit before connecting", async () => {
    const fake = fakeConnect();
    const error = await errorOf(
      guestHttpRequest(
        fake.connect,
        { port: 3000, method: "POST", target: "/", body: new Uint8Array(11) },
        { limits: { maxRequestBodyBytes: 10 } },
      ),
    );
    expect(error.code).toBe("too-large");
    expect(fake.calls).toHaveLength(0);
  });

  it("stops a streamed body at the limit", async () => {
    const fake = fakeConnect();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(8));
      },
    });
    const error = await errorOf(
      guestHttpRequest(fake.connect, { port: 3000, method: "POST", target: "/", body }, { limits: { maxRequestBodyBytes: 20 } }),
    );
    expect(error.code).toBe("too-large");
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it("answers despite an upload error when the server already responded", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 413 Payload Too Large\r\nContent-Length: 3\r\n\r\nbig");
    });
    let failSource!: (error: Error) => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf("x"));
        failSource = (error) => controller.error(error);
      },
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "POST", target: "/", body });
    expect(response.status).toBe(413);
    failSource(new Error("upload broke"));
    expect(textOf(await readAllBytes(response.body))).toBe("big");
  });

  it("validates the port and the request before connecting", async () => {
    const fake = fakeConnect();
    expect((await errorOf(guestHttpRequest(fake.connect, { port: 0, method: "GET", target: "/" }))).code).toBe("invalid-port");
    expect((await errorOf(guestHttpRequest(fake.connect, { port: 70_000, method: "GET", target: "/" }))).code).toBe(
      "invalid-port",
    );
    expect((await errorOf(guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "x" }))).code).toBe(
      "invalid-request",
    );
    expect(
      (await errorOf(guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/", headers: { "x-a": "1\n2" } })))
        .code,
    ).toBe("invalid-request");
    expect(fake.calls).toHaveLength(0);
  });

  it("turns a refused connection into connection-refused with a useful message", async () => {
    const fake = fakeConnect(undefined, { refuse: [3999] });
    const error = await errorOf(guestHttpRequest(fake.connect, { port: 3999, method: "GET", target: "/" }));
    expect(error.code).toBe("connection-refused");
    expect(error.message).toContain("3999");
  });

  it("wraps an unknown connect failure", async () => {
    const error = await errorOf(
      guestHttpRequest(() => Promise.reject(new Error("vsock gone")), { port: 3000, method: "GET", target: "/" }),
    );
    expect(error.code).toBe("failed");
    expect(error.message).toBe("vsock gone");
    const typed = await errorOf(
      guestHttpRequest(() => Promise.reject(new GuestConnectError("timeout", "slow", 3000)), {
        port: 3000,
        method: "GET",
        target: "/",
      }),
    );
    expect(typed.code).toBe("timeout");
  });

  it("refuses an already-aborted signal without connecting", async () => {
    const fake = fakeConnect();
    const controller = new AbortController();
    controller.abort();
    const error = await errorOf(
      guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }, { signal: controller.signal }),
    );
    expect(error.code).toBe("aborted");
    expect(fake.calls).toHaveLength(0);
  });

  it("aborts while waiting for the head and closes the socket", async () => {
    const fake = fakeConnect();
    const controller = new AbortController();
    const pending = guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }, { signal: controller.signal });
    await vi.waitFor(() => expect(fake.servers).toHaveLength(1));
    await fake.servers[0]!.request();
    controller.abort();
    expect((await errorOf(pending)).code).toBe("aborted");
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it("aborts while connecting, and closes a socket that connects afterwards", async () => {
    const pair = await import("./fake-socket").then((m) => m.fakeSocketPair());
    let resolveConnect!: (socket: typeof pair.socket) => void;
    const connect = () =>
      new Promise<typeof pair.socket>((resolve) => {
        resolveConnect = resolve;
      });
    const controller = new AbortController();
    const pending = guestHttpRequest(connect, { port: 3000, method: "GET", target: "/" }, { signal: controller.signal });
    controller.abort();
    expect((await errorOf(pending)).code).toBe("aborted");
    resolveConnect(pair.socket);
    await vi.waitFor(() => expect(pair.server.closed).toBe(true));
  });

  it("aborts mid-body: the stream errors and the socket closes", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n");
    });
    const controller = new AbortController();
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }, { signal: controller.signal });
    const reader = response.body!.getReader();
    expect(textOf((await reader.read()).value!)).toBe("abc");
    const next = reader.read();
    controller.abort();
    await expect(next).rejects.toMatchObject({ code: "aborted" });
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it("cancelling the body closes the socket", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\n\r\nstreaming forever");
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" });
    await response.body!.cancel("navigated away");
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it("reports a connection closed before any answer", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      server.end();
    });
    const error = await errorOf(guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }));
    expect(error.code).toBe("connection-closed");
    expect(error.message).toContain("without answering");
  });

  it("reports a connection closed in the middle of the head", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nContent-");
      server.end();
    });
    const error = await errorOf(guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }));
    expect(error.code).toBe("connection-closed");
    expect(error.message).toContain("middle of its response headers");
  });

  it("errors the body when a Content-Length body ends early", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n12345");
      server.end();
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" });
    const error = await errorOf(readAllBytes(response.body));
    expect(error.code).toBe("connection-closed");
    expect(error.message).toContain("after 5 of 10 body bytes");
  });

  it("errors the body when a chunked body ends before the last chunk", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n");
      server.end();
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" });
    const error = await errorOf(readAllBytes(response.body));
    expect(error.code).toBe("connection-closed");
    expect(error.message).toContain("last chunk");
  });

  it("errors the body on a reset and on malformed chunks", async () => {
    const reset = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n12");
      server.reset();
    });
    const response = await guestHttpRequest(reset.connect, { port: 3000, method: "GET", target: "/" });
    expect((await errorOf(readAllBytes(response.body))).code).toBe("failed");

    const malformed = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nxyz\r\n");
    });
    const bad = await guestHttpRequest(malformed.connect, { port: 3000, method: "GET", target: "/" });
    expect((await errorOf(readAllBytes(bad.body))).code).toBe("malformed-response");
    expect(malformed.servers[0]?.closed).toBe(true);
  });

  it("ignores bytes after a Content-Length body", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nokEXTRA");
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" });
    expect(textOf(await readAllBytes(response.body))).toBe("ok");
  });

  it("rejects malformed responses and conflicting lengths", async () => {
    const garbage = fakeConnect(async (server) => {
      await server.request();
      respond(server, "SSH-2.0-OpenSSH_9.6\r\n\r\n");
    });
    expect((await errorOf(guestHttpRequest(garbage.connect, { port: 22, method: "GET", target: "/" }))).code).toBe(
      "malformed-response",
    );
    expect(garbage.servers[0]?.closed).toBe(true);

    const conflicting = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\nab");
    });
    expect((await errorOf(guestHttpRequest(conflicting.connect, { port: 3000, method: "GET", target: "/" }))).code).toBe(
      "malformed-response",
    );
  });

  it("refuses an upgrade", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n");
    });
    const error = await errorOf(guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/ws" }));
    expect(error.code).toBe("upgrade-not-supported");
  });

  it("refuses an oversized response head", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, `HTTP/1.1 200 OK\r\nX-Big: ${"a".repeat(200)}\r\n\r\n`);
    });
    const error = await errorOf(
      guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }, { limits: { maxHeaderBytes: 100 } }),
    );
    expect(error.code).toBe("too-large");
  });

  it("times out waiting for the head", async () => {
    vi.useFakeTimers();
    const fake = fakeConnect();
    const pending = guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }, { limits: { headTimeoutMs: 1000 } });
    const caught = errorOf(pending);
    await vi.advanceTimersByTimeAsync(1001);
    const error = await caught;
    expect(error.code).toBe("timeout");
    expect(error.message).toContain("within 1 s");
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it("times out a silent body, but not a slow reader", async () => {
    vi.useFakeTimers();
    const fake = fakeConnect(async (server) => {
      await server.request();
      respond(server, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\na\r\n");
    });
    const response = await guestHttpRequest(fake.connect, { port: 3000, method: "GET", target: "/" }, { limits: { idleTimeoutMs: 500 } });
    const reader = response.body!.getReader();
    expect(textOf((await reader.read()).value!)).toBe("a");
    // The consumer dawdles: not the server's silence.
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.servers[0]?.closed).toBe(false);
    const next = reader.read().then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(501);
    expect(await next).toMatchObject({ code: "timeout" });
    expect(fake.servers[0]?.closed).toBe(true);
  });
});

describe("readAllBytes", () => {
  it("returns empty bytes for no body and enforces a cap", async () => {
    expect((await readAllBytes(null)).length).toBe(0);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6));
        controller.enqueue(new Uint8Array(6));
        controller.close();
      },
    });
    expect((await errorOf(readAllBytes(body, 10))).code).toBe("too-large");
  });
});
