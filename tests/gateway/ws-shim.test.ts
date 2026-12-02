/**
 * The preview WebSocket shim (`public/preview-ws-shim.js`): a classic script injected into
 * every HTML document on a `/__preview__/port-N/` route that tunnels `new WebSocket()` to the
 * Larpable page over a MessageChannel.
 *
 * Importing the file runs its auto-install on jsdom's `window` (top === window, no opener, not
 * a port route). jsdom has no MessageChannel and cannot transfer ports, so the tests then call
 * the exported-by-marker `install()` on stand-in windows built from jsdom's DOM classes, Node's
 * real MessageChannel, and a fake bridge as `top` that speaks the bridge side of the protocol.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../public/preview-ws-shim.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const shim = (window as Any).__larpableWsShim as { version: number; install: (win: Any) => boolean };

/** Bridge-side end of one tunnelled socket. */
interface Conn {
  open: Any;
  origin: string;
  port: MessagePort;
  received: Any[];
  send(message: Any, transfer?: Transferable[]): void;
}

class FakeBridge {
  conns: Conn[] = [];
  postMessage(open: Any, origin: string, transfer: Any[]): void {
    const port = transfer[0] as MessagePort;
    const conn: Conn = {
      open,
      origin,
      port,
      received: [],
      send(message, list) {
        port.postMessage(message, list ?? []);
      },
    };
    port.onmessage = (ev: MessageEvent) => conn.received.push(ev.data);
    this.conns.push(conn);
  }
  get last(): Conn {
    const conn = this.conns[this.conns.length - 1];
    if (!conn) throw new Error("no connection");
    return conn;
  }
}

class FakeNative {
  static instances: FakeNative[] = [];
  args: unknown[];
  constructor(...args: unknown[]) {
    this.args = args;
    FakeNative.instances.push(this);
  }
}

interface WinOptions {
  href?: string;
  top?: Any;
  opener?: Any;
  extra?: Record<string, unknown>;
}

function makeWin(options: WinOptions = {}): Any {
  const href = options.href ?? "https://app.test/__preview__/port-3000/app/index.html";
  const loc = new URL(href);
  const events = new window.EventTarget();
  const win: Any = {
    location: { origin: loc.origin, host: loc.host, pathname: loc.pathname, href },
    document: { baseURI: href },
    opener: options.opener ?? null,
    WebSocket: FakeNative,
    MessageChannel: globalThis.MessageChannel,
    EventTarget: window.EventTarget,
    Event: window.Event,
    MessageEvent: window.MessageEvent,
    CloseEvent: window.CloseEvent,
    Blob: window.Blob,
    FileReader: window.FileReader,
    DOMException: window.DOMException,
    TextEncoder,
    URL,
    crypto: globalThis.crypto,
    console: { warn: vi.fn() },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    addEventListener: events.addEventListener.bind(events),
    dispatch: (type: string) => events.dispatchEvent(new window.Event(type)),
    ...options.extra,
  };
  win.top = "top" in options ? options.top : win;
  return win;
}

function setup(options: WinOptions = {}) {
  const bridge = new FakeBridge();
  const win = makeWin({ top: bridge, ...options });
  expect(shim.install(win)).toBe(true);
  return { win, bridge, WS: win.WebSocket as Any };
}

/** Let MessagePort deliveries (and microtasks) run. */
async function tick(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error("condition never became true");
}

function record(ws: Any): Any[] {
  const log: Any[] = [];
  for (const type of ["open", "message", "error", "close"]) {
    ws.addEventListener(type, (ev: Any) => log.push(ev));
  }
  return log;
}

async function openSocket(url = "/ws", protocols?: Any) {
  const ctx = setup();
  const ws = protocols === undefined ? new ctx.WS(url) : new ctx.WS(url, protocols);
  const log = record(ws);
  const conn = ctx.bridge.last;
  conn.send({ t: "accepted" });
  conn.send({ t: "open", protocol: "", extensions: "" });
  await until(() => ws.readyState === 1);
  return { ...ctx, ws, log, conn };
}

afterEach(() => {
  vi.useRealTimers();
  FakeNative.instances = [];
});

