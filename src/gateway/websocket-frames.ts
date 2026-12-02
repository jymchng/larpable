/**
 * WebSocket framing (RFC 6455 §5), incremental and pure.
 *
 * The preview iframe's WebSocket is tunnelled to a server inside the guest VM over a raw TCP byte
 * stream, so the host side speaks the protocol itself, as the *client*: it masks every frame it
 * sends and refuses masked frames from the server. Bytes arrive in whatever pieces the transport
 * delivers — a header split after one byte, a 64-bit length split in the middle, a payload and
 * the next frame's header in one read — so the parsers here take any slice of bytes, keep their
 * own state, and never assume a boundary. The tests feed the same stream one byte at a time and
 * in random slices.
 *
 * Every violation becomes a `WebSocketProtocolError` carrying the close code the client must send
 * (1002 protocol error, 1007 invalid payload, 1009 too big), and the reader that threw is dead:
 * a stream that has gone wrong once cannot be resynchronised.
 */

/** Frame opcodes (RFC 6455 §5.2). */
export const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** Close status codes (RFC 6455 §7.4.1). */
export const CLOSE = {
  normal: 1000,
  goingAway: 1001,
  protocolError: 1002,
  unsupportedData: 1003,
  noStatus: 1005,
  abnormal: 1006,
  invalidPayload: 1007,
  policyViolation: 1008,
  tooBig: 1009,
  mandatoryExtension: 1010,
  internalError: 1011,
} as const;

/** The largest payload a control frame (close, ping, pong) may carry (RFC 6455 §5.5). */
const MAX_CONTROL_PAYLOAD = 125;
/** The largest close reason: a control payload minus the 2-byte code. */
const MAX_CLOSE_REASON_BYTES = MAX_CONTROL_PAYLOAD - 2;
const TWO_POW_32 = 0x1_0000_0000;

/** Thrown by the readers; closeCode is what the client must send in its close frame (1002, 1007, 1009). */
export class WebSocketProtocolError extends Error {
  override readonly name = "WebSocketProtocolError";
  readonly closeCode: number;

  constructor(closeCode: number, message: string) {
    super(message);
    this.closeCode = closeCode;
  }
}

/** Codes that may appear in a close frame on the wire: 1000-1003, 1007-1014, 3000-4999 (NOT 1004, 1005, 1006, 1015, <1000, 1016-2999, >=5000). */
export function isValidCloseCode(code: number): boolean {
  if (!Number.isInteger(code)) return false;
  if (code >= 1000 && code <= 1003) return true;
  if (code >= 1007 && code <= 1014) return true;
  return code >= 3000 && code <= 4999;
}

function isControlOpcode(opcode: number): boolean {
  return opcode >= 0x8;
}

function isKnownOpcode(opcode: number): boolean {
  return (
    opcode === OPCODE.continuation ||
    opcode === OPCODE.text ||
    opcode === OPCODE.binary ||
    opcode === OPCODE.close ||
    opcode === OPCODE.ping ||
    opcode === OPCODE.pong
  );
}

/** XOR with the 4-byte mask; returns a NEW array (input untouched). */
export function maskPayload(payload: Uint8Array, mask: Uint8Array): Uint8Array {
  if (mask.length !== 4) throw new RangeError(`A WebSocket mask is 4 bytes, not ${String(mask.length)}.`);
  const out = new Uint8Array(payload);
  applyMaskInPlace(out, mask);
  return out;
}

/** XOR `bytes` with `mask` in place; only for arrays this module owns. */
function applyMaskInPlace(bytes: Uint8Array, mask: Uint8Array): void {
  const m0 = mask[0] as number;
  const m1 = mask[1] as number;
  const m2 = mask[2] as number;
  const m3 = mask[3] as number;
  const length = bytes.length;
  let i = 0;
  for (; i + 4 <= length; i += 4) {
    bytes[i] = (bytes[i] as number) ^ m0;
    bytes[i + 1] = (bytes[i + 1] as number) ^ m1;
    bytes[i + 2] = (bytes[i + 2] as number) ^ m2;
    bytes[i + 3] = (bytes[i + 3] as number) ^ m3;
  }
  for (; i < length; i += 1) bytes[i] = (bytes[i] as number) ^ (mask[i & 3] as number);
}

/** 4 random bytes from crypto.getRandomValues. */
export function randomMask(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(4));
}

