import { describe, expect, it } from "vitest";

import {
  CLOSE,
  FrameParser,
  MessageReader,
  OPCODE,
  WebSocketProtocolError,
  encodeClientFrame,
  encodeClosePayload,
  encodeFrame,
  isValidCloseCode,
  maskPayload,
  parseClosePayload,
  randomMask,
  type Frame,
  type ReceivedEvent,
} from "../../src/gateway/websocket-frames";

const encoder = new TextEncoder();
const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => encoder.encode(value);
const RFC_MASK = bytes(0x37, 0xfa, 0x21, 0x3d);

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Deterministic pseudo-random generator so failures reproduce. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomSlices(data: Uint8Array, seed: number, maxSize = 37): Uint8Array[] {
  const random = seeded(seed);
  const out: Uint8Array[] = [];
  let offset = 0;
  while (offset < data.length) {
    const size = 1 + Math.floor(random() * maxSize);
    out.push(data.subarray(offset, offset + size));
    offset += size;
  }
  return out;
}

function byteAtATime(data: Uint8Array): Uint8Array[] {
  return Array.from(data, (_, i) => data.subarray(i, i + 1));
}

function patterned(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (i * 31 + 7) & 0xff;
  return out;
}

/** Large typed arrays compare slowly with toEqual; base64 strings compare fast and print usefully. */
function b64(data: Uint8Array | undefined): string | undefined {
  return data === undefined ? undefined : Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

/** Events with byte payloads as base64, for fast deep comparison. */
function normalize(events: ReceivedEvent[]): unknown[] {
  return events.map((event) => {
    if (event.type === "binary") return { ...event, data: b64(event.data) };
    if (event.type === "ping" || event.type === "pong") return { ...event, payload: b64(event.payload) };
    return event;
  });
}

function parseAll(parser: FrameParser, pieces: Uint8Array[]): Frame[] {
  return pieces.flatMap((piece) => parser.push(piece));
}

function readAll(reader: MessageReader, pieces: Uint8Array[]): ReceivedEvent[] {
  return pieces.flatMap((piece) => reader.push(piece));
}

function protocolError(fn: () => unknown): WebSocketProtocolError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(WebSocketProtocolError);
    return error as WebSocketProtocolError;
  }
  throw new Error("expected a WebSocketProtocolError");
}

function expectClose(fn: () => unknown, code: number): WebSocketProtocolError {
  const error = protocolError(fn);
  expect(error.closeCode).toBe(code);
  expect(error.name).toBe("WebSocketProtocolError");
  return error;
}

const serverFrame = (opcode: number, payload: Uint8Array, fin = true) => encodeFrame({ opcode, payload, fin, mask: null });

describe("isValidCloseCode", () => {
  it("accepts only codes that may appear on the wire", () => {
    for (const code of [1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014, 3000, 4000, 4999]) {
      expect(isValidCloseCode(code)).toBe(true);
    }
    for (const code of [0, 999, 1004, 1005, 1006, 1015, 1016, 2000, 2999, 5000, 65535, 1000.5, Number.NaN, -1]) {
      expect(isValidCloseCode(code)).toBe(false);
    }
  });
});

describe("maskPayload and randomMask", () => {
  it("XORs with the mask into a new array and is its own inverse", () => {
    const payload = text("Hello");
    const masked = maskPayload(payload, RFC_MASK);
    expect([...masked]).toEqual([0x7f, 0x9f, 0x4d, 0x51, 0x58]);
    expect(new TextDecoder().decode(payload)).toBe("Hello");
    expect(maskPayload(masked, RFC_MASK)).toEqual(payload);
  });

  it("refuses a mask that is not 4 bytes", () => {
    expect(() => maskPayload(text("x"), bytes(1, 2, 3))).toThrow(RangeError);
  });

  it("returns 4 random bytes", () => {
    const mask = randomMask();
    expect(mask).toBeInstanceOf(Uint8Array);
    expect(mask.length).toBe(4);
    const masks = new Set(Array.from({ length: 20 }, () => [...randomMask()].join(",")));
    expect(masks.size).toBeGreaterThan(1);
  });
});

