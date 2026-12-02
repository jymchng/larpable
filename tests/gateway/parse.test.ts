import { describe, expect, it } from "vitest";

import { GatewayError } from "../../src/gateway/errors";
import {
  ChunkedDecoder,
  LAST_CHUNK,
  ResponseHeadParser,
  bodyFramingOf,
  concatBytes,
  encodeChunk,
  findHeadEnd,
  parseResponseHead,
  type ResponseHead,
} from "../../src/gateway/parse";
import { bytesOf, slices, textOf } from "./fake-socket";

function headOf(status: number, headers: Array<[string, string]> = []): ResponseHead {
  return { version: "1.1", status, statusText: "", headers };
}

function decodeAll(decoder: ChunkedDecoder, pieces: Uint8Array[]): string {
  const out: Uint8Array[] = [];
  for (const piece of pieces) out.push(...decoder.push(piece));
  return textOf(out.reduce((a, b) => concatBytes(a, b), new Uint8Array(0)));
}

describe("findHeadEnd", () => {
  it("finds CRLF CRLF and bare LF LF", () => {
    expect(findHeadEnd(bytesOf("HTTP/1.1 200 OK\r\n\r\nbody"))).toBe(19);
    expect(findHeadEnd(bytesOf("HTTP/1.1 200 OK\n\nbody"))).toBe(17);
    expect(findHeadEnd(bytesOf("HTTP/1.1 200 OK\r\nA: b\r\n"))).toBe(-1);
  });
});

describe("parseResponseHead", () => {
  it("parses the status line, reason and headers with repeated names kept", () => {
    const head = parseResponseHead(
      bytesOf("HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2; Expires=Wed, 21 Oct 2026 07:28:00 GMT\r\n\r\n"),
    );
    expect(head.status).toBe(404);
    expect(head.statusText).toBe("Not Found");
    expect(head.version).toBe("1.1");
    expect(head.headers).toEqual([
      ["content-type", "text/plain"],
      ["set-cookie", "a=1"],
      ["set-cookie", "b=2; Expires=Wed, 21 Oct 2026 07:28:00 GMT"],
    ]);
  });

  it("accepts a status line without a reason phrase and HTTP/1.0", () => {
    const head = parseResponseHead(bytesOf("HTTP/1.0 200\r\n\r\n"));
    expect(head.status).toBe(200);
    expect(head.statusText).toBe("");
    expect(head.version).toBe("1.0");
  });

  it("trims optional whitespace around values and folds obs-fold lines", () => {
    const head = parseResponseHead(bytesOf("HTTP/1.1 200 OK\r\nX-A:   one  \r\nX-B: two\r\n  three\r\n\r\n"));
    expect(head.headers).toEqual([
      ["x-a", "one"],
      ["x-b", "two three"],
    ]);
  });

  it("rejects what is not HTTP/1.x", () => {
    expect(() => parseResponseHead(bytesOf("SSH-2.0-OpenSSH\r\n\r\n"))).toThrow(GatewayError);
    expect(() => parseResponseHead(bytesOf("HTTP/2.0 200 OK\r\n\r\n"))).toThrow(/Unsupported HTTP version/);
    expect(() => parseResponseHead(bytesOf("HTTP/1.1 20 OK\r\n\r\n"))).toThrow(/status line/);
  });

  it("rejects malformed header lines", () => {
    expect(() => parseResponseHead(bytesOf("HTTP/1.1 200 OK\r\nno colon here\r\n\r\n"))).toThrow(/Malformed header line/);
    expect(() => parseResponseHead(bytesOf("HTTP/1.1 200 OK\r\n: empty\r\n\r\n"))).toThrow(/Malformed header line/);
    expect(() => parseResponseHead(bytesOf("HTTP/1.1 200 OK\r\nBad Name: x\r\n\r\n"))).toThrow(/header name/);
    expect(() => parseResponseHead(bytesOf("HTTP/1.1 200 OK\r\n continuation\r\n\r\n"))).toThrow(/continuation/);
  });

  it("tags its errors malformed-response", () => {
    try {
      parseResponseHead(bytesOf("garbage\r\n\r\n"));
      expect.unreachable();
    } catch (error) {
      expect((error as GatewayError).code).toBe("malformed-response");
    }
  });
});

