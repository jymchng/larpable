import { afterEach, describe, expect, it } from "vitest";

import { CookieJar } from "../../src/gateway/cookies";
import {
  DEFAULT_WEBSOCKET_BRIDGE_LIMITS,
  WS_OPEN_MESSAGE,
  attachWebSocketBridge,
  isOwnFrame,
  parseOpenRequest,
  type BridgeMessageEvent,
  type BridgePort,
  type BridgeWindow,
  type WebSocketBridge,
  type WebSocketBridgeOptions,
} from "../../src/gateway/ws-bridge";
import { CLOSE, OPCODE, parseClosePayload } from "../../src/gateway/websocket-frames";
import { fakeConnect, type FakeConnect, type FakeServer } from "./fake-socket";
import { acceptUpgrade, clientFrames, serverClose, serverFrame, serverText, until, waitForClientFrames } from "./fake-ws-server";

const ORIGIN = "https://app.test";
const decoder = new TextDecoder();

class FakeWindow implements BridgeWindow {
  readonly location = { origin: ORIGIN };
  readonly listeners = new Set<(event: BridgeMessageEvent) => void>();
  addEventListener(_type: "message", listener: (event: BridgeMessageEvent) => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: "message", listener: (event: BridgeMessageEvent) => void) {
    this.listeners.delete(listener);
  }
  dispatch(event: BridgeMessageEvent) {
    for (const listener of this.listeners) listener(event);
  }
}

/** The shim's end of one tunnel: a real MessageChannel. */
interface ShimEnd {
  port: MessagePort;
  received: Array<Record<string, unknown>>;
  next(t: string, count?: number): Promise<Record<string, unknown>>;
}

const opened: MessagePort[] = [];
const bridges: WebSocketBridge[] = [];

afterEach(() => {
  for (const bridge of bridges.splice(0)) bridge.dispose();
  for (const port of opened.splice(0)) port.close();
});

function setup(options: Partial<WebSocketBridgeOptions> & { accept?: boolean; fake?: FakeConnect } = {}) {
  const win = new FakeWindow();
  const servers: FakeServer[] = [];
  const fake =
    options.fake ??
    fakeConnect((server) => {
      servers.push(server);
      if (options.accept !== false) void acceptUpgrade(server, { headers: ["Set-Cookie: sid=42; Path=/"] });
    });
  const frame = { parent: win, closed: false };
  const bridge = attachWebSocketBridge({
    connect: fake.connect,
    window: win,
    socketLimits: { pingIntervalMs: 0 },
    ...options,
  });
  bridges.push(bridge);

  const open = (overrides: Record<string, unknown> = {}, event: Partial<BridgeMessageEvent> = {}): ShimEnd => {
    const channel = new MessageChannel();
    opened.push(channel.port1, channel.port2);
    const received: Array<Record<string, unknown>> = [];
    channel.port1.addEventListener("message", (message) => received.push(message.data as Record<string, unknown>));
    channel.port1.start();
    win.dispatch({
      data: { type: WS_OPEN_MESSAGE, version: 1, id: "s1", url: "ws://localhost:3001/ws", port: 3001, path: "/ws?x=1", protocols: [], ...overrides },
      origin: ORIGIN,
      source: frame,
      ports: [channel.port2 as unknown as BridgePort],
      ...event,
    });
    return {
      port: channel.port1,
      received,
      async next(t, count = 1) {
        await until(() => received.filter((each) => each.t === t).length >= count);
        return received.filter((each) => each.t === t)[count - 1] as Record<string, unknown>;
      },
    };
  };
  return { win, fake, servers, bridge, frame, open };
}