describe("install", () => {
  it("auto-installs on the real window behind a non-enumerable marker", () => {
    expect(window.WebSocket.name).toBe("WebSocket");
    expect(Object.keys(window)).not.toContain("__larpableWsShim");
    expect(shim.version).toBe(1);
    expect(Object.isFrozen(shim)).toBe(true);
  });

  it("is idempotent", () => {
    const { win, WS } = setup();
    expect(shim.install(win)).toBe(false);
    expect(win.WebSocket).toBe(WS);
    expect(shim.install(window)).toBe(false);
  });

  it("exposes the constants on the class and the prototype", () => {
    const { WS } = setup();
    const ws = new WS("/ws");
    for (const [name, value] of [
      ["CONNECTING", 0],
      ["OPEN", 1],
      ["CLOSING", 2],
      ["CLOSED", 3],
    ] as const) {
      expect(WS[name]).toBe(value);
      expect(ws[name]).toBe(value);
    }
    expect(ws).toBeInstanceOf(WS);
    expect(ws instanceof window.EventTarget).toBe(true);
  });

  it("keeps native sockets instanceof the replaced constructor", () => {
    const { WS } = setup();
    const native = new WS("wss://example.com/socket");
    expect(native).toBeInstanceOf(FakeNative);
    expect(native instanceof WS).toBe(true);
    expect({} instanceof WS).toBe(false);
  });

  it("works without a native WebSocket for tunnelled URLs", () => {
    const bridge = new FakeBridge();
    const win = makeWin({ top: bridge, extra: { WebSocket: undefined } });
    shim.install(win);
    expect({} instanceof win.WebSocket).toBe(false);
    expect(new win.WebSocket("/ws")).toBeInstanceOf(win.WebSocket);
  });
});

describe("URL mapping", () => {
  const cases: [string, string, number, string, string?][] = [
    // [frame href, constructor url, port, path, resolved url]
    ["https://app.test/__preview__/port-3000/app/", "/ws", 3000, "/ws", "wss://app.test/ws"],
    ["https://app.test/__preview__/port-3000/app/", "ws", 3000, "/app/ws", "wss://app.test/__preview__/port-3000/app/ws"],
    ["https://app.test/__preview__/port-3000/", "ws", 3000, "/ws", "wss://app.test/__preview__/port-3000/ws"],
    ["https://app.test/__preview__/port-3000/", "https://app.test/hmr?t=1", 3000, "/hmr?t=1", "wss://app.test/hmr?t=1"],
    ["http://app.test/__preview__/port-3000/", "http://app.test/x", 3000, "/x", "ws://app.test/x"],
    ["https://app.test/__preview__/port-3000/", "wss://app.test/__preview__/port-5173/hmr?a=b", 5173, "/hmr?a=b"],
    ["https://app.test/__preview__/port-3000/", "wss://app.test/__preview__/port-5173", 5173, "/"],
    ["https://app.test/", "wss://app.test/__preview__/port-5173/x", 5173, "/x"],
    ["https://app.test/__preview__/port-3000/", "ws://localhost:3001/socket?x=1", 3001, "/socket?x=1"],
    ["https://app.test/__preview__/port-3000/", "ws://localhost/", 80, "/"],
    ["https://app.test/__preview__/port-3000/", "wss://localhost/", 443, "/"],
    ["https://app.test/__preview__/port-3000/", "ws://127.0.0.1:8080/a", 8080, "/a"],
    ["https://app.test/__preview__/port-3000/", "http://127.0.0.1:8080/a", 8080, "/a"],
    ["https://app.test/__preview__/port-3000/", "ws://[::1]:9000/b", 9000, "/b"],
    ["https://app.test/__preview__/port-3000/", "wss://[::1]/b", 443, "/b"],
    // A port-like path that is not a valid port falls back to the frame's port.
    ["https://app.test/__preview__/port-3000/", "/__preview__/port-0/x", 3000, "/__preview__/port-0/x"],
    ["https://app.test/__preview__/port-3000/", "/__preview__/port-70000/x", 3000, "/__preview__/port-70000/x"],
  ];

  it.each(cases)("frame %s, url %s → port %i path %s", (href, url, port, path, resolved) => {
    const { WS, bridge } = setup({ href });
    const ws = new WS(url);
    const open = bridge.last.open;
    expect(open).toMatchObject({ type: "larpable:ws:open", version: 1, port, path, protocols: [] });
    expect(typeof open.id).toBe("string");
    expect(open.id.length).toBeGreaterThan(0);
    expect(open.url).toBe(ws.url);
    if (resolved) expect(ws.url).toBe(resolved);
    expect(bridge.last.origin).toBe(new URL(href).origin);
  });

  it.each([
    ["https://app.test/__preview__/port-3000/", "wss://example.com/socket"],
    ["https://app.test/__preview__/port-3000/", "ws://192.168.1.2:3000/"],
    ["https://app.test/", "/ws"],
    ["https://app.test/__preview__/port-0/", "/ws"],
    ["https://app.test/__preview__/port-099/", "/ws"],
  ])("frame %s, url %s → native", (href, url) => {
    const { WS, bridge } = setup({ href });
    const ws = new WS(url, ["a"]);
    expect(ws).toBeInstanceOf(FakeNative);
    expect(ws.args).toEqual([new URL(url, href).href.replace(/^http/, "ws"), ["a"]]);
    expect(bridge.conns).toHaveLength(0);
    const bare = new WS(url);
    expect(bare.args).toHaveLength(1);
  });

  it.each(["ftp://localhost/", "javascript:alert(1)", "ws://localhost/#frag", "/ws#", "http://[bad"])(
    "rejects %s with SyntaxError",
    (url) => {
      const { WS } = setup();
      expect(() => new WS(url)).toThrow(expect.objectContaining({ name: "SyntaxError" }));
    },
  );

  it("requires an argument", () => {
    const { WS } = setup();
    expect(() => new WS()).toThrow(TypeError);
  });

  it("uses crypto.randomUUID when present and a fallback id otherwise", () => {
    const a = setup();
    new a.WS("/ws");
    const b = setup({ extra: { crypto: undefined } });
    new b.WS("/ws");
    expect(a.bridge.last.open.id).not.toBe(b.bridge.last.open.id);
    expect(b.bridge.last.open.id).toMatch(/^[a-z0-9]+$/);
  });
});