describe("ResponseHeadParser", () => {
  const response = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 5\r\n\r\nhello";

  it.each([[1], [2], [3], [7], [13], [64]])("parses a head split into %i-byte pieces", (size) => {
    const parser = new ResponseHeadParser(1024);
    let result = null;
    let after: Uint8Array = new Uint8Array(0);
    for (const piece of slices(bytesOf(response), [size])) {
      if (result === null) {
        result = parser.push(piece);
        if (result !== null) after = result.rest;
      } else {
        after = concatBytes(after, piece);
      }
    }
    expect(result?.head.status).toBe(200);
    expect(result?.head.headers).toEqual([
      ["content-type", "text/html"],
      ["content-length", "5"],
    ]);
    expect(textOf(after)).toBe("hello");
  });

  it("parses with irregular boundaries that split the CRLF CRLF terminator", () => {
    const parser = new ResponseHeadParser(1024);
    const bytes = bytesOf(response);
    const end = response.indexOf("\r\n\r\n");
    expect(parser.push(bytes.subarray(0, end + 1))).toBeNull();
    expect(parser.push(bytes.subarray(end + 1, end + 3))).toBeNull();
    const result = parser.push(bytes.subarray(end + 3));
    expect(textOf(result?.rest ?? new Uint8Array(0))).toBe("hello");
  });

  it("skips empty lines before the status line", () => {
    const parser = new ResponseHeadParser(1024);
    expect(parser.push(bytesOf("\r"))).toBeNull();
    const result = parser.push(bytesOf("\n\r\nHTTP/1.1 204 No Content\r\n\r\n"));
    expect(result?.head.status).toBe(204);
  });

  it("refuses a head larger than the limit, whether or not it is complete", () => {
    const parser = new ResponseHeadParser(32);
    expect(() => parser.push(bytesOf(`HTTP/1.1 200 OK\r\nX: ${"a".repeat(40)}`))).toThrow(/larger than 32 bytes/);
    const complete = new ResponseHeadParser(20);
    expect(() => complete.push(bytesOf("HTTP/1.1 200 OK\r\nX: 123456\r\n\r\n"))).toThrow(GatewayError);
  });

  it("reports how many bytes it buffered", () => {
    const parser = new ResponseHeadParser(1024);
    parser.push(bytesOf("HTTP/1.1 2"));
    expect(parser.buffered).toBe(10);
  });
});

describe("bodyFramingOf", () => {
  it("has no body for HEAD, 1xx, 204 and 304", () => {
    expect(bodyFramingOf("HEAD", headOf(200, [["content-length", "10"]]))).toEqual({ kind: "none" });
    expect(bodyFramingOf("GET", headOf(204))).toEqual({ kind: "none" });
    expect(bodyFramingOf("GET", headOf(304, [["content-length", "10"]]))).toEqual({ kind: "none" });
    expect(bodyFramingOf("GET", headOf(103))).toEqual({ kind: "none" });
  });

  it("uses chunked when it is the final coding, and ignores Content-Length then", () => {
    expect(
      bodyFramingOf("GET", headOf(200, [["transfer-encoding", "gzip, Chunked"], ["content-length", "3"]])),
    ).toEqual({ kind: "chunked" });
    expect(bodyFramingOf("GET", headOf(200, [["transfer-encoding", "gzip"]]))).toEqual({ kind: "close" });
  });

  it("uses Content-Length, and 0 means no body", () => {
    expect(bodyFramingOf("GET", headOf(200, [["content-length", "42"]]))).toEqual({ kind: "length", length: 42 });
    expect(bodyFramingOf("GET", headOf(200, [["content-length", "0"]]))).toEqual({ kind: "none" });
    expect(bodyFramingOf("GET", headOf(200, [["content-length", "7, 7"]]))).toEqual({ kind: "length", length: 7 });
  });

  it("refuses conflicting or invalid lengths", () => {
    expect(() => bodyFramingOf("GET", headOf(200, [["content-length", "1"], ["content-length", "2"]]))).toThrow(
      /Invalid Content-Length/,
    );
    expect(() => bodyFramingOf("GET", headOf(200, [["content-length", "-1"]]))).toThrow(GatewayError);
    expect(() => bodyFramingOf("GET", headOf(200, [["content-length", "1e3"]]))).toThrow(GatewayError);
  });

  it("reads until close without framing headers", () => {
    expect(bodyFramingOf("GET", headOf(200))).toEqual({ kind: "close" });
  });
});