describe("parseOpenRequest", () => {
  const good = { type: WS_OPEN_MESSAGE, version: 1, id: "a", port: 3000, path: "/", protocols: ["x"] };
  it("accepts a well-formed request", () => {
    expect(parseOpenRequest(good)).toEqual({ id: "a", port: 3000, path: "/", protocols: ["x"] });
    expect(parseOpenRequest({ ...good, protocols: undefined })).toEqual({ id: "a", port: 3000, path: "/", protocols: [] });
  });
  const bad: Array<[string, unknown]> = [
    ["null", null],
    ["a string", "x"],
    ["another type", { ...good, type: "other" }],
    ["another version", { ...good, version: 2 }],
    ["no id", { ...good, id: "" }],
    ["a long id", { ...good, id: "x".repeat(200) }],
    ["port 0", { ...good, port: 0 }],
    ["port 70000", { ...good, port: 70000 }],
    ["a string port", { ...good, port: "3000" }],
    ["a relative path", { ...good, path: "ws" }],
    ["a path with a space", { ...good, path: "/a b" }],
    ["a path with a fragment", { ...good, path: "/a#b" }],
    ["protocols not a list", { ...good, protocols: "x" }],
    ["a non-string protocol", { ...good, protocols: [1] }],
    ["too many protocols", { ...good, protocols: Array.from({ length: 40 }, (_, i) => `p${String(i)}`) }],
  ];
  for (const [name, value] of bad) {
    it(`refuses ${name}`, () => {
      expect(parseOpenRequest(value)).toBeNull();
    });
  }
});

describe("isOwnFrame", () => {
  it("accepts frames at any depth and windows the owner opened", () => {
    const owner = {};
    const child = { parent: owner };
    const grandchild = { parent: child };
    expect(isOwnFrame(owner, child)).toBe(true);
    expect(isOwnFrame(owner, grandchild)).toBe(true);
    expect(isOwnFrame(owner, { parent: null, opener: owner })).toBe(true);
  });
  it("refuses the owner itself, strangers and hostile proxies", () => {
    const owner = {};
    const top = {} as { parent?: unknown };
    top.parent = top;
    expect(isOwnFrame(owner, owner)).toBe(false);
    expect(isOwnFrame(owner, null)).toBe(false);
    expect(isOwnFrame(owner, "x")).toBe(false);
    expect(isOwnFrame(owner, top)).toBe(false);
    expect(isOwnFrame(owner, { parent: undefined })).toBe(false);
    const throwing = Object.defineProperty({}, "parent", {
      get() {
        throw new Error("cross-origin");
      },
    });
    expect(isOwnFrame(owner, throwing)).toBe(false);
    // a cycle that never reaches the owner
    const a: { parent?: unknown } = {};
    const b = { parent: a };
    a.parent = b;
    expect(isOwnFrame(owner, a)).toBe(false);
  });
});