describe("protocols", () => {
  it("accepts a string or an array and forwards them", () => {
    const { WS, bridge } = setup();
    new WS("/ws", "chat");
    expect(bridge.last.open.protocols).toEqual(["chat"]);
    new WS("/ws", ["v1.json", "v2+cbor"]);
    expect(bridge.last.open.protocols).toEqual(["v1.json", "v2+cbor"]);
    new WS("/ws", []);
    expect(bridge.last.open.protocols).toEqual([]);
    new WS("/ws", null);
    expect(bridge.last.open.protocols).toEqual(["null"]);
  });

  it.each([[""], ["a b"], [["ok", "bad,comma"]], [["dup", "dup"]], [["é"]], [{}]])(
    "rejects %j",
    (protocols) => {
      const { WS } = setup();
      expect(() => new WS("/ws", protocols)).toThrow(expect.objectContaining({ name: "SyntaxError" }));
    },
  );
});

describe("lifecycle", () => {
  it("goes CONNECTING → OPEN with open events through on* and listeners", async () => {
    const { WS, bridge } = setup();
    const ws = new WS("ws://localhost:3001/");
    const order: string[] = [];
    let self: unknown;
    ws.addEventListener("open", () => order.push("listener-before"));
    ws.onopen = function (this: unknown) {
      self = this;
      order.push("onopen");
    };
    ws.addEventListener("open", () => order.push("listener-after"));
    expect(ws.readyState).toBe(0);
    expect(ws.protocol).toBe("");
    expect(ws.extensions).toBe("");
    expect(ws.bufferedAmount).toBe(0);
    bridge.last.send({ t: "accepted" });
    bridge.last.send({ t: "open", protocol: "chat", extensions: "permessage-deflate" });
    await until(() => ws.readyState === 1);
    expect(order).toEqual(["listener-before", "onopen", "listener-after"]);
    expect(self).toBe(ws);
    expect(ws.protocol).toBe("chat");
    expect(ws.extensions).toBe("permessage-deflate");
  });

  it("treats a malformed open as empty protocol/extensions and ignores a second open", async () => {
    const { WS, bridge } = setup();
    const ws = new WS("/ws");
    const log = record(ws);
    bridge.last.send({ t: "open" });
    bridge.last.send({ t: "open", protocol: "x" });
    bridge.last.send(null);
    bridge.last.send({ t: "bogus" });
    await tick();
    expect(ws.readyState).toBe(1);
    expect(ws.protocol).toBe("");
    expect(log.map((e: Any) => e.type)).toEqual(["open"]);
  });

  it("follows EventHandler semantics for on* attributes", async () => {
    const { ws, conn } = await openSocket();
    const calls: string[] = [];
    expect(ws.onmessage).toBeNull();
    const first = () => calls.push("first");
    ws.onmessage = first;
    ws.addEventListener("message", () => calls.push("listener"));
    ws.onmessage = () => calls.push("second"); // keeps its original slot
    expect(ws.onmessage).not.toBe(first);
    conn.send({ t: "message", data: "a", bytes: 1 });
    await until(() => calls.length === 2);
    expect(calls).toEqual(["second", "listener"]);

    calls.length = 0;
    ws.onmessage = null;
    ws.onmessage = "not a function";
    expect(ws.onmessage).toBeNull();
    ws.onmessage = () => calls.push("readded"); // now after the listener
    conn.send({ t: "message", data: "b", bytes: 1 });
    await until(() => calls.length === 2);
    expect(calls).toEqual(["listener", "readded"]);
  });

  it("delivers text and binary messages and acks each after dispatch", async () => {
    const order: string[] = [];
    class SpyChannel extends MessageChannel {
      constructor() {
        super();
        const post = this.port1.postMessage.bind(this.port1);
        this.port1.postMessage = (message: Any, transfer?: Any) => {
          if (message.t === "ack") order.push(`ack ${message.bytes}`);
          post(message, transfer);
        };
      }
    }
    const bridge = new FakeBridge();
    const win = makeWin({ top: bridge, extra: { MessageChannel: SpyChannel } });
    shim.install(win);
    const ws = new win.WebSocket("ws://localhost:3001/x");
    const log = record(ws);
    const conn = bridge.last;
    conn.send({ t: "open" });
    await until(() => ws.readyState === 1);
    const seen: Any[] = [];
    ws.onmessage = (ev: Any) => {
      seen.push(ev.data);
      order.push(`message ${seen.length}`);
    };

    conn.send({ t: "message", data: "hello", bytes: 5 });
    const buf = new Uint8Array([1, 2, 3]).buffer;
    conn.send({ t: "message", data: buf, bytes: 3 }, [buf]);
    await until(() => conn.received.length === 2);
    expect(conn.received).toEqual([
      { t: "ack", bytes: 5 },
      { t: "ack", bytes: 3 },
    ]);
    expect(order).toEqual(["message 1", "ack 5", "message 2", "ack 3"]);
    expect(seen[0]).toBe("hello");
    expect(seen[1]).toBeInstanceOf(window.Blob);
    expect(seen[1].size).toBe(3);
    const messages = log.filter((e: Any) => e.type === "message");
    expect(messages[0]).toBeInstanceOf(window.MessageEvent);
    expect(messages[0].origin).toBe("ws://localhost:3001");

    ws.binaryType = "arraybuffer";
    ws.binaryType = "nonsense";
    expect(ws.binaryType).toBe("arraybuffer");
    const buf2 = new Uint8Array([9, 8]).buffer;
    conn.send({ t: "message", data: buf2, bytes: 2 }, [buf2]);
    await until(() => seen.length === 3);
    expect(Object.prototype.toString.call(seen[2])).toBe("[object ArrayBuffer]");
    expect([...new Uint8Array(seen[2])]).toEqual([9, 8]);
  });

  it("defaults binaryType to blob", () => {
    const { WS } = setup();
    expect(new WS("/ws").binaryType).toBe("blob");
  });

  it("fires error events and warns once", async () => {
    const { ws, conn, log, win } = await openSocket();
    ws.onerror = vi.fn();
    conn.send({ t: "error", message: "guest refused" });
    conn.send({ t: "error", message: "again" });
    await until(() => log.filter((e: Any) => e.type === "error").length === 2);
    expect(ws.onerror).toHaveBeenCalledTimes(2);
    expect(win.console.warn).toHaveBeenCalledTimes(1);
    expect(win.console.warn.mock.calls[0][0]).toContain("guest refused");
    expect(ws.readyState).toBe(1);
  });

  it("closes on the bridge's close, closes the port and ignores later messages", async () => {
    const { ws, conn, log } = await openSocket();
    const onclose = vi.fn();
    ws.onclose = onclose;
    conn.send({ t: "close", code: 4001, reason: "bye", wasClean: true });
    await until(() => ws.readyState === 3);
    const close = log.find((e: Any) => e.type === "close");
    expect(close).toBeInstanceOf(window.CloseEvent);
    expect(close).toMatchObject({ code: 4001, reason: "bye", wasClean: true });
    expect(onclose).toHaveBeenCalledTimes(1);
    conn.send({ t: "message", data: "late", bytes: 4 });
    await tick();
    expect(log.filter((e: Any) => e.type === "message")).toHaveLength(0);
    expect(conn.received).toEqual([]);
  });

  it("fills defaults for a malformed close", async () => {
    const { ws, conn, log } = await openSocket();
    conn.send({ t: "close" });
    await until(() => ws.readyState === 3);
    expect(log.at(-1)).toMatchObject({ code: 1005, reason: "", wasClean: false });
  });

  it("builds a plain Event when CloseEvent is missing", async () => {
    const bridge = new FakeBridge();
    const win = makeWin({ top: bridge, extra: { CloseEvent: undefined } });
    shim.install(win);
    const ws = new win.WebSocket("/ws");
    const log = record(ws);
    bridge.last.send({ t: "close", code: 1000, reason: "", wasClean: true });
    await until(() => ws.readyState === 3);
    expect(log[0]).toBeInstanceOf(window.Event);
    expect(log[0]).toMatchObject({ type: "close", code: 1000, reason: "", wasClean: true });
  });

  it("drops messages that arrive while CLOSING but still acks them", async () => {
    const { ws, conn, log } = await openSocket();
    ws.close();
    expect(ws.readyState).toBe(2);
    conn.send({ t: "message", data: "x", bytes: 1 });
    await until(() => conn.received.length === 2);
    expect(conn.received).toEqual([{ t: "close" }, { t: "ack", bytes: 1 }]);
    expect(log.filter((e: Any) => e.type === "message")).toHaveLength(0);
  });
});