describe("ChunkedDecoder", () => {
  const body = "5\r\nhello\r\n7;ext=1\r\n, world\r\n0\r\nX-Trailer: yes\r\n\r\n";

  it("decodes a whole body", () => {
    const decoder = new ChunkedDecoder();
    expect(decodeAll(decoder, [bytesOf(body)])).toBe("hello, world");
    expect(decoder.done).toBe(true);
  });

  it.each([[1], [2], [3], [5], [9], [100]])("decodes across %i-byte boundaries", (size) => {
    const decoder = new ChunkedDecoder();
    expect(decodeAll(decoder, slices(bytesOf(body), [size]))).toBe("hello, world");
    expect(decoder.done).toBe(true);
  });

  it("decodes across irregular boundaries, including inside the hex size", () => {
    const big = "a".repeat(300);
    const text = `12C\r\n${big}\r\n0\r\n\r\n`;
    for (const sizes of [[1, 2, 3], [4, 1], [7, 11, 2], [2, 300, 1]]) {
      const decoder = new ChunkedDecoder();
      expect(decodeAll(decoder, slices(bytesOf(text), sizes))).toBe(big);
      expect(decoder.done).toBe(true);
    }
  });

  it("accepts bare LF line endings", () => {
    const decoder = new ChunkedDecoder();
    expect(decodeAll(decoder, [bytesOf("3\nabc\n0\n\n")])).toBe("abc");
    expect(decoder.done).toBe(true);
  });

  it("is not done until the trailer section ends", () => {
    const decoder = new ChunkedDecoder();
    decoder.push(bytesOf("3\r\nabc\r\n0\r\n"));
    expect(decoder.done).toBe(false);
    decoder.push(bytesOf("\r\n"));
    expect(decoder.done).toBe(true);
    // Anything after the end is ignored.
    expect(decoder.push(bytesOf("garbage"))).toEqual([]);
  });

  it("rejects an invalid size, a missing CRLF, and an endless size line", () => {
    expect(() => new ChunkedDecoder().push(bytesOf("zz\r\n"))).toThrow(/Invalid chunk size/);
    expect(() => new ChunkedDecoder().push(bytesOf("ffffffffffffffff\r\n"))).toThrow(/Invalid chunk size/);
    expect(() => new ChunkedDecoder().push(bytesOf("3\r\nabcX"))).toThrow(/not followed by CRLF/);
    expect(() => new ChunkedDecoder().push(bytesOf("3\r\nabc\r\r"))).toThrow(/not followed by CRLF/);
    expect(() => new ChunkedDecoder().push(bytesOf("1".repeat(5000)))).toThrow(/too long/);
  });
});

describe("encodeChunk", () => {
  it("frames bytes as one chunk, and LAST_CHUNK ends the body", () => {
    expect(textOf(encodeChunk(bytesOf("hello world, 17b")))).toBe("10\r\nhello world, 17b\r\n");
    expect(textOf(LAST_CHUNK)).toBe("0\r\n\r\n");
    const decoder = new ChunkedDecoder();
    expect(decodeAll(decoder, [encodeChunk(bytesOf("x")), LAST_CHUNK])).toBe("x");
    expect(decoder.done).toBe(true);
  });
});