describe("attachWebSocketBridge", () => {
  it("tunnels a WebSocket end to end: open, messages both ways, server close", async () => {
    const env = setup();
    const shim = env.open({ protocols: ["chat"] });
    expect((await shim.next("accepted")).t).toBe("accepted");
    expect(await shim.next("open")).toEqual({ t: "open", protocol: "", extensions: "" });
    const server = env.servers[0] as FakeServer;
    const head = server.written();
    expect(head).toMatch(/^GET \/ws\?x=1 HTTP\/1\.1\r\nHost: localhost:3001\r\n/);
    expect(head).toContain("Origin: http://localhost:3001\r\n");
    expect(head).toContain("Sec-WebSocket-Protocol: chat\r\n");
    expect(env.bridge.active()).toBe(1);

    server.send(serverText("hello"));
    expect(await shim.next("message")).toEqual({ t: "message", data: "hello", bytes: 5 });
    server.send(serverFrame(OPCODE.binary, new Uint8Array([1, 2, 3])));
    const binary = await shim.next("message", 2);
    expect(binary.data).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(binary.data as ArrayBuffer)]).toEqual([1, 2, 3]);
    expect(binary.bytes).toBe(3);

    shim.port.postMessage({ t: "send", data: "ping" });
    const buffer = new Uint8Array([7, 7]).buffer;
    shim.port.postMessage({ t: "send", data: buffer }, [buffer]);
    shim.port.postMessage({ t: "send", data: 42 }); // ignored
    expect((await shim.next("sent")).bytes).toBe(4);
    expect((await shim.next("sent", 2)).bytes).toBe(2);
    const frames = await waitForClientFrames(server, 2);
    expect(decoder.decode(frames[0]?.payload)).toBe("ping");
    expect([...(frames[1]?.payload ?? [])]).toEqual([7, 7]);

    server.send(serverClose(4001, "bye"));
    expect(await shim.next("close")).toEqual({ t: "close", code: 4001, reason: "bye", wasClean: true });
    expect(env.bridge.active()).toBe(0);
  });

  it("shares the per-port cookie jar: sends its cookie, stores Set-Cookie from the 101", async () => {
    const jar = new CookieJar();
    jar.store(["a=1; Path=/"], "/");
    const jars = new Map([[3001, jar]]);
    const env = setup({ jars });
    const shim = env.open();
    await shim.next("open");
    expect(env.servers[0]?.written()).toContain("Cookie: a=1\r\n");
    expect(jar.header("/")).toBe("a=1; sid=42");
  });

  it("creates a jar for a port it has not seen", async () => {
    const jars = new Map<number, CookieJar>();
    const env = setup({ jars });
    const shim = env.open();
    await shim.next("open");
    expect(jars.get(3001)?.header("/")).toBe("sid=42");
  });

  it("ignores another origin and frames that are not its own, closing their port", async () => {
    const env = setup();
    const foreign = env.open({}, { origin: "https://evil.test" });
    const stranger = env.open({}, { source: { parent: null } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(foreign.received).toEqual([]);
    expect(stranger.received).toEqual([]);
    expect(env.fake.calls).toHaveLength(0);
  });

  it("ignores malformed messages and messages without a port", () => {
    const env = setup();
    env.win.dispatch({ data: { type: "other" }, origin: ORIGIN, source: env.frame, ports: [] });
    env.win.dispatch({
      data: { type: WS_OPEN_MESSAGE, version: 1, id: "x", port: 3001, path: "/" },
      origin: ORIGIN,
      source: env.frame,
      ports: [],
    });
    expect(env.fake.calls).toHaveLength(0);
  });

  it("refuses a port the gateway does not allow, without dialling", async () => {
    const errors: string[] = [];
    const env = setup({ isPortAllowed: (port) => port !== 3001, onError: (message) => errors.push(message) });
    const shim = env.open();
    expect(String((await shim.next("error")).message)).toMatch(/not a forwarded port/);
    expect(await shim.next("close")).toMatchObject({ code: CLOSE.abnormal, wasClean: false });
    expect(env.fake.calls).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it("treats a throwing isPortAllowed as a refusal", async () => {
    const env = setup({
      isPortAllowed: () => {
        throw new Error("discovery down");
      },
    });
    const shim = env.open();
    await shim.next("close");
    expect(env.fake.calls).toHaveLength(0);
  });

  it("reports a refused connection as error + 1006", async () => {
    const env = setup({ fake: fakeConnect(undefined, { refuse: [3001] }) });
    const shim = env.open();
    expect(String((await shim.next("error")).message)).toMatch(/Nothing is listening on port 3001/);
    expect(await shim.next("close")).toMatchObject({ code: CLOSE.abnormal, wasClean: false });
  });

  it("reports a failed handshake", async () => {
    const env = setup({
      fake: fakeConnect(async (server) => {
        await server.request();
        server.send("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
      }),
    });
    const shim = env.open();
    expect(String((await shim.next("error")).message)).toMatch(/400/);
  });

  it("limits sockets per frame and in total", async () => {
    const env = setup({ limits: { maxSocketsPerFrame: 2, maxSockets: 3 } });
    const a = env.open();
    const b = env.open();
    const c = env.open();
    await a.next("open");
    await b.next("open");
    expect(String((await c.next("error")).message)).toMatch(/Too many WebSockets/);
    await c.next("close");
    const otherFrame = { parent: env.win, closed: false };
    const d = env.open({}, { source: otherFrame });
    await d.next("open");
    const e = env.open({}, { source: { parent: env.win, closed: false } });
    expect(String((await e.next("error")).message)).toMatch(/Too many/);
  });

  it("a close while connecting cancels the connection", async () => {
    const env = setup({ accept: false });
    const shim = env.open();
    await shim.next("accepted");
    await until(() => env.fake.calls.length === 1);
    shim.port.postMessage({ t: "close" });
    expect(await shim.next("close")).toMatchObject({ code: CLOSE.abnormal, wasClean: false });
    await until(() => env.servers[0]?.closed === true);
  });

  it("a frame close starts the closing handshake with the frame's code", async () => {
    const env = setup();
    const shim = env.open();
    await shim.next("open");
    shim.port.postMessage({ t: "close", code: 3001, reason: "done" });
    const server = env.servers[0] as FakeServer;
    const frames = await waitForClientFrames(server, 1);
    expect(parseClosePayload(frames[0]?.payload ?? new Uint8Array())).toEqual({ code: 3001, reason: "done" });
    server.send(serverClose(3001, "done"));
    expect(await shim.next("close")).toEqual({ t: "close", code: 3001, reason: "done", wasClean: true });
  });

  it("a frame close with a code a page may not send becomes 1000", async () => {
    const env = setup();
    const shim = env.open();
    await shim.next("open");
    shim.port.postMessage({ t: "close", code: 1011, reason: 5 });
    const frames = await waitForClientFrames(env.servers[0] as FakeServer, 1);
    expect(parseClosePayload(frames[0]?.payload ?? new Uint8Array()).code).toBe(1000);
  });

  it("a going-away close (pagehide) ends the tunnel at once", async () => {
    const env = setup();
    const shim = env.open();
    await shim.next("open");
    shim.port.postMessage({ t: "close", code: CLOSE.goingAway, reason: "" });
    await until(() => env.bridge.active() === 0);
    const frames = await waitForClientFrames(env.servers[0] as FakeServer, 1);
    expect(parseClosePayload(frames[0]?.payload ?? new Uint8Array()).code).toBe(CLOSE.goingAway);
  });

  it("applies credit backpressure until the frame acks", async () => {
    const env = setup({ limits: { creditBytes: 4 } });
    const shim = env.open();
    await shim.next("open");
    const server = env.servers[0] as FakeServer;
    server.send(serverText("aaaaa"));
    server.send(serverText("bbbbb"));
    await shim.next("message");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(shim.received.filter((each) => each.t === "message")).toHaveLength(1);
    shim.port.postMessage({ t: "ack", bytes: "x" }); // ignored
    shim.port.postMessage({ t: "ack", bytes: 5 });
    expect((await shim.next("message", 2)).data).toBe("bbbbb");
  });

  it("closePort ends every tunnel to that port", async () => {
    const env = setup();
    const shim = env.open();
    await shim.next("open");
    expect(env.bridge.closePort(3999)).toBe(0);
    expect(env.bridge.closePort(3001)).toBe(1);
    expect(await shim.next("close")).toMatchObject({ code: CLOSE.goingAway, wasClean: false });
    await until(() => env.servers[0]?.closed === true);
  });

  it("sweeps tunnels whose frame was removed", async () => {
    const env = setup({ limits: { sweepIntervalMs: 10 } });
    const shim = env.open();
    await shim.next("open");
    env.frame.closed = true;
    expect(await shim.next("close")).toMatchObject({ code: CLOSE.goingAway });
    expect(env.bridge.active()).toBe(0);
  });

  it("treats a frame whose `closed` throws as gone", async () => {
    const env = setup({ limits: { sweepIntervalMs: 10 } });
    const source = Object.defineProperty({ parent: env.win }, "closed", {
      get() {
        throw new Error("dead");
      },
    });
    const shim = env.open({}, { source });
    await shim.next("close");
  });

  it("a port `close` event ends the tunnel", async () => {
    const env = setup();
    const shim = env.open();
    await shim.next("open");
    shim.port.close();
    await until(() => env.bridge.active() === 0);
    await until(() => env.servers[0]?.closed === true);
  });

  it("dispose closes everything and stops listening", async () => {
    const env = setup();
    const shim = env.open();
    await shim.next("open");
    env.bridge.dispose();
    env.bridge.dispose();
    expect(await shim.next("close")).toMatchObject({ code: CLOSE.goingAway });
    expect(env.win.listeners.size).toBe(0);
    const frames = await waitForClientFrames(env.servers[0] as FakeServer, 1);
    expect(frames[0]?.opcode).toBe(OPCODE.close);
  });

  it("a frame that disappears while connecting gets no socket", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const env = setup({
      fake: fakeConnect(async (server) => {
        await gate;
        await acceptUpgrade(server);
      }),
    });
    const shim = env.open();
    await until(() => env.fake.calls.length === 1);
    env.bridge.closePort(3001);
    await shim.next("close");
    release();
    await until(() => env.fake.servers[0]?.closed === true);
  });

  it("an onError that throws does not break the tunnel", async () => {
    const env = setup({
      isPortAllowed: () => false,
      onError: () => {
        throw new Error("reporter bug");
      },
    });
    const shim = env.open();
    await shim.next("close");
  });

  it("has sensible defaults", () => {
    expect(DEFAULT_WEBSOCKET_BRIDGE_LIMITS).toMatchObject({ maxSocketsPerFrame: 32, maxSockets: 256, creditBytes: 8 * 1024 * 1024 });
    expect(clientFrames).toBeTypeOf("function");
  });
});