describe("encodeFrame (RFC 6455 §5.7 examples)", () => {
  it("encodes a single-frame unmasked text message", () => {
    expect([...serverFrame(OPCODE.text, text("Hello"))]).toEqual([0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f]);
  });

  it("encodes a single-frame masked text message", () => {
    expect([...encodeFrame({ opcode: OPCODE.text, payload: text("Hello"), mask: RFC_MASK })]).toEqual([
      0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58,
    ]);
  });

  it("encodes a fragmented unmasked text message", () => {
    expect([...serverFrame(OPCODE.text, text("Hel"), false)]).toEqual([0x01, 0x03, 0x48, 0x65, 0x6c]);
    expect([...serverFrame(OPCODE.continuation, text("lo"))]).toEqual([0x80, 0x02, 0x6c, 0x6f]);
  });

  it("encodes an unmasked ping and a masked pong", () => {
    expect([...serverFrame(OPCODE.ping, text("Hello"))]).toEqual([0x89, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f]);
    expect([...encodeFrame({ opcode: OPCODE.pong, payload: text("Hello"), mask: RFC_MASK })]).toEqual([
      0x8a, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58,
    ]);
  });

  it("uses a 16-bit length for 256 bytes and a 64-bit length for 64 KiB", () => {
    const frame256 = serverFrame(OPCODE.binary, new Uint8Array(256));
    expect([...frame256.subarray(0, 4)]).toEqual([0x82, 0x7e, 0x01, 0x00]);
    expect(frame256.length).toBe(4 + 256);
    const frame64k = serverFrame(OPCODE.binary, new Uint8Array(65536));
    expect([...frame64k.subarray(0, 10)]).toEqual([0x82, 0x7f, 0, 0, 0, 0, 0, 1, 0, 0]);
    expect(frame64k.length).toBe(10 + 65536);
  });

  it("uses the minimal length encoding at each boundary", () => {
    expect(serverFrame(OPCODE.binary, new Uint8Array(125))[1]).toBe(125);
    expect(serverFrame(OPCODE.binary, new Uint8Array(126))[1]).toBe(126);
    expect(serverFrame(OPCODE.binary, new Uint8Array(65535))[1]).toBe(126);
    expect(serverFrame(OPCODE.binary, new Uint8Array(65536))[1]).toBe(127);
  });

  it("refuses bad opcodes, oversized or fragmented control frames and bad masks", () => {
    for (const opcode of [3, 7, 0xb, 0xf, 16, -1, 1.5]) {
      expect(() => encodeFrame({ opcode, payload: new Uint8Array(0), mask: null })).toThrow(RangeError);
    }
    expect(() => encodeFrame({ opcode: OPCODE.ping, payload: new Uint8Array(126), mask: null })).toThrow(RangeError);
    expect(() => encodeFrame({ opcode: OPCODE.close, payload: new Uint8Array(0), fin: false, mask: null })).toThrow(RangeError);
    expect(() => encodeFrame({ opcode: OPCODE.text, payload: new Uint8Array(0), mask: bytes(1, 2) })).toThrow(RangeError);
    expect(encodeFrame({ opcode: OPCODE.ping, payload: new Uint8Array(125), mask: null }).length).toBe(127);
  });

  it("does not modify the payload when masking", () => {
    const payload = text("abcdef");
    encodeFrame({ opcode: OPCODE.binary, payload, mask: RFC_MASK });
    expect(new TextDecoder().decode(payload)).toBe("abcdef");
  });
});

describe("encodeClientFrame", () => {
  it("masks with a random key and round-trips through a masked parser", () => {
    const frame = encodeClientFrame(OPCODE.text, text("Hello"));
    expect(frame[0]).toBe(0x81);
    expect(frame[1]).toBe(0x85);
    const [parsed] = new FrameParser({ maxFrameBytes: 100, expectMasked: true }).push(frame);
    expect(parsed?.masked).toBe(true);
    expect(new TextDecoder().decode(parsed?.payload)).toBe("Hello");
  });
});

