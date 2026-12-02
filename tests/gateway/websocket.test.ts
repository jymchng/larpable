import { afterEach, describe, expect, it, vi } from "vitest";

import { GatewayError } from "../../src/gateway/errors";
import {
  DEFAULT_GUEST_WEBSOCKET_LIMITS,
  openGuestWebSocket,
  truncateCloseReason,
  type GuestWebSocketCloseEvent,
} from "../../src/gateway/websocket";
import { CLOSE, OPCODE, parseClosePayload } from "../../src/gateway/websocket-frames";
import { fakeConnect, type FakeServer } from "./fake-socket";
import {
  acceptUpgrade,
  clientFrames,
  serverClose,
  serverFrame,
  serverText,
  until,
  waitForClientFrames,
} from "./fake-ws-server";

const decoder = new TextDecoder();

async function errorOf(promise: Promise<unknown>): Promise<GatewayError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GatewayError);
    return error as GatewayError;
  }
  throw new Error("expected a rejection");
}

/** Open a socket against a fake server that accepts; returns both ends and collected events. */
async function opened(options: Parameters<typeof acceptUpgrade>[1] = {}, limits = {}) {
  let server!: FakeServer;
  const fake = fakeConnect((s) => {
    server = s;
    void acceptUpgrade(s, options);
  });
  const socket = await openGuestWebSocket(fake.connect, { port: 3001, target: "/ws?x=1", limits: { pingIntervalMs: 0, ...limits } });
  const messages: Array<string | Uint8Array> = [];
  const closes: GuestWebSocketCloseEvent[] = [];
  return { socket, server, messages, closes, fake };
}

