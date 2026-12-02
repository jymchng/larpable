import { describe, expect, it } from "vitest";

import type { ResponseHead } from "../../src/gateway/parse";
import {
  WEBSOCKET_GUID,
  WebSocketHandshakeError,
  buildHandshakeRequest,
  computeAcceptKey,
  generateWebSocketKey,
  validateHandshakeResponse,
  validateSubprotocols,
  type HandshakeRequestOptions,
} from "../../src/gateway/websocket-handshake";

const RFC_KEY = "dGhlIHNhbXBsZSBub25jZQ==";
const RFC_ACCEPT = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";

const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const request = (options: Partial<HandshakeRequestOptions> = {}) =>
  latin1(buildHandshakeRequest({ port: 3000, target: "/ws", key: RFC_KEY, ...options }));

function head(headers: Array<[string, string]>, status = 101, statusText = "Switching Protocols"): ResponseHead {
  return { version: "1.1", status, statusText, headers };
}

const goodHeaders = (): Array<[string, string]> => [
  ["upgrade", "websocket"],
  ["connection", "Upgrade"],
  ["sec-websocket-accept", RFC_ACCEPT],
];

async function handshakeError(promise: Promise<unknown>): Promise<WebSocketHandshakeError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(WebSocketHandshakeError);
    return error as WebSocketHandshakeError;
  }
  throw new Error("expected a WebSocketHandshakeError");
}

function syncHandshakeError(fn: () => unknown): WebSocketHandshakeError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(WebSocketHandshakeError);
    return error as WebSocketHandshakeError;
  }
  throw new Error("expected a WebSocketHandshakeError");
}

describe("keys", () => {
  it("computes the RFC 6455 accept key", async () => {
    expect(WEBSOCKET_GUID).toBe("258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    expect(await computeAcceptKey(RFC_KEY)).toBe(RFC_ACCEPT);
  });

  it("generates base64 keys of 16 random bytes", () => {
    const keys = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const key = generateWebSocketKey();
      expect(key).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(Buffer.from(key, "base64")).toHaveLength(16);
      keys.add(key);
    }
    expect(keys.size).toBe(50);
  });
});