describe("close payloads", () => {
  it("encodes nothing without a code, and code + UTF-8 reason otherwise", () => {
    expect(encodeClosePayload().length).toBe(0);
    expect(encodeClosePayload(undefined, "").length).toBe(0);
    expect([...encodeClosePayload(1000)]).toEqual([0x03, 0xe8]);
    expect([...encodeClosePayload(4001, "é")]).toEqual([0x0f, 0xa1, 0xc3, 0xa9]);
  });

  it("refuses invalid codes, long reasons and a reason without a code", () => {
    for (const code of [1005, 1006, 1015, 999, 5000, 2000]) expect(() => encodeClosePayload(code)).toThrow(RangeError);
    expect(encodeClosePayload(1000, "x".repeat(123)).length).toBe(125);
    expect(() => encodeClosePayload(1000, "x".repeat(124))).toThrow(RangeError);
    expect(() => encodeClosePayload(1000, "é".repeat(62))).toThrow(RangeError);
    expect(() => encodeClosePayload(undefined, "why")).toThrow(RangeError);
  });

  it("parses empty as 1005 and round-trips code and reason", () => {
    expect(parseClosePayload(new Uint8Array(0))).toEqual({ code: CLOSE.noStatus, reason: "" });
    expect(parseClosePayload(encodeClosePayload(1001, "bye ✓"))).toEqual({ code: 1001, reason: "bye ✓" });
    expect(parseClosePayload(encodeClosePayload(3000))).toEqual({ code: 3000, reason: "" });
  });

  it("refuses a 1-byte payload and invalid codes with 1002, an invalid reason with 1007", () => {
    expectClose(() => parseClosePayload(bytes(0x03)), CLOSE.protocolError);
    for (const code of [1005, 1006, 1004, 1015, 999, 2999, 5000]) {
      expectClose(() => parseClosePayload(bytes(code >>> 8, code & 0xff)), CLOSE.protocolError);
    }
    expectClose(() => parseClosePayload(bytes(0x03, 0xe8, 0xff)), CLOSE.invalidPayload);
    expectClose(() => parseClosePayload(bytes(0x03, 0xe8, 0xc3)), CLOSE.invalidPayload);
  });
});

