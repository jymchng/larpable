/**
 * The guest side of a WebSocket, scripted over `fakeSocketPair`: accept the upgrade like a real
 * server (a correct `Sec-WebSocket-Accept`), send unmasked server frames, and read the client's
 * masked frames back.
 */

import { computeAcceptKey } from "../../src/gateway/websocket-handshake";
import { FrameParser, OPCODE, encodeClosePayload, encodeFrame, type Frame } from "../../src/gateway/websocket-frames";
import type { FakeServer } from "./fake-socket";

const encoder = new TextEncoder();

export interface AcceptOptions {
  protocol?: string;
  /** Raw extra header lines, each without CRLF. */
  headers?: string[];
  /** Bytes sent in the same write as the 101 head (an immediate server message). */
  trailing?: Uint8Array;
  /** Send a wrong accept key. */
  badAccept?: boolean;
}

/** Wait for the client's upgrade request and answer 101. Returns the request head. */
export async function acceptUpgrade(server: FakeServer, options: AcceptOptions = {}): Promise<string> {
  const head = await server.request();
  const key = /sec-websocket-key: ([^\r\n]+)\r\n/i.exec(head)?.[1] ?? "";
  const accept = options.badAccept === true ? "AAAAAAAAAAAAAAAAAAAAAAAAAAA=" : await computeAcceptKey(key);
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    ...(options.protocol === undefined ? [] : [`Sec-WebSocket-Protocol: ${options.protocol}`]),
    ...(options.headers ?? []),
  ];
  const bytes = encoder.encode(`${lines.join("\r\n")}\r\n\r\n`);
  if (options.trailing === undefined) server.send(bytes);
  else {
    const joined = new Uint8Array(bytes.length + options.trailing.length);
    joined.set(bytes);
    joined.set(options.trailing, bytes.length);
    server.send(joined);
  }
  return head;
}

/** An unmasked server frame. */
export function serverFrame(opcode: number, payload: string | Uint8Array = new Uint8Array(0), fin = true): Uint8Array {
  return encodeFrame({ opcode, payload: typeof payload === "string" ? encoder.encode(payload) : payload, fin, mask: null });
}

export function serverText(text: string): Uint8Array {
  return serverFrame(OPCODE.text, text);
}

export function serverClose(code?: number, reason?: string): Uint8Array {
  return serverFrame(OPCODE.close, encodeClosePayload(code, reason));
}

/** The client's frames written after its upgrade head. */
export function clientFrames(server: FakeServer): Frame[] {
  const bytes = server.writtenBytes();
  let end = -1;
  for (let i = 3; i < bytes.length; i += 1) {
    if (bytes[i - 3] === 13 && bytes[i - 2] === 10 && bytes[i - 1] === 13 && bytes[i] === 10) {
      end = i + 1;
      break;
    }
  }
  if (end === -1) return [];
  return new FrameParser({ maxFrameBytes: 64 * 1024 * 1024, expectMasked: true }).push(bytes.subarray(end));
}

/** Poll until the client has written `count` frames (real timers). */
export async function waitForClientFrames(server: FakeServer, count: number, timeoutMs = 2_000): Promise<Frame[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frames = clientFrames(server);
    if (frames.length >= count) return frames;
    if (Date.now() > deadline) throw new Error(`only ${String(frames.length)} client frames after ${String(timeoutMs)} ms`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Resolve when `predicate` holds (real timers). */
export async function until(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
