/**
 * HTTP/1.1 response parsing (RFC 9112), incremental and pure.
 *
 * Bytes arrive from the guest in whatever pieces vsock delivers: a status line split across two
 * reads, a chunk-size line split in the middle of its hex digits, a body and the next chunk header
 * in one read. Every parser here takes a byte array at a time, keeps its own state, and never
 * assumes a boundary — which is what the tests hammer by feeding the same response one byte at a
 * time and in random slices.
 */

import { GatewayError } from "./errors";
import type { HeaderPairs } from "./headers";

const CR = 13;
const LF = 10;

export interface ResponseHead {
  /** `1.0` or `1.1`. */
  version: string;
  status: number;
  statusText: string;
  /** Lower-cased names, in order, repeated names kept (`set-cookie`). */
  headers: HeaderPairs;
}

/** Latin-1 decode: header bytes are octets, not UTF-8, and must round-trip. */
function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

/** Join two byte arrays without copying when one is empty. */
export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/**
 * Find the end of a header block: the index just past `\r\n\r\n` (or a bare `\n\n`, which
 * RFC 9112 §2.2 lets a recipient accept). -1 when not yet complete.
 */
export function findHeadEnd(bytes: Uint8Array, from = 0): number {
  for (let i = Math.max(0, from); i < bytes.length; i += 1) {
    if (bytes[i] !== LF) continue;
    // `\n\n` or `\n\r\n`: the previous line was empty.
    if (bytes[i + 1] === LF) return i + 2;
    if (bytes[i + 1] === CR && bytes[i + 2] === LF) return i + 3;
  }
  return -1;
}

/** Parse a complete header block (status line + fields, without the body). */
export function parseResponseHead(block: Uint8Array): ResponseHead {
  const text = latin1(block);
  const lines = text.split(/\r?\n/);
  // A trailing empty line (or two) is the terminator.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const statusLine = lines.shift() ?? "";
  const match = /^HTTP\/(\d)\.(\d) (\d{3})(?: (.*))?$/.exec(statusLine);
  if (match === null) {
    throw new GatewayError(
      "malformed-response",
      `The server's answer does not start with an HTTP/1.x status line: ${JSON.stringify(statusLine.slice(0, 80))}`,
    );
  }
  const [, major, minor, code, reason] = match;
  if (major !== "1") {
    throw new GatewayError("malformed-response", `Unsupported HTTP version ${String(major)}.${String(minor)}.`);
  }

  const headers: HeaderPairs = [];
  for (const line of lines) {
    if (line.startsWith(" ") || line.startsWith("\t")) {
      // obs-fold (RFC 9112 §5.2): replace with a space and append to the previous field.
      const previous = headers[headers.length - 1];
      if (previous === undefined) {
        throw new GatewayError("malformed-response", "The first header line is a continuation line.");
      }
      previous[1] = `${previous[1]} ${line.trim()}`.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) {
      throw new GatewayError("malformed-response", `Malformed header line: ${JSON.stringify(line.slice(0, 80))}`);
    }
    const name = line.slice(0, colon);
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
      throw new GatewayError("malformed-response", `Malformed header name: ${JSON.stringify(name.slice(0, 80))}`);
    }
    headers.push([name.toLowerCase(), line.slice(colon + 1).trim()]);
  }

  return { version: `${String(major)}.${String(minor)}`, status: Number(code), statusText: reason ?? "", headers };
}

/**
 * Incremental head parser. `push` returns the head and the bytes after it once the block is
 * complete, or null while it is still arriving. Enforces `maxHeaderBytes`.
 */
export class ResponseHeadParser {
  #buffer: Uint8Array = new Uint8Array(0);
  readonly #maxHeaderBytes: number;

  constructor(maxHeaderBytes: number) {
    this.#maxHeaderBytes = maxHeaderBytes;
  }

  /** Bytes buffered so far (for an "ended early" message). */
  get buffered(): number {
    return this.#buffer.length;
  }