describe("FrameParser", () => {
  const lengths = [0, 1, 125, 126, 65535, 65536, 70000];

  it.each(lengths)("round-trips a %i-byte unmasked frame whole, byte at a time and in random slices", (length) => {
    const payload = patterned(length);
    const frame = serverFrame(OPCODE.binary, payload);
    const feeds = [[frame], randomSlices(frame, length + 1, 4096)];
    if (length <= 65536) feeds.push(byteAtATime(frame));
    for (const pieces of feeds) {
      const parser = new FrameParser({ maxFrameBytes: 100_000 });
      const frames = parseAll(parser, pieces);
      expect(frames).toHaveLength(1);
      expect(frames[0]?.fin).toBe(true);
      expect(frames[0]?.rsv).toBe(0);
      expect(frames[0]?.opcode).toBe(OPCODE.binary);
      expect(frames[0]?.masked).toBe(false);
      expect(b64(frames[0]?.payload)).toBe(b64(payload));
      expect(parser.buffered).toBe(0);
    }
  });

  it.each(lengths)("round-trips a %i-byte masked frame", (length) => {
    const payload = patterned(length);
    const frame = encodeFrame({ opcode: OPCODE.binary, payload, mask: randomMask() });
    const parser = new FrameParser({ maxFrameBytes: 100_000, expectMasked: true });
    const frames = parseAll(parser, randomSlices(frame, length + 7, 1000));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.masked).toBe(true);
    expect(b64(frames[0]?.payload)).toBe(b64(payload));
  });

  it("decodes the RFC masked example and several frames in one push", () => {
    const masked = bytes(0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58);
    const [frame] = new FrameParser({ maxFrameBytes: 10, expectMasked: true }).push(masked);
    expect(new TextDecoder().decode(frame?.payload)).toBe("Hello");
    const split = parseAll(new FrameParser({ maxFrameBytes: 10, expectMasked: true }), byteAtATime(masked));
    expect(new TextDecoder().decode(split[0]?.payload)).toBe("Hello");
    const big = encodeFrame({ opcode: OPCODE.binary, payload: patterned(65536), mask: RFC_MASK });
    const bigParsed = parseAll(new FrameParser({ maxFrameBytes: 70000, expectMasked: true }), byteAtATime(big.subarray(0, 20)));
    expect(bigParsed).toEqual([]);

    const stream = concat(
      bytes(0x01, 0x03, 0x48, 0x65, 0x6c),
      bytes(0x89, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f),
      bytes(0x80, 0x02, 0x6c, 0x6f),
    );
    const frames = new FrameParser({ maxFrameBytes: 10 }).push(stream);
    expect(frames.map((f) => [f.fin, f.opcode, new TextDecoder().decode(f.payload)])).toEqual([
      [false, OPCODE.text, "Hel"],
      [true, OPCODE.ping, "Hello"],
      [true, OPCODE.continuation, "lo"],
    ]);
  });

  it("reports buffered bytes and tolerates empty pushes", () => {
    const parser = new FrameParser({ maxFrameBytes: 1000 });
    expect(parser.push(new Uint8Array(0))).toEqual([]);
    const frame = serverFrame(OPCODE.binary, patterned(300));
    expect(parser.push(frame.subarray(0, 3))).toEqual([]);
    expect(parser.buffered).toBe(3);
    expect(parser.push(frame.subarray(3, 100))).toEqual([]);
    expect(parser.buffered).toBe(100);
    expect(parser.push(new Uint8Array(0))).toEqual([]);
    expect(parser.push(frame.subarray(100))).toHaveLength(1);
    expect(parser.buffered).toBe(0);
  });

  it("does not alias the caller's buffer", () => {
    const frame = serverFrame(OPCODE.binary, patterned(10));
    const [parsed] = new FrameParser({ maxFrameBytes: 100 }).push(frame);
    frame.fill(0);
    expect(parsed?.payload).toEqual(patterned(10));
  });

  describe("protocol errors (1002)", () => {
    const cases: Array<[string, Uint8Array, boolean?]> = [
      ["RSV1 set", bytes(0xc1, 0x00)],
      ["RSV2 set", bytes(0xa1, 0x00)],
      ["RSV3 set", bytes(0x91, 0x00)],
      ...[3, 4, 5, 6, 7, 0xb, 0xc, 0xd, 0xe, 0xf].map((op): [string, Uint8Array] => [`opcode 0x${op.toString(16)}`, bytes(0x80 | op, 0x00)]),
      ["fragmented ping", bytes(0x09, 0x00)],
      ["fragmented close", bytes(0x08, 0x00)],
      ["ping with a 126-byte payload", bytes(0x89, 0x7e, 0x00, 0x7e)],
      ["pong with a 127 length", bytes(0x8a, 0x7f)],
      ["masked frame from the server", bytes(0x81, 0x80, 0, 0, 0, 0)],
      ["unmasked frame from the client", bytes(0x81, 0x00), true],
      ["16-bit length below 126", bytes(0x82, 0x7e, 0x00, 0x7d)],
      ["64-bit length below 65536", bytes(0x82, 0x7f, 0, 0, 0, 0, 0, 0, 0xff, 0xff)],
      ["64-bit length with the MSB set", bytes(0x82, 0x7f, 0x80, 0, 0, 0, 0, 0, 0, 0)],
    ];

    it.each(cases)("%s", (_name, data, expectMasked = false) => {
      const parser = new FrameParser({ maxFrameBytes: 1_000_000, expectMasked });
      const first = expectClose(() => parseAll(parser, byteAtATime(data)), CLOSE.protocolError);
      // Dead: the same error again, whatever comes next.
      expect(() => parser.push(serverFrame(OPCODE.text, text("ok")))).toThrow(first);
      expect(() => parser.push(new Uint8Array(0))).toThrow(first);
    });
  });

  it("refuses a frame over maxFrameBytes with 1009 from the header alone", () => {
    const parser = new FrameParser({ maxFrameBytes: 1000 });
    const header = serverFrame(OPCODE.binary, new Uint8Array(1001)).subarray(0, 4);
    expectClose(() => parser.push(header), CLOSE.tooBig);
    expect(serverFrame(OPCODE.binary, new Uint8Array(1000))).toHaveLength(1004);
    expect(new FrameParser({ maxFrameBytes: 1000 }).push(serverFrame(OPCODE.binary, new Uint8Array(1000)))).toHaveLength(1);
    expectClose(() => new FrameParser({ maxFrameBytes: 10 }).push(bytes(0x82, 11)), CLOSE.tooBig);
    // A huge 64-bit length (2^53) is refused without allocating it.
    expectClose(
      () => new FrameParser({ maxFrameBytes: 10 }).push(bytes(0x82, 0x7f, 0, 0x20, 0, 0, 0, 0, 0, 0)),
      CLOSE.tooBig,
    );
  });

  it("rethrows non-protocol errors without killing the parser", () => {
    const parser = new FrameParser({ maxFrameBytes: 10 });
    expect(() => parser.push(null as unknown as Uint8Array)).toThrow(TypeError);
    expect(parser.push(serverFrame(OPCODE.text, text("ok")))).toHaveLength(1);
  });
});