export interface EncodeFrameOptions {
  opcode: number;
  payload: Uint8Array;
  /** Default true. */
  fin?: boolean;
  /** 4 bytes, or null for unmasked (server→client, used in tests). */
  mask: Uint8Array | null;
}

/** One frame: minimal length encoding (7-bit / 126+16-bit / 127+64-bit), MASK bit + key when masked. Throws RangeError for a control frame payload > 125 or not fin, a bad opcode, or a mask that is not 4 bytes. */
export function encodeFrame(options: EncodeFrameOptions): Uint8Array {
  const { opcode, payload, mask } = options;
  const fin = options.fin ?? true;
  if (!Number.isInteger(opcode) || !isKnownOpcode(opcode)) {
    throw new RangeError(`Invalid WebSocket opcode ${String(opcode)}.`);
  }
  if (isControlOpcode(opcode)) {
    if (payload.length > MAX_CONTROL_PAYLOAD) {
      throw new RangeError(`A control frame payload is at most ${String(MAX_CONTROL_PAYLOAD)} bytes, not ${String(payload.length)}.`);
    }
    if (!fin) throw new RangeError("A control frame cannot be fragmented.");
  }
  if (mask !== null && mask.length !== 4) {
    throw new RangeError(`A WebSocket mask is 4 bytes, not ${String(mask.length)}.`);
  }

  const length = payload.length;
  const lengthBytes = length < 126 ? 0 : length <= 0xffff ? 2 : 8;
  const headerLength = 2 + lengthBytes + (mask === null ? 0 : 4);
  const out = new Uint8Array(headerLength + length);
  out[0] = (fin ? 0x80 : 0) | opcode;
  const maskBit = mask === null ? 0 : 0x80;
  if (lengthBytes === 0) {
    out[1] = maskBit | length;
  } else if (lengthBytes === 2) {
    out[1] = maskBit | 126;
    out[2] = length >>> 8;
    out[3] = length & 0xff;
  } else {
    out[1] = maskBit | 127;
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    view.setUint32(2, Math.floor(length / TWO_POW_32));
    view.setUint32(6, length >>> 0);
  }
  out.set(payload, headerLength);
  if (mask !== null) {
    out.set(mask, 2 + lengthBytes);
    applyMaskInPlace(out.subarray(headerLength), mask);
  }
  return out;
}

/** A client (masked, random key) frame for a whole message or control frame. */
export function encodeClientFrame(opcode: number, payload: Uint8Array): Uint8Array {
  return encodeFrame({ opcode, payload, fin: true, mask: randomMask() });
}

/**
 * Close payload: empty when code is undefined; otherwise 2-byte code + UTF-8 reason. Throws
 * RangeError for an invalid code (isValidCloseCode) or a reason > 123 bytes — and for a reason
 * without a code, which the wire format cannot express.
 */
export function encodeClosePayload(code?: number, reason?: string): Uint8Array {
  if (code === undefined) {
    if (reason !== undefined && reason.length > 0) {
      throw new RangeError("A close reason needs a close code.");
    }
    return new Uint8Array(0);
  }
  if (!isValidCloseCode(code)) throw new RangeError(`${String(code)} is not a close code that can be sent.`);
  const reasonBytes = new TextEncoder().encode(reason ?? "");
  if (reasonBytes.length > MAX_CLOSE_REASON_BYTES) {
    throw new RangeError(`A close reason is at most ${String(MAX_CLOSE_REASON_BYTES)} bytes of UTF-8, not ${String(reasonBytes.length)}.`);
  }
  const out = new Uint8Array(2 + reasonBytes.length);
  out[0] = code >>> 8;
  out[1] = code & 0xff;
  out.set(reasonBytes, 2);
  return out;
}

/** A fatal UTF-8 decoder that keeps a leading BOM: the payload's bytes are the message. */
function fatalUtf8Decoder(): TextDecoder {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
}