describe("send", () => {
  it("throws InvalidStateError while CONNECTING", () => {
    const { WS } = setup();
    const ws = new WS("/ws");
    expect(() => ws.send("x")).toThrow(expect.objectContaining({ name: "InvalidStateError" }));
  });

  it("sends strings, ArrayBuffers, views (only the viewed bytes, copied) and DataViews", async () => {
    const { ws, conn } = await openSocket();
    const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const ab = new Uint8Array([7, 7]).buffer;
    ws.send("héllo"); // 6 UTF-8 bytes
    ws.send(ab);
    ws.send(backing.subarray(2, 5));
    ws.send(new DataView(backing.buffer, 6, 2));
    ws.send(42);
    expect(ws.bufferedAmount).toBe(6 + 2 + 3 + 2 + 2);
    // The caller's buffers are untouched (copies were transferred).
    expect(ab.byteLength).toBe(2);
    expect(backing.byteLength).toBe(8);
    await until(() => conn.received.length === 5);
    const [s, a, v, d, n] = conn.received;
    expect(s).toEqual({ t: "send", data: "héllo" });
    expect([...new Uint8Array(a.data)]).toEqual([7, 7]);
    expect(v.data.byteLength).toBe(3);
    expect([...new Uint8Array(v.data)]).toEqual([2, 3, 4]);
    expect([...new Uint8Array(d.data)]).toEqual([6, 7]);
    expect(n).toEqual({ t: "send", data: "42" });
  });

  it("keeps a Blob ahead of a later string (FileReader path)", async () => {
    const { ws, conn } = await openSocket();
    ws.send(new window.Blob([new Uint8Array([1, 2, 3])]));
    ws.send("after");
    ws.close(1000, "done");
    expect(ws.bufferedAmount).toBe(3 + 5);
    await until(() => conn.received.length === 3);
    expect([...new Uint8Array(conn.received[0].data)]).toEqual([1, 2, 3]);
    expect(conn.received[1]).toEqual({ t: "send", data: "after" });
    expect(conn.received[2]).toEqual({ t: "close", code: 1000, reason: "done" });
  });

  it("reads Blobs with arrayBuffer() when available and skips unreadable ones", async () => {
    const { ws, conn } = await openSocket();
    const good = new window.Blob(["xx"]);
    (good as Any).arrayBuffer = () => Promise.resolve(new Uint8Array([5, 6]).buffer);
    const bad = new window.Blob(["yy"]);
    (bad as Any).arrayBuffer = () => Promise.reject(new Error("unreadable"));
    ws.send(good);
    ws.send(bad);
    ws.send("tail");
    await until(() => conn.received.length === 2);
    expect([...new Uint8Array(conn.received[0].data)]).toEqual([5, 6]);
    expect(conn.received[1]).toEqual({ t: "send", data: "tail" });
    await tick();
    expect(conn.received).toHaveLength(2);
  });

  it("rejects a FileReader failure without blocking the queue", async () => {
    class FailingReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      error = new Error("nope");
      readAsArrayBuffer() {
        setImmediate(() => this.onerror?.());
      }
    }
    const bridge = new FakeBridge();
    const win = makeWin({ top: bridge, extra: { FileReader: FailingReader } });
    shim.install(win);
    const ws = new win.WebSocket("/ws");
    bridge.last.send({ t: "open" });
    await until(() => ws.readyState === 1);
    ws.send(new window.Blob(["zz"]));
    ws.send("next");
    await until(() => bridge.last.received.length === 1);
    expect(bridge.last.received[0]).toEqual({ t: "send", data: "next" });
  });

  it("decreases bufferedAmount on sent, never below zero", async () => {
    const { ws, conn } = await openSocket();
    ws.send("abcd");
    expect(ws.bufferedAmount).toBe(4);
    conn.send({ t: "sent", bytes: 3 });
    await until(() => ws.bufferedAmount === 1);
    conn.send({ t: "sent", bytes: 10 });
    conn.send({ t: "sent" });
    await until(() => ws.bufferedAmount === 0);
    await tick();
    expect(ws.bufferedAmount).toBe(0);
  });

  it("discards data after close but still counts it in bufferedAmount", async () => {
    const { ws, conn } = await openSocket();
    ws.close();
    ws.send("abc");
    ws.send(new Uint8Array(4));
    ws.send(new window.Blob(["12345"]));
    expect(ws.bufferedAmount).toBe(3 + 4 + 5);
    conn.send({ t: "close", code: 1000, reason: "", wasClean: true });
    await until(() => ws.readyState === 3);
    ws.send("z");
    expect(ws.bufferedAmount).toBe(13);
    expect(conn.received).toEqual([{ t: "close" }]);
  });
});