  push(bytes: Uint8Array): { head: ResponseHead; rest: Uint8Array } | null {
    const scanFrom = Math.max(0, this.#buffer.length - 3);
    this.#buffer = concatBytes(this.#buffer, bytes);
    // Leading empty lines before a status line are allowed (RFC 9112 §2.2).
    while (this.#buffer[0] === LF || (this.#buffer[0] === CR && this.#buffer[1] === LF)) {
      this.#buffer = this.#buffer.subarray(this.#buffer[0] === LF ? 1 : 2);
    }
    const end = findHeadEnd(this.#buffer, scanFrom === 0 ? 0 : scanFrom - 1);
    if (end === -1) {
      if (this.#buffer.length > this.#maxHeaderBytes) {
        throw new GatewayError(
          "too-large",
          `The server's response headers are larger than ${String(this.#maxHeaderBytes)} bytes.`,
        );
      }
      return null;
    }
    if (end > this.#maxHeaderBytes) {
      throw new GatewayError(
        "too-large",
        `The server's response headers are larger than ${String(this.#maxHeaderBytes)} bytes.`,
      );
    }
    const head = parseResponseHead(this.#buffer.subarray(0, end));
    const rest = this.#buffer.subarray(end);
    this.#buffer = new Uint8Array(0);
    return { head, rest };
  }
}

/** How a response body is delimited (RFC 9112 §6.3). */
export type BodyFraming =
  | { kind: "none" }
  | { kind: "length"; length: number }
  | { kind: "chunked" }
  | { kind: "close" };

/**
 * Decide the framing of a response to `method` with this head.
 *
 * HEAD, 1xx, 204 and 304 have no body whatever the headers say. A chunked final coding wins over
 * `Content-Length` (and a message with both is suspect, so the length is ignored). A non-chunked
 * `Transfer-Encoding` is read until close. Conflicting or invalid lengths are malformed — the
 * classic response-splitting shape.
 */
export function bodyFramingOf(method: string, head: ResponseHead): BodyFraming {
  const status = head.status;
  if (method.toUpperCase() === "HEAD" || (status >= 100 && status < 200) || status === 204 || status === 304) {
    return { kind: "none" };
  }
  const encodings = head.headers
    .filter(([name]) => name === "transfer-encoding")
    .flatMap(([, value]) => value.split(","))
    .map((coding) => coding.trim().toLowerCase())
    .filter((coding) => coding.length > 0);
  if (encodings.length > 0) {
    return encodings[encodings.length - 1] === "chunked" ? { kind: "chunked" } : { kind: "close" };
  }
  const lengths = head.headers
    .filter(([name]) => name === "content-length")
    .flatMap(([, value]) => value.split(","))
    .map((value) => value.trim());
  if (lengths.length > 0) {
    const first = lengths[0] ?? "";
    if (!/^\d{1,15}$/.test(first) || lengths.some((value) => value !== first)) {
      throw new GatewayError("malformed-response", `Invalid Content-Length: ${JSON.stringify(lengths.join(", "))}`);
    }
    const length = Number(first);
    return length === 0 ? { kind: "none" } : { kind: "length", length };
  }
  return { kind: "close" };
}

/** Longest chunk-size line (hex digits plus extensions) accepted before it is called hostile. */
const MAX_CHUNK_LINE = 4096;

type ChunkState = "size" | "data" | "data-crlf" | "trailer" | "done";

/**
 * Incremental `Transfer-Encoding: chunked` decoder.
 *
 * `push(bytes)` returns the body bytes decoded from them (possibly none). `done` turns true after
 * the last chunk and its trailer section; bytes after that are not body: they are counted in
 * `trailing` (a keep-alive client must not reuse a connection that has any).
 */
export class ChunkedDecoder {
  #state: ChunkState = "size";
  #line = "";
  #remaining = 0;
  #sawCr = false;
  #trailing = 0;

  get done(): boolean {
    return this.#state === "done";
  }

  /** Bytes pushed after the end of the chunked body. */
  get trailing(): number {
    return this.#trailing;
  }

  push(bytes: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    let i = 0;
    while (i < bytes.length && this.#state !== "done") {
      switch (this.#state) {
        case "size":
        case "trailer": {
          const byte = bytes[i] as number;
          i += 1;
          if (byte === LF) {
            const line = this.#line.endsWith("\r") ? this.#line.slice(0, -1) : this.#line;
            this.#line = "";
            if (this.#state === "size") this.#startChunk(line);
            else if (line.length === 0) this.#state = "done";
            break;
          }
          this.#line += String.fromCharCode(byte);
          if (this.#line.length > MAX_CHUNK_LINE) {
            throw new GatewayError("malformed-response", "A chunk-size or trailer line is too long.");
          }
          break;
        }
        case "data": {
          const take = Math.min(this.#remaining, bytes.length - i);
          out.push(bytes.subarray(i, i + take));
          i += take;
          this.#remaining -= take;
          if (this.#remaining === 0) {
            this.#state = "data-crlf";
            this.#sawCr = false;
          }
          break;
        }
        case "data-crlf": {
          const byte = bytes[i] as number;
          i += 1;
          if (byte === CR && !this.#sawCr) {
            this.#sawCr = true;
          } else if (byte === LF) {
            this.#state = "size";
          } else {
            throw new GatewayError("malformed-response", "A chunk is not followed by CRLF.");
          }
          break;
        }
        default:
          break;
      }
    }
    if (this.#state === "done") this.#trailing += bytes.length - i;
    return out;
  }

  #startChunk(line: string): void {
    const sizeText = (line.split(";")[0] ?? "").trim();
    if (!/^[0-9a-fA-F]{1,13}$/.test(sizeText)) {
      throw new GatewayError("malformed-response", `Invalid chunk size: ${JSON.stringify(line.slice(0, 40))}`);
    }
    const size = parseInt(sizeText, 16);
    if (size === 0) {
      this.#state = "trailer";
      return;
    }
    this.#remaining = size;
    this.#state = "data";
  }
}

/** Parse `HTTP/1.1` framing for a request body as chunked: one frame per chunk. */
export function encodeChunk(bytes: Uint8Array): Uint8Array {
  const size = new TextEncoder().encode(`${bytes.length.toString(16)}\r\n`);
  const frame = new Uint8Array(size.length + bytes.length + 2);
  frame.set(size);
  frame.set(bytes, size.length);
  frame[frame.length - 2] = CR;
  frame[frame.length - 1] = LF;
  return frame;
}

export const LAST_CHUNK: Uint8Array = new Uint8Array([0x30, CR, LF, CR, LF]);