/** Parse a received close payload: empty → {code:1005, reason:""}; length 1 → WebSocketProtocolError(1002); invalid code → 1002; reason not valid UTF-8 → 1007. */
export function parseClosePayload(payload: Uint8Array): { code: number; reason: string } {
  if (payload.length === 0) return { code: CLOSE.noStatus, reason: "" };
  if (payload.length === 1) {
    throw new WebSocketProtocolError(CLOSE.protocolError, "A close frame payload of one byte cannot hold a status code.");
  }
  const code = ((payload[0] as number) << 8) | (payload[1] as number);
  if (!isValidCloseCode(code)) {
    throw new WebSocketProtocolError(CLOSE.protocolError, `The close frame carries an invalid status code ${String(code)}.`);
  }
  let reason: string;
  try {
    reason = fatalUtf8Decoder().decode(payload.subarray(2));
  } catch {
    throw new WebSocketProtocolError(CLOSE.invalidPayload, "The close reason is not valid UTF-8.");
  }
  return { code, reason };
}

export interface Frame {
  fin: boolean;
  /** The 3 RSV bits as 0-7. */
  rsv: number;
  opcode: number;
  masked: boolean;
  /** Unmasked. */
  payload: Uint8Array;
}

export interface FrameParserOptions {
  maxFrameBytes: number;
  /** true when parsing client→server frames (server side, tests); false: frames must be unmasked */
  expectMasked?: boolean;
}

interface FrameHeader {
  fin: boolean;
  rsv: number;
  opcode: number;
  mask: Uint8Array | null;
  length: number;
}

/** Bytes of extended length that follow the second header byte for a 7-bit length field. */
function extendedLengthBytes(length7: number): number {
  return length7 === 126 ? 2 : length7 === 127 ? 8 : 0;
}

/**
 * Incremental: push any slice of bytes, get the complete frames. Throws WebSocketProtocolError:
 * RSV bits set (we negotiate no extensions) → 1002; unknown/reserved opcode (3-7, 0xB-0xF) → 1002;
 * control frame with payload > 125 or FIN=0 → 1002; mask bit not as expected → 1002; non-minimal
 * length encoding → 1002; 64-bit length with MSB set → 1002; payload length > maxFrameBytes → 1009
 * (detected from the header, before buffering the payload). After a throw the parser is dead
 * (further push throws the same error).
 *
 * The header is gathered into a small fixed buffer; the payload is collected as copied chunks and
 * joined once, when complete, so a large frame arriving in many pieces costs linear time.
 */
export class FrameParser {
  readonly #maxFrameBytes: number;
  readonly #expectMasked: boolean;
  /** Header bytes so far (at most 14). */
  readonly #headerBytes = new Uint8Array(14);
  #headerFilled = 0;
  #header: FrameHeader | null = null;
  #chunks: Uint8Array[] = [];
  #payloadFilled = 0;
  #error: WebSocketProtocolError | null = null;

  constructor(options: FrameParserOptions) {
    this.#maxFrameBytes = options.maxFrameBytes;
    this.#expectMasked = options.expectMasked ?? false;
  }

  /** Bytes held for the frame in progress (header and payload). */
  get buffered(): number {
    return this.#headerFilled + this.#payloadFilled;
  }