describe("close()", () => {
  it.each([999, 1001, 1005, 2999, 5000, 65536 + 1000 /* clamps to 65535 */])(
    "rejects code %i with InvalidAccessError",
    async (code) => {
      const { ws } = await openSocket();
      expect(() => ws.close(code)).toThrow(expect.objectContaining({ name: "InvalidAccessError" }));
      expect(ws.readyState).toBe(1);
    },
  );

  it("accepts 1000 and 3000–4999 and sends them with the reason", async () => {
    const { ws, conn } = await openSocket();
    ws.close(4999, "ok");
    expect(ws.readyState).toBe(2);
    ws.close(1000); // no-op while CLOSING
    await until(() => conn.received.length === 1);
    await tick();
    expect(conn.received).toEqual([{ t: "close", code: 4999, reason: "ok" }]);
  });

  it("accepts 3000 without a reason", async () => {
    const { ws, conn } = await openSocket();
    ws.close(3000);
    await until(() => conn.received.length === 1);
    expect(conn.received[0]).toEqual({ t: "close", code: 3000 });
  });

  it("rejects a reason over 123 UTF-8 bytes with SyntaxError", async () => {
    const { ws } = await openSocket();
    expect(() => ws.close(1000, "é".repeat(62))).toThrow(expect.objectContaining({ name: "SyntaxError" }));
    expect(() => ws.close(1000, "a".repeat(123))).not.toThrow();
  });

  it("aborts a CONNECTING socket: bridge told, then error + close 1006", async () => {
    const { WS, bridge } = setup();
    const ws = new WS("/ws");
    const log = record(ws);
    ws.close();
    expect(ws.readyState).toBe(2);
    expect(log).toHaveLength(0);
    await until(() => ws.readyState === 3);
    expect(log.map((e: Any) => e.type)).toEqual(["error", "close"]);
    expect(log[1]).toMatchObject({ code: 1006, reason: "", wasClean: false });
    await until(() => bridge.last.received.length === 1);
    expect(bridge.last.received[0]).toEqual({ t: "close" });
    // A late open from the bridge changes nothing.
    bridge.last.send({ t: "open" });
    await tick();
    expect(ws.readyState).toBe(3);
    ws.close(); // no-op when CLOSED
  });
});