function startCollecting(target: Awaited<ReturnType<typeof opened>>) {
  target.socket.start({
    onMessage: (data) => {
      target.messages.push(data);
    },
    onClose: (event) => {
      target.closes.push(event);
    },
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("openGuestWebSocket: the handshake", () => {
  it("sends the upgrade with Host, Origin and cookie, and reports the agreed protocol", async () => {
    let head = "";
    const fake = fakeConnect(async (server) => {
      head = await acceptUpgrade(server, { protocol: "vite-hmr", headers: ["Set-Cookie: s=1; Path=/"] });
    });
    const socket = await openGuestWebSocket(fake.connect, {
      port: 5173,
      target: "/?token=abc",
      protocols: ["vite-hmr", "other"],
      origin: "http://localhost:5173",
      cookie: "a=b",
      limits: { pingIntervalMs: 0 },
    });
    expect(head).toMatch(/^GET \/\?token=abc HTTP\/1\.1\r\nHost: localhost:5173\r\n/);
    expect(head).toContain("Upgrade: websocket\r\n");
    expect(head).toContain("Sec-WebSocket-Version: 13\r\n");
    expect(head).toContain("Sec-WebSocket-Protocol: vite-hmr, other\r\n");
    expect(head).toContain("Origin: http://localhost:5173\r\n");
    expect(head).toContain("Cookie: a=b\r\n");
    expect(socket.protocol).toBe("vite-hmr");
    expect(socket.extensions).toBe("");
    expect(socket.setCookies).toEqual(["s=1; Path=/"]);
    expect(socket.state).toBe("open");
    expect(fake.calls[0]?.port).toBe(5173);
    socket.abort();
  });

  it("refuses a non-101 answer with handshake-failed", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      server.send("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
    });
    const error = await errorOf(openGuestWebSocket(fake.connect, { port: 3001, target: "/nope" }));
    expect(error.code).toBe("handshake-failed");
    expect(error.message).toMatch(/404/);
    expect(fake.servers[0]?.closed).toBe(true);
  });

  it("skips interim 1xx answers before the 101", async () => {
    const fake = fakeConnect(async (server) => {
      server.send("HTTP/1.1 100 Continue\r\n\r\n");
      await acceptUpgrade(server);
    });
    const socket = await openGuestWebSocket(fake.connect, { port: 3001, target: "/" });
    expect(socket.state).toBe("open");
    socket.abort();
  });

  it("skips an interim answer that arrives in the same read as the 101", async () => {
    const fake = fakeConnect(async (server) => {
      const head = await server.request();
      const key = /sec-websocket-key: ([^\r\n]+)/i.exec(head)?.[1] ?? "";
      const { computeAcceptKey } = await import("../../src/gateway/websocket-handshake");
      server.send(
        `HTTP/1.1 103 Early Hints\r\nLink: </x>\r\n\r\nHTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: upgrade\r\nSec-WebSocket-Accept: ${await computeAcceptKey(key)}\r\n\r\n`,
      );
    });
    const socket = await openGuestWebSocket(fake.connect, { port: 3001, target: "/" });
    expect(socket.state).toBe("open");
    socket.abort();
  });

  it("refuses a wrong accept key", async () => {
    const fake = fakeConnect((server) => void acceptUpgrade(server, { badAccept: true }));
    const error = await errorOf(openGuestWebSocket(fake.connect, { port: 3001, target: "/" }));
    expect(error.code).toBe("handshake-failed");
  });

  it("maps connect failures and bad input", async () => {
    const refused = fakeConnect(undefined, { refuse: [3001] });
    expect((await errorOf(openGuestWebSocket(refused.connect, { port: 3001, target: "/" }))).code).toBe("connection-refused");
    expect((await errorOf(openGuestWebSocket(refused.connect, { port: 0, target: "/" }))).code).toBe("invalid-port");
    expect((await errorOf(openGuestWebSocket(refused.connect, { port: 3001, target: "no-slash" }))).code).toBe("invalid-request");
    expect((await errorOf(openGuestWebSocket(refused.connect, { port: 3001, target: "/", protocols: ["a b"] }))).code).toBe(
      "invalid-request",
    );
    const aborted = new AbortController();
    aborted.abort();
    expect((await errorOf(openGuestWebSocket(refused.connect, { port: 3001, target: "/", signal: aborted.signal }))).code).toBe(
      "aborted",
    );
  });

  it("reports a server that closes before answering", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      server.end();
    });
    const error = await errorOf(openGuestWebSocket(fake.connect, { port: 3001, target: "/" }));
    expect(error.code).toBe("connection-closed");
  });

  it("times out a server that never answers, and closes the socket", async () => {
    const fake = fakeConnect();
    const error = await errorOf(openGuestWebSocket(fake.connect, { port: 3001, target: "/", limits: { handshakeTimeoutMs: 30 } }));
    expect(error.code).toBe("timeout");
    await until(() => fake.servers[0]?.closed === true);
  });

  it("cancels a pending handshake on abort", async () => {
    const fake = fakeConnect();
    const controller = new AbortController();
    const pending = openGuestWebSocket(fake.connect, { port: 3001, target: "/", signal: controller.signal });
    await until(() => fake.servers.length === 1);
    controller.abort();
    expect((await errorOf(pending)).code).toBe("aborted");
  });

  it("closes a socket that connects after the caller gave up", async () => {
    let release!: () => void;
    let closed = false;
    const connect = () =>
      new Promise<never>((resolve) => {
        release = () =>
          resolve({
            readable: new ReadableStream(),
            writable: new WritableStream(),
            close: async () => {
              closed = true;
            },
          } as never);
      });
    const error = await errorOf(openGuestWebSocket(connect, { port: 3001, target: "/", limits: { handshakeTimeoutMs: 20 } }));
    expect(error.code).toBe("timeout");
    release();
    await until(() => closed);
  });

  it("enforces the response head limit", async () => {
    const fake = fakeConnect(async (server) => {
      await server.request();
      server.send(`HTTP/1.1 101 OK\r\nX: ${"a".repeat(200)}\r\n`);
    });
    const error = await errorOf(openGuestWebSocket(fake.connect, { port: 3001, target: "/", limits: { maxHeaderBytes: 64 } }));
    expect(error.code).toBe("too-large");
  });

  it("has sensible defaults", () => {
    expect(DEFAULT_GUEST_WEBSOCKET_LIMITS.maxMessageBytes).toBe(16 * 1024 * 1024);
    expect(DEFAULT_GUEST_WEBSOCKET_LIMITS.handshakeTimeoutMs).toBe(30_000);
  });
});