  push(bytes: Uint8Array): Frame[] {
    if (this.#error !== null) throw this.#error;
    try {
      return this.#parse(bytes);
    } catch (error) {
      if (error instanceof WebSocketProtocolError) this.#error = error;
      throw error;
    }
  }

  #parse(bytes: Uint8Array): Frame[] {
    const frames: Frame[] = [];
    let offset = 0;
    for (;;) {
      if (this.#header === null) {
        offset = this.#readHeader(bytes, offset);
        if (this.#header === null) return frames;
      }
      const header: FrameHeader = this.#header;
      const wanted = header.length - this.#payloadFilled;
      const take = Math.min(wanted, bytes.length - offset);
      if (take > 0) {
        this.#chunks.push(bytes.slice(offset, offset + take));
        this.#payloadFilled += take;
        offset += take;
      }
      if (this.#payloadFilled < header.length) return frames;
      frames.push(this.#finishFrame(header));
      if (offset >= bytes.length) return frames;
    }
  }

  /** Copy header bytes until the header is complete (then set `#header`); returns the new offset. */
  #readHeader(bytes: Uint8Array, start: number): number {
    let offset = start;
    const fill = (until: number): boolean => {
      while (this.#headerFilled < until && offset < bytes.length) {
        this.#headerBytes[this.#headerFilled] = bytes[offset] as number;
        this.#headerFilled += 1;
        offset += 1;
      }
      return this.#headerFilled >= until;
    };

    if (!fill(1)) return offset;
    const b0 = this.#headerBytes[0] as number;
    const fin = (b0 & 0x80) !== 0;
    const rsv = (b0 >>> 4) & 0x7;
    const opcode = b0 & 0x0f;
    if (rsv !== 0) {
      throw new WebSocketProtocolError(CLOSE.protocolError, "A frame has RSV bits set, but no extension was negotiated.");
    }
    if (!isKnownOpcode(opcode)) {
      throw new WebSocketProtocolError(CLOSE.protocolError, `A frame uses the reserved opcode 0x${opcode.toString(16)}.`);
    }
    if (isControlOpcode(opcode) && !fin) {
      throw new WebSocketProtocolError(CLOSE.protocolError, "A control frame is fragmented.");
    }

    if (!fill(2)) return offset;
    const b1 = this.#headerBytes[1] as number;
    const masked = (b1 & 0x80) !== 0;
    const length7 = b1 & 0x7f;
    if (masked !== this.#expectMasked) {
      throw new WebSocketProtocolError(
        CLOSE.protocolError,
        masked ? "The server sent a masked frame." : "The client sent an unmasked frame.",
      );
    }
    if (isControlOpcode(opcode) && length7 > MAX_CONTROL_PAYLOAD) {
      throw new WebSocketProtocolError(CLOSE.protocolError, "A control frame payload is longer than 125 bytes.");
    }

    const extended = extendedLengthBytes(length7);
    if (!fill(2 + extended)) return offset;
    let length = length7;
    if (extended === 2) {
      length = ((this.#headerBytes[2] as number) << 8) | (this.#headerBytes[3] as number);
      if (length < 126) {
        throw new WebSocketProtocolError(CLOSE.protocolError, "A frame length is not minimally encoded.");
      }
    } else if (extended === 8) {
      const view = new DataView(this.#headerBytes.buffer);
      const high = view.getUint32(2);
      const low = view.getUint32(6);
      if ((high & 0x8000_0000) !== 0) {
        throw new WebSocketProtocolError(CLOSE.protocolError, "A 64-bit frame length has its most significant bit set.");
      }
      length = high * TWO_POW_32 + low;
      if (length <= 0xffff) {
        throw new WebSocketProtocolError(CLOSE.protocolError, "A frame length is not minimally encoded.");
      }
    }
    if (length > this.#maxFrameBytes) {
      throw new WebSocketProtocolError(
        CLOSE.tooBig,
        `A frame of ${String(length)} bytes exceeds the limit of ${String(this.#maxFrameBytes)} bytes.`,
      );
    }

    const headerLength = 2 + extended + (masked ? 4 : 0);
    if (!fill(headerLength)) return offset;
    this.#header = {
      fin,
      rsv,
      opcode,
      mask: masked ? this.#headerBytes.slice(2 + extended, headerLength) : null,
      length,
    };
    return offset;
  }

  #finishFrame(header: FrameHeader): Frame {
    const payload = joinChunks(this.#chunks, header.length);
    if (header.mask !== null) applyMaskInPlace(payload, header.mask);
    this.#header = null;
    this.#headerFilled = 0;
    this.#chunks = [];
    this.#payloadFilled = 0;
    return { fin: header.fin, rsv: header.rsv, opcode: header.opcode, masked: header.mask !== null, payload };
  }
}

/** One array from chunks this module owns (a lone chunk is returned as is). */
function joinChunks(chunks: readonly Uint8Array[], length: number): Uint8Array {
  if (chunks.length === 1 && chunks[0] !== undefined) return chunks[0];
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export type ReceivedEvent =
  | { type: "text"; data: string }
  | { type: "binary"; data: Uint8Array }
  | { type: "ping"; payload: Uint8Array }
  | { type: "pong"; payload: Uint8Array }
  | { type: "close"; code: number; reason: string };

export interface MessageReaderOptions {
  maxMessageBytes: number;
  expectMasked?: boolean;
}

/**
 * FrameParser + message assembly: fragmentation (first frame text/binary with FIN=0, then
 * continuation frames; control frames may be interleaved between fragments and are returned
 * immediately in order); continuation without a started message → 1002; a new text/binary frame
 * while a fragmented message is in progress → 1002; total message size > maxMessageBytes → 1009
 * (the per-frame max is maxMessageBytes too); text must be valid UTF-8 → 1007, checked
 * incrementally by a streaming fatal decoder, so an invalid sequence fails on the fragment that
 * carries it and a sequence split across fragments is fine; close frame payload parsed with
 * parseClosePayload. After a close event is returned, any further bytes are ignored (return []).
 * After a throw, the reader is dead (push rethrows); events decoded earlier in the same push are
 * not returned, since the connection is failing anyway.
 */
export class MessageReader {
  readonly #maxMessageBytes: number;
  readonly #frames: FrameParser;
  /** The opcode of the fragmented message in progress, or null. */
  #messageOpcode: number | null = null;
  #messageBytes = 0;
  #binaryChunks: Uint8Array[] = [];
  #textParts: string[] = [];
  #decoder: TextDecoder | null = null;
  #closed = false;
  #error: WebSocketProtocolError | null = null;

  constructor(options: MessageReaderOptions) {
    this.#maxMessageBytes = options.maxMessageBytes;
    this.#frames = new FrameParser({ maxFrameBytes: options.maxMessageBytes, expectMasked: options.expectMasked ?? false });
  }

  push(bytes: Uint8Array): ReceivedEvent[] {
    if (this.#error !== null) throw this.#error;
    if (this.#closed) return [];
    try {
      const events: ReceivedEvent[] = [];
      for (const frame of this.#frames.push(bytes)) {
        const event = this.#onFrame(frame);
        if (event === null) continue;
        events.push(event);
        if (event.type === "close") {
          this.#closed = true;
          break;
        }
      }
      return events;
    } catch (error) {
      if (error instanceof WebSocketProtocolError) this.#error = error;
      throw error;
    }
  }

  #onFrame(frame: Frame): ReceivedEvent | null {
    switch (frame.opcode) {
      case OPCODE.close: {
        const { code, reason } = parseClosePayload(frame.payload);
        return { type: "close", code, reason };
      }
      case OPCODE.ping:
        return { type: "ping", payload: frame.payload };
      case OPCODE.pong:
        return { type: "pong", payload: frame.payload };
      case OPCODE.continuation:
        if (this.#messageOpcode === null) {
          throw new WebSocketProtocolError(CLOSE.protocolError, "A continuation frame arrived with no message in progress.");
        }
        return this.#addFragment(frame);
      default:
        // text or binary: the FrameParser has refused every other opcode.
        if (this.#messageOpcode !== null) {
          throw new WebSocketProtocolError(
            CLOSE.protocolError,
            "A new message started before the fragmented message in progress was finished.",
          );
        }
        this.#messageOpcode = frame.opcode;
        this.#messageBytes = 0;
        if (frame.opcode === OPCODE.text) this.#decoder = fatalUtf8Decoder();
        return this.#addFragment(frame);
    }
  }

  #addFragment(frame: Frame): ReceivedEvent | null {
    this.#messageBytes += frame.payload.length;
    if (this.#messageBytes > this.#maxMessageBytes) {
      throw new WebSocketProtocolError(
        CLOSE.tooBig,
        `A message of more than ${String(this.#maxMessageBytes)} bytes exceeds the limit.`,
      );
    }
    // A decoder exists exactly while a text message is in progress.
    const decoder = this.#decoder;
    if (decoder !== null) {
      this.#textParts.push(decodeText(decoder, frame.payload, !frame.fin));
    } else {
      this.#binaryChunks.push(frame.payload);
    }
    if (!frame.fin) return null;

    const event: ReceivedEvent =
      decoder !== null
        ? { type: "text", data: this.#textParts.join("") }
        : { type: "binary", data: joinChunks(this.#binaryChunks, this.#messageBytes) };
    this.#messageOpcode = null;
    this.#messageBytes = 0;
    this.#binaryChunks = [];
    this.#textParts = [];
    this.#decoder = null;
    return event;
  }
}

/**
 * Decode one fragment of a text message; `stream` holds back an incomplete trailing sequence for
 * the next fragment, and the fatal decoder throws as soon as a sequence cannot become valid.
 */
function decodeText(decoder: TextDecoder, payload: Uint8Array, stream: boolean): string {
  try {
    return decoder.decode(payload, { stream });
  } catch {
    throw new WebSocketProtocolError(CLOSE.invalidPayload, "A text message is not valid UTF-8.");
  }
}