describe("MessageReader", () => {
  const reader = (maxMessageBytes = 1_000_000) => new MessageReader({ maxMessageBytes });

  it("decodes the RFC examples into events", () => {
    const stream = concat(
      bytes(0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f),
      bytes(0x01, 0x03, 0x48, 0x65, 0x6c),
      bytes(0x80, 0x02, 0x6c, 0x6f),
      bytes(0x89, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f),
      bytes(0x8a, 0x00),
    );
    expect(reader().push(stream)).toEqual([
      { type: "text", data: "Hello" },
      { type: "text", data: "Hello" },
      { type: "ping", payload: text("Hello") },
      { type: "pong", payload: new Uint8Array(0) },
    ]);
  });

  it("decodes masked client frames when expectMasked", () => {
    const masked = bytes(0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58);
    expect(new MessageReader({ maxMessageBytes: 10, expectMasked: true }).push(masked)).toEqual([{ type: "text", data: "Hello" }]);
    expectClose(() => new MessageReader({ maxMessageBytes: 10 }).push(masked), CLOSE.protocolError);
  });

  it("assembles fragmented messages with interleaved control frames, in any slicing", () => {
    const binary = patterned(70000);
    const stream = concat(
      serverFrame(OPCODE.text, text("héllo "), false),
      serverFrame(OPCODE.ping, text("p1")),
      serverFrame(OPCODE.continuation, text(""), false),
      serverFrame(OPCODE.pong, text("p2")),
      serverFrame(OPCODE.continuation, text("wörld")),
      serverFrame(OPCODE.binary, binary.subarray(0, 100), false),
      serverFrame(OPCODE.continuation, binary.subarray(100, 66000), false),
      serverFrame(OPCODE.ping, new Uint8Array(0)),
      serverFrame(OPCODE.continuation, binary.subarray(66000)),
      serverFrame(OPCODE.binary, new Uint8Array(0)),
      serverFrame(OPCODE.text, new Uint8Array(0)),
      serverFrame(OPCODE.close, encodeClosePayload(1000, "done")),
    );
    const expected: ReceivedEvent[] = [
      { type: "ping", payload: text("p1") },
      { type: "pong", payload: text("p2") },
      { type: "text", data: "héllo wörld" },
      { type: "ping", payload: new Uint8Array(0) },
      { type: "binary", data: binary },
      { type: "binary", data: new Uint8Array(0) },
      { type: "text", data: "" },
      { type: "close", code: 1000, reason: "done" },
    ];
    expect(normalize(reader().push(stream))).toEqual(normalize(expected));
    expect(normalize(readAll(reader(), byteAtATime(stream)))).toEqual(normalize(expected));
    for (const seed of [1, 2, 3, 4, 5]) {
      expect(normalize(readAll(reader(), randomSlices(stream, seed, 5000)))).toEqual(normalize(expected));
    }
  });

  it("keeps a leading BOM in text", () => {
    expect(reader().push(serverFrame(OPCODE.text, bytes(0xef, 0xbb, 0xbf, 0x61)))).toEqual([{ type: "text", data: "﻿a" }]);
  });

  it("refuses a continuation with no message in progress (1002)", () => {
    expectClose(() => reader().push(serverFrame(OPCODE.continuation, text("x"))), CLOSE.protocolError);
    const r = reader();
    expect(r.push(serverFrame(OPCODE.text, text("done")))).toHaveLength(1);
    expectClose(() => r.push(serverFrame(OPCODE.continuation, text("x"))), CLOSE.protocolError);
  });

  it("refuses a new data frame during a fragmented message (1002)", () => {
    for (const opcode of [OPCODE.text, OPCODE.binary]) {
      const r = reader();
      expect(r.push(serverFrame(OPCODE.binary, text("a"), false))).toEqual([]);
      expectClose(() => r.push(serverFrame(opcode, text("b"))), CLOSE.protocolError);
    }
  });

  it("refuses frame-level violations (1002)", () => {
    expectClose(() => reader().push(bytes(0xc1, 0x00)), CLOSE.protocolError);
    expectClose(() => reader().push(bytes(0x83, 0x00)), CLOSE.protocolError);
    expectClose(() => reader().push(bytes(0x09, 0x00)), CLOSE.protocolError);
  });

  it("refuses invalid UTF-8 in text with 1007, failing fast", () => {
    expectClose(() => reader().push(serverFrame(OPCODE.text, bytes(0x61, 0xff))), CLOSE.invalidPayload);
    // An invalid sequence in the first fragment fails before the message completes.
    const r = reader();
    expectClose(() => r.push(serverFrame(OPCODE.text, bytes(0x61, 0xc3, 0x28), false)), CLOSE.invalidPayload);
    // A truncated sequence at the end of the message.
    expectClose(() => reader().push(serverFrame(OPCODE.text, bytes(0x61, 0xe2, 0x82))), CLOSE.invalidPayload);
    const t = reader();
    expect(t.push(serverFrame(OPCODE.text, bytes(0x61, 0xe2), false))).toEqual([]);
    expectClose(() => t.push(serverFrame(OPCODE.continuation, bytes(0x82))), CLOSE.invalidPayload);
    // Overlong encoding and surrogates are invalid.
    expectClose(() => reader().push(serverFrame(OPCODE.text, bytes(0xc0, 0xaf))), CLOSE.invalidPayload);
    expectClose(() => reader().push(serverFrame(OPCODE.text, bytes(0xed, 0xa0, 0x80))), CLOSE.invalidPayload);
  });

  it("accepts a UTF-8 sequence split across fragments", () => {
    const euro = text("€"); // e2 82 ac
    const stream = concat(
      serverFrame(OPCODE.text, concat(text("a"), euro.subarray(0, 1)), false),
      serverFrame(OPCODE.continuation, euro.subarray(1, 2), false),
      serverFrame(OPCODE.continuation, concat(euro.subarray(2), text("b"))),
    );
    expect(reader().push(stream)).toEqual([{ type: "text", data: "a€b" }]);
    expect(readAll(reader(), byteAtATime(stream))).toEqual([{ type: "text", data: "a€b" }]);
  });

  it("does not validate binary messages as UTF-8", () => {
    expect(reader().push(serverFrame(OPCODE.binary, bytes(0xff, 0xfe)))).toEqual([{ type: "binary", data: bytes(0xff, 0xfe) }]);
  });

  it("refuses close frames with bad payloads", () => {
    expectClose(() => reader().push(serverFrame(OPCODE.close, bytes(0x03))), CLOSE.protocolError);
    expectClose(() => reader().push(serverFrame(OPCODE.close, bytes(0x03, 0xed))), CLOSE.protocolError);
    expectClose(() => reader().push(serverFrame(OPCODE.close, bytes(0x03, 0xe8, 0xc3, 0x28))), CLOSE.invalidPayload);
  });

  it("reports a close frame without a status as 1005", () => {
    expect(reader().push(serverFrame(OPCODE.close, new Uint8Array(0)))).toEqual([{ type: "close", code: 1005, reason: "" }]);
  });

  it("refuses frames and messages over maxMessageBytes with 1009", () => {
    expectClose(() => reader(10).push(serverFrame(OPCODE.binary, new Uint8Array(11))), CLOSE.tooBig);
    expect(reader(10).push(serverFrame(OPCODE.binary, new Uint8Array(10)))).toHaveLength(1);
    const r = reader(10);
    expect(r.push(serverFrame(OPCODE.text, text("12345"), false))).toEqual([]);
    expect(r.push(serverFrame(OPCODE.continuation, text("12345"), false))).toEqual([]);
    expectClose(() => r.push(serverFrame(OPCODE.continuation, text("1"))), CLOSE.tooBig);
    // The limit is per message: the next message starts from zero.
    const s = reader(10);
    expect(s.push(serverFrame(OPCODE.binary, new Uint8Array(10)))).toHaveLength(1);
    expect(s.push(serverFrame(OPCODE.binary, new Uint8Array(10)))).toHaveLength(1);
  });

  it("is dead after an error", () => {
    const r = reader();
    const error = expectClose(() => r.push(serverFrame(OPCODE.continuation, text("x"))), CLOSE.protocolError);
    expect(() => r.push(serverFrame(OPCODE.text, text("ok")))).toThrow(error);
    expect(() => r.push(new Uint8Array(0))).toThrow(error);
  });

  it("ignores everything after a close", () => {
    const r = reader();
    const stream = concat(
      serverFrame(OPCODE.text, text("a")),
      serverFrame(OPCODE.close, encodeClosePayload(1001)),
      serverFrame(OPCODE.text, text("b")),
    );
    expect(r.push(stream)).toEqual([
      { type: "text", data: "a" },
      { type: "close", code: 1001, reason: "" },
    ]);
    expect(r.push(serverFrame(OPCODE.text, text("c")))).toEqual([]);
    expect(r.push(bytes(0xff, 0xff, 0xff))).toEqual([]);
  });

  it("rethrows non-protocol errors without killing the reader", () => {
    const r = reader();
    expect(() => r.push(null as unknown as Uint8Array)).toThrow(TypeError);
    expect(r.push(serverFrame(OPCODE.text, text("ok")))).toEqual([{ type: "text", data: "ok" }]);
  });
});