describe("GuestWebSocket: messages", () => {
  it("delivers a message sent with the 101 head, then later text and binary", async () => {
    const target = await opened({ trailing: serverText("hello") });
    startCollecting(target);
    await until(() => target.messages.length === 1);
    expect(target.messages[0]).toBe("hello");
    target.server.send(serverFrame(OPCODE.binary, new Uint8Array([1, 2, 3])));
    // fragmented text with a ping in between
    target.server.send(serverFrame(OPCODE.text, "ab", false));
    target.server.send(serverFrame(OPCODE.ping, "p"));
    target.server.send(serverFrame(OPCODE.continuation, "cd", true));
    await until(() => target.messages.length === 3);
    expect([...(target.messages[1] as Uint8Array)]).toEqual([1, 2, 3]);
    expect(target.messages[2]).toBe("abcd");
    const pong = (await waitForClientFrames(target.server, 1)).find((frame) => frame.opcode === OPCODE.pong);
    expect(decoder.decode(pong?.payload)).toBe("p");
    target.socket.abort();
  });

  it("sends masked text and binary frames and tracks bufferedAmount", async () => {
    const target = await opened();
    startCollecting(target);
    const sending = target.socket.send("hi");
    expect(target.socket.bufferedAmount).toBeGreaterThan(0);
    await sending;
    await target.socket.send(new Uint8Array([9, 8]));
    const frames = await waitForClientFrames(target.server, 2);
    expect(frames.map((frame) => frame.opcode)).toEqual([OPCODE.text, OPCODE.binary]);
    expect(frames.every((frame) => frame.masked)).toBe(true);
    expect(decoder.decode(frames[0]?.payload)).toBe("hi");
    expect([...(frames[1]?.payload ?? [])]).toEqual([9, 8]);
    expect(target.socket.bufferedAmount).toBe(0);
    target.socket.abort();
  });

  it("applies backpressure: the next read waits for the handler", async () => {
    const target = await opened();
    let release!: () => void;
    const seen: string[] = [];
    target.socket.start({
      onMessage: (data) => {
        seen.push(data as string);
        if (seen.length === 1) return new Promise<void>((resolve) => (release = resolve));
        return undefined;
      },
      onClose: () => undefined,
    });
    target.server.send(serverText("one"));
    await until(() => seen.length === 1);
    target.server.send(serverText("two"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen).toEqual(["one"]);
    release();
    await until(() => seen.length === 2);
    target.socket.abort();
  });

  it("survives a handler that throws", async () => {
    const target = await opened();
    const seen: unknown[] = [];
    target.socket.start({
      onMessage: (data) => {
        seen.push(data);
        throw new Error("consumer bug");
      },
      onClose: () => undefined,
    });
    target.server.send(serverText("a"));
    target.server.send(serverText("b"));
    await until(() => seen.length === 2);
    target.socket.abort();
  });

  it("refuses to send when not open, and an oversized message closes with 1009", async () => {
    const target = await opened({}, { maxMessageBytes: 4 });
    startCollecting(target);
    await expect(target.socket.send("12345")).rejects.toMatchObject({ code: "too-large" });
    await until(() => target.closes.length === 1);
    expect(target.closes[0]).toMatchObject({ code: CLOSE.tooBig, wasClean: false });
    const close = clientFrames(target.server).find((frame) => frame.opcode === OPCODE.close);
    expect(parseClosePayload(close?.payload ?? new Uint8Array()).code).toBe(CLOSE.tooBig);
    await expect(target.socket.send("x")).rejects.toMatchObject({ code: "connection-closed" });
  });

  it("start() twice is an error", async () => {
    const target = await opened();
    startCollecting(target);
    expect(() => startCollecting(target)).toThrow(/already/);
    target.socket.abort();
  });
});

describe("GuestWebSocket: closing", () => {
  it("echoes a server close and reports its code and reason as clean", async () => {
    const target = await opened();
    startCollecting(target);
    target.server.send(serverClose(4001, "server says bye"));
    await until(() => target.closes.length === 1);
    expect(target.closes[0]).toEqual({ code: 4001, reason: "server says bye", wasClean: true });
    const echo = clientFrames(target.server).find((frame) => frame.opcode === OPCODE.close);
    expect(parseClosePayload(echo?.payload ?? new Uint8Array()).code).toBe(4001);
    expect(target.socket.state).toBe("closed");
    expect(target.server.closed).toBe(true);
  });

  it("echoes an empty close as empty and reports 1005", async () => {
    const target = await opened();
    startCollecting(target);
    target.server.send(serverFrame(OPCODE.close));
    await until(() => target.closes.length === 1);
    expect(target.closes[0]).toEqual({ code: CLOSE.noStatus, reason: "", wasClean: true });
    const echo = clientFrames(target.server).find((frame) => frame.opcode === OPCODE.close);
    expect(echo?.payload.length).toBe(0);
  });

  it("client close: sends the code, waits for the server's close, drops data meanwhile", async () => {
    const target = await opened();
    startCollecting(target);
    target.socket.close(3000, "bye");
    expect(target.socket.state).toBe("closing");
    target.socket.close(); // no-op
    const frames = await waitForClientFrames(target.server, 1);
    expect(parseClosePayload(frames[0]?.payload ?? new Uint8Array())).toEqual({ code: 3000, reason: "bye" });
    target.server.send(serverText("late"));
    target.server.send(serverClose(3000, "bye"));
    await until(() => target.closes.length === 1);
    expect(target.messages).toEqual([]);
    expect(target.closes[0]).toEqual({ code: 3000, reason: "bye", wasClean: true });
  });

  it("client close with an invalid code sends 1000; a too-long reason is cut", async () => {
    const target = await opened();
    startCollecting(target);
    target.socket.close(1006, "é".repeat(100));
    const frames = await waitForClientFrames(target.server, 1);
    const parsed = parseClosePayload(frames[0]?.payload ?? new Uint8Array());
    expect(parsed.code).toBe(1000);
    expect(new TextEncoder().encode(parsed.reason).length).toBeLessThanOrEqual(123);
    target.server.end();
    await until(() => target.closes.length === 1);
    expect(target.closes[0]?.wasClean).toBe(false);
  });

  it("client close times out when the server never answers", async () => {
    const target = await opened({}, { closeTimeoutMs: 20 });
    startCollecting(target);
    target.socket.close();
    await until(() => target.closes.length === 1);
    expect(target.closes[0]).toEqual({ code: CLOSE.abnormal, reason: "", wasClean: false });
  });

  it("a connection that just ends is 1006, not clean; a reset too", async () => {
    const ended = await opened();
    startCollecting(ended);
    ended.server.end();
    await until(() => ended.closes.length === 1);
    expect(ended.closes[0]).toEqual({ code: CLOSE.abnormal, reason: "", wasClean: false });

    const reset = await opened();
    startCollecting(reset);
    reset.server.reset();
    await until(() => reset.closes.length === 1);
    expect(reset.closes[0]?.code).toBe(CLOSE.abnormal);
  });

  it("a close before start() is reported on start()", async () => {
    const target = await opened();
    target.socket.abort(4000, "early");
    startCollecting(target);
    expect(target.closes).toEqual([{ code: 4000, reason: "early", wasClean: false }]);
  });

  it("aborting the signal ends an open connection", async () => {
    let server!: FakeServer;
    const fake = fakeConnect((s) => {
      server = s;
      void acceptUpgrade(s);
    });
    const controller = new AbortController();
    const socket = await openGuestWebSocket(fake.connect, { port: 1, target: "/", signal: controller.signal, limits: { pingIntervalMs: 0 } });
    const closes: GuestWebSocketCloseEvent[] = [];
    socket.start({ onMessage: () => undefined, onClose: (event) => closes.push(event) });
    controller.abort();
    expect(closes[0]?.code).toBe(CLOSE.abnormal);
    await until(() => server.closed);
  });

  it("onClose fires exactly once", async () => {
    const target = await opened();
    startCollecting(target);
    target.socket.abort();
    target.socket.abort();
    target.server.send(serverClose(1000));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(target.closes).toHaveLength(1);
  });
});

describe("GuestWebSocket: protocol violations", () => {
  const cases: Array<[string, Uint8Array, number]> = [
    ["a masked server frame → 1002", new Uint8Array([0x81, 0x81, 1, 2, 3, 4, 0x41]), CLOSE.protocolError],
    ["a reserved opcode → 1002", new Uint8Array([0x83, 0x00]), CLOSE.protocolError],
    ["invalid UTF-8 text → 1007", new Uint8Array([0x81, 0x02, 0xc3, 0x28]), CLOSE.invalidPayload],
  ];
  for (const [name, bytes, code] of cases) {
    it(name, async () => {
      const target = await opened();
      startCollecting(target);
      target.server.send(bytes);
      await until(() => target.closes.length === 1);
      expect(target.closes[0]).toMatchObject({ code, wasClean: false });
      const close = clientFrames(target.server).find((frame) => frame.opcode === OPCODE.close);
      expect(parseClosePayload(close?.payload ?? new Uint8Array()).code).toBe(code);
      expect(target.server.closed).toBe(true);
    });
  }

  it("a message over the limit → 1009", async () => {
    const target = await opened({}, { maxMessageBytes: 8 });
    startCollecting(target);
    target.server.send(serverText("0123456789"));
    await until(() => target.closes.length === 1);
    expect(target.closes[0]?.code).toBe(CLOSE.tooBig);
  });
});

describe("GuestWebSocket: keep-alive", () => {
  it("pings after silence and fails a server that never answers", async () => {
    const target = await opened({}, { pingIntervalMs: 40, pingTimeoutMs: 40 });
    startCollecting(target);
    const frames = await waitForClientFrames(target.server, 1);
    expect(frames[0]?.opcode).toBe(OPCODE.ping);
    await until(() => target.closes.length === 1);
    expect(target.closes[0]?.code).toBe(CLOSE.abnormal);
    expect(target.closes[0]?.reason).toMatch(/stopped answering/);
  });

  it("a pong (any traffic) keeps the connection alive", async () => {
    const target = await opened({}, { pingIntervalMs: 40, pingTimeoutMs: 60 });
    startCollecting(target);
    for (let round = 0; round < 3; round += 1) {
      await waitForClientFrames(target.server, round + 1);
      target.server.send(serverFrame(OPCODE.pong));
    }
    expect(target.closes).toEqual([]);
    target.socket.abort();
  });
});

describe("truncateCloseReason", () => {
  it("keeps short reasons and cuts long ones on a character boundary", () => {
    expect(truncateCloseReason("ok")).toBe("ok");
    const cut = truncateCloseReason("€".repeat(60));
    expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(123);
    expect(cut).toBe("€".repeat(41));
  });
});