describe("failure without a bridge", () => {
  it("errors and closes 1006 when the bridge never accepts within 5 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { WS, bridge } = setup();
    const ws = new WS("/ws");
    const log = record(ws);
    vi.advanceTimersByTime(4999);
    expect(ws.readyState).toBe(0);
    vi.advanceTimersByTime(1);
    expect(ws.readyState).toBe(3);
    expect(log.map((e: Any) => e.type)).toEqual(["error", "close"]);
    expect(log[1]).toMatchObject({ code: 1006, wasClean: false });
    vi.useRealTimers();
    await until(() => bridge.last.received.length === 1);
    expect(bridge.last.received[0]).toEqual({ t: "close" });
  });

  it("does not time out once accepted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { WS, bridge } = setup();
    const ws = new WS("/ws");
    bridge.last.send({ t: "accepted" });
    await until(() => vi.getTimerCount() === 0);
    vi.advanceTimersByTime(10_000);
    expect(ws.readyState).toBe(0);
  });

  it("uses window.opener when the document is not framed", async () => {
    const opener = new FakeBridge();
    const win = makeWin({ top: undefined, opener });
    win.top = win;
    shim.install(win);
    new win.WebSocket("/ws");
    expect(opener.conns).toHaveLength(1);
  });

  it("fails after a microtask, with a warning, when there is no top or opener", async () => {
    const win = makeWin({ top: null });
    shim.install(win);
    const ws = new win.WebSocket("ws://localhost:3001/");
    const log = record(ws);
    expect(ws.readyState).toBe(0);
    expect(log).toHaveLength(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(ws.readyState).toBe(3);
    expect(log.map((e: Any) => e.type)).toEqual(["error", "close"]);
    expect(log[1]).toMatchObject({ code: 1006, wasClean: false });
    expect(win.console.warn).toHaveBeenCalledTimes(1);
    expect(win.console.warn.mock.calls[0][0]).toContain("needs the Larpable tab");
  });
});

describe("pagehide", () => {
  it("closes every live socket with 1001 and its port, without events", async () => {
    const { ws, conn, log, win, WS, bridge } = await openSocket();
    const connecting = new WS("/other");
    const connectingConn = bridge.last;
    const closed = new WS("/closed");
    const closedConn = bridge.last;
    closedConn.send({ t: "close", code: 1000, reason: "", wasClean: true });
    await until(() => closed.readyState === 3);
    const before = log.length;
    win.dispatch("pagehide");
    expect(ws.readyState).toBe(3);
    expect(connecting.readyState).toBe(3);
    await until(() => conn.received.length === 1 && connectingConn.received.length === 1);
    expect(conn.received[0]).toEqual({ t: "close", code: 1001, reason: "" });
    expect(connectingConn.received[0]).toEqual({ t: "close", code: 1001, reason: "" });
    expect(closedConn.received).toEqual([]);
    conn.send({ t: "message", data: "late", bytes: 4 });
    await tick();
    expect(log.length).toBe(before);
  });
});