describe("validateSubprotocols", () => {
  it("returns a copy of valid token lists", () => {
    const input = ["chat", "superchat.v2", "Chat"];
    const out = validateSubprotocols(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
    expect(validateSubprotocols([])).toEqual([]);
  });

  it("throws SyntaxError for non-tokens and duplicates", () => {
    for (const bad of ["", "a b", "a,b", "a\r\n", "é", "x/y"]) {
      expect(() => validateSubprotocols([bad])).toThrow(SyntaxError);
    }
    expect(() => validateSubprotocols(["chat", "chat"])).toThrow(SyntaxError);
  });
});

describe("buildHandshakeRequest", () => {
  it("writes the exact minimal request", () => {
    expect(request()).toBe(
      "GET /ws HTTP/1.1\r\n" +
        "Host: localhost:3000\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Key: ${RFC_KEY}\r\n` +
        "Sec-WebSocket-Version: 13\r\n" +
        "\r\n",
    );
  });

  it("adds protocols, origin, cookie and extra headers in order", () => {
    expect(
      request({
        target: "/socket?x=1&y=%20",
        port: 65535,
        protocols: ["chat", "superchat"],
        origin: "http://localhost:3000",
        cookie: "a=1; b=2",
        headers: [
          ["User-Agent", "Mozilla/5.0"],
          ["Accept-Language", "en"],
        ],
      }),
    ).toBe(
      "GET /socket?x=1&y=%20 HTTP/1.1\r\n" +
        "Host: localhost:65535\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Key: ${RFC_KEY}\r\n` +
        "Sec-WebSocket-Version: 13\r\n" +
        "Sec-WebSocket-Protocol: chat, superchat\r\n" +
        "Origin: http://localhost:3000\r\n" +
        "Cookie: a=1; b=2\r\n" +
        "User-Agent: Mozilla/5.0\r\n" +
        "Accept-Language: en\r\n" +
        "\r\n",
    );
  });

  it("omits null origin, cookie and empty protocols", () => {
    expect(request({ origin: null, cookie: null, protocols: [] })).toBe(request());
  });

  it("drops headers the handshake owns", () => {
    const owned: Array<[string, string]> = [
      ["Host", "evil"],
      ["upgrade", "h2c"],
      ["Connection", "close"],
      ["Sec-WebSocket-Extensions", "permessage-deflate"],
      ["sec-websocket-key", "x"],
      ["Cookie", "c=1"],
      ["Origin", "http://evil"],
      ["Content-Length", "5"],
      ["Transfer-Encoding", "chunked"],
    ];
    expect(request({ headers: owned })).toBe(request());
  });

  it("encodes as latin-1, replacing characters above U+00FF", () => {
    const bytes = buildHandshakeRequest({ port: 1, target: "/", key: RFC_KEY, headers: [["X-Name", "é€"]] });
    const text = latin1(bytes);
    expect(text).toContain("X-Name: é?\r\n");
    expect(bytes.includes(0xe9)).toBe(true);
  });

  it("refuses invalid targets and ports", () => {
    for (const target of ["ws", "", "/a b", "/a\tb", "/a\0", "/a#b", "/a\r\nX: y", "http://x/"]) {
      expect(syncHandshakeError(() => request({ target })).status).toBeNull();
    }
    for (const port of [0, -1, 65536, 1.5, Number.NaN]) syncHandshakeError(() => request({ port }));
  });

  it("refuses header injection", () => {
    syncHandshakeError(() => request({ origin: "http://a\r\nX: y" }));
    syncHandshakeError(() => request({ cookie: "a=1\nX: y" }));
    syncHandshakeError(() => request({ cookie: "a=1\0" }));
    syncHandshakeError(() => request({ key: "abc\r\nX: y" }));
    syncHandshakeError(() => request({ key: "" }));
    syncHandshakeError(() => request({ headers: [["Bad Name", "v"]] }));
    syncHandshakeError(() => request({ headers: [["X-Ok", "v\r\nX: y"]] }));
    syncHandshakeError(() => request({ headers: [["Cookie", "v\r\nX: y"]] }));
  });

  it("refuses invalid subprotocols as a handshake error", () => {
    expect(syncHandshakeError(() => request({ protocols: ["a b"] })).message).toMatch(/subprotocol/);
    syncHandshakeError(() => request({ protocols: ["a", "a"] }));
  });
});

describe("validateHandshakeResponse", () => {
  it("accepts a valid response without a protocol", async () => {
    expect(await validateHandshakeResponse(head(goodHeaders()), { key: RFC_KEY })).toEqual({ protocol: "", extensions: "" });
  });

  it("accepts a selected protocol that was offered", async () => {
    const result = await validateHandshakeResponse(head([...goodHeaders(), ["sec-websocket-protocol", "superchat"]]), {
      key: RFC_KEY,
      protocols: ["chat", "superchat"],
    });
    expect(result).toEqual({ protocol: "superchat", extensions: "" });
  });

  it("is case-insensitive for Upgrade and Connection tokens", async () => {
    const headers: Array<[string, string]> = [
      ["upgrade", "WebSocket"],
      ["connection", "keep-alive, Upgrade"],
      ["sec-websocket-accept", RFC_ACCEPT],
      ["sec-websocket-extensions", ""],
    ];
    expect(await validateHandshakeResponse(head(headers), { key: RFC_KEY })).toEqual({ protocol: "", extensions: "" });
    const split: Array<[string, string]> = [
      ["upgrade", " websocket "],
      ["connection", "keep-alive"],
      ["connection", "UPGRADE"],
      ["sec-websocket-accept", RFC_ACCEPT],
    ];
    expect(await validateHandshakeResponse(head(split), { key: RFC_KEY })).toEqual({ protocol: "", extensions: "" });
  });

  it("refuses a status other than 101, naming it", async () => {
    const error = await handshakeError(validateHandshakeResponse(head(goodHeaders(), 404, "Not Found"), { key: RFC_KEY }));
    expect(error.status).toBe(404);
    expect(error.message).toBe("The server answered 404 Not Found instead of switching to WebSocket.");
    const bare = await handshakeError(validateHandshakeResponse(head(goodHeaders(), 200, ""), { key: RFC_KEY }));
    expect(bare.message).toBe("The server answered 200 instead of switching to WebSocket.");
  });

  const failures: Array<[string, Array<[string, string]>, (readonly string[])?]> = [
    ["no Upgrade", [["connection", "Upgrade"], ["sec-websocket-accept", RFC_ACCEPT]]],
    ["Upgrade: h2c", [["upgrade", "h2c"], ["connection", "Upgrade"], ["sec-websocket-accept", RFC_ACCEPT]]],
    ["Upgrade: websocket, h2c", [["upgrade", "websocket, h2c"], ["connection", "Upgrade"], ["sec-websocket-accept", RFC_ACCEPT]]],
    ["no Connection", [["upgrade", "websocket"], ["sec-websocket-accept", RFC_ACCEPT]]],
    ["Connection: keep-alive", [["upgrade", "websocket"], ["connection", "keep-alive"], ["sec-websocket-accept", RFC_ACCEPT]]],
    ["Connection: upgrades", [["upgrade", "websocket"], ["connection", "upgrades"], ["sec-websocket-accept", RFC_ACCEPT]]],
    ["no accept", [["upgrade", "websocket"], ["connection", "Upgrade"]]],
    ["wrong accept", [["upgrade", "websocket"], ["connection", "Upgrade"], ["sec-websocket-accept", "AAAA"]]],
    [
      "two accepts",
      [["upgrade", "websocket"], ["connection", "Upgrade"], ["sec-websocket-accept", RFC_ACCEPT], ["sec-websocket-accept", RFC_ACCEPT]],
    ],
    ["an extension", [...goodHeaders(), ["sec-websocket-extensions", "permessage-deflate"]]],
    ["a protocol when none was offered", [...goodHeaders(), ["sec-websocket-protocol", "chat"]]],
    ["a protocol that was not offered", [...goodHeaders(), ["sec-websocket-protocol", "other"]], ["chat"]],
    ["a protocol differing in case", [...goodHeaders(), ["sec-websocket-protocol", "Chat"]], ["chat"]],
    ["two protocols in one header", [...goodHeaders(), ["sec-websocket-protocol", "chat, superchat"]], ["chat", "superchat"]],
    [
      "two protocol headers",
      [...goodHeaders(), ["sec-websocket-protocol", "chat"], ["sec-websocket-protocol", "chat"]],
      ["chat"],
    ],
  ];

  it.each(failures)("refuses %s", async (_name, headers, protocols) => {
    const options = protocols === undefined ? { key: RFC_KEY } : { key: RFC_KEY, protocols };
    const error = await handshakeError(validateHandshakeResponse(head(headers), options));
    expect(error.status).toBe(101);
    expect(error.name).toBe("WebSocketHandshakeError");
  });

  it("refuses an accept computed for another key", async () => {
    const other = generateWebSocketKey();
    await handshakeError(validateHandshakeResponse(head(goodHeaders()), { key: other }));
    const headers: Array<[string, string]> = [
      ["upgrade", "websocket"],
      ["connection", "Upgrade"],
      ["sec-websocket-accept", await computeAcceptKey(other)],
    ];
    expect(await validateHandshakeResponse(head(headers), { key: other })).toEqual({ protocol: "", extensions: "" });
  });
});

describe("WebSocketHandshakeError", () => {
  it("defaults status to null", () => {
    const error = new WebSocketHandshakeError("x");
    expect(error.status).toBeNull();
    expect(error).toBeInstanceOf(Error);
    expect(new WebSocketHandshakeError("y", 500).status).toBe(500);
  });
});
