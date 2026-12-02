/**
 * The page's end of the preview WebSocket tunnel (PRD 07 §5.3, §15).
 *
 * A preview frame's `new WebSocket(…)` is answered by the shim (`public/preview-ws-shim.js`),
 * which posts `larpable:ws:open` with a `MessagePort` to the window that owns the machine — this
 * page. The bridge checks the request, opens the WebSocket inside the guest
 * (`openGuestWebSocket`), and relays whole messages over the port:
 *
 *     frame (shim)  ──open + port──▶  bridge  ──connect(port) + RFC 6455──▶  guest server
 *          ◀── accepted / open / message / sent / error / close ──
 *          ── send / close / ack ──▶
 *
 * What is checked before anything is dialled:
 * - the message comes from this app's own origin and from a frame *inside this page* (or a
 *   window it opened) — another tab or a cross-origin frame cannot borrow the tunnel;
 * - the port is a valid TCP port that the gateway's `isPortAllowed` admits (the same policy as
 *   HTTP: discovered, not unavailable), and the path is an origin-form target;
 * - at most `maxSocketsPerFrame` sockets per frame and `maxSockets` in total.
 *
 * What the guest sees: `Host: localhost:<port>`, `Origin: http://localhost:<port>` (what the
 * developer's own browser would send), and cookies from the gateway's per-port jar — never the
 * Larpable origin's cookies or credentials.
 *
 * Backpressure, guest → frame: every message carries its size; the shim acks it after
 * dispatching, and once `creditBytes` are unacknowledged the bridge stops reading the guest socket
 * (which stops vsock credit, which stops the server). Frame → guest: the shim's `bufferedAmount`
 * goes down only when the bridge reports a message `sent` (written to the guest socket).
 *
 * Cleanup: a socket closes when the frame closes it, when the frame's document goes away (the
 * shim's `pagehide`, the port's `close` event where the browser has one, and a sweep for removed
 * frames), when the port is reported unavailable (`closePort`), and when the bridge is disposed.
 */

import type { GuestConnect } from "../env/guest-connect";
import { isValidGuestPort } from "../env/guest-connect";
import { CookieJar } from "./cookies";
import { GatewayError, toGatewayError } from "./errors";
import { guestHost } from "./headers";
import {
  openGuestWebSocket,
  type GuestWebSocket,
  type GuestWebSocketCloseEvent,
  type GuestWebSocketLimits,
} from "./websocket";
import { CLOSE } from "./websocket-frames";

export const WS_OPEN_MESSAGE = "larpable:ws:open";
export const WS_PROTOCOL_VERSION = 1;

export interface WebSocketBridgeLimits {
  maxSocketsPerFrame: number;
  maxSockets: number;
  /** Unacknowledged guest → frame bytes before the bridge stops reading. Default 8 MiB. */
  creditBytes: number;
  /** How often removed frames are swept. Default 5 s. */
  sweepIntervalMs: number;
}

export const DEFAULT_WEBSOCKET_BRIDGE_LIMITS: Readonly<WebSocketBridgeLimits> = {
  maxSocketsPerFrame: 32,
  maxSockets: 256,
  creditBytes: 8 * 1024 * 1024,
  sweepIntervalMs: 5_000,
};

/** The subset of `MessagePort` the bridge uses. */
export interface BridgePort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message" | "close", listener: (event: { data?: unknown }) => void): void;
  start?(): void;
  close(): void;
}

export interface BridgeMessageEvent {
  data: unknown;
  origin: string;
  source: unknown;
  ports: readonly BridgePort[];
}

/** Where the shim's requests arrive: the app's `window`. */
export interface BridgeWindow {
  addEventListener(type: "message", listener: (event: BridgeMessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: BridgeMessageEvent) => void): void;
  readonly location: { readonly origin: string };
}

export interface WebSocketBridgeOptions {
  connect: GuestConnect;
  window: BridgeWindow;
  isPortAllowed?: (port: number) => boolean | Promise<boolean>;
  /** Shared with the HTTP gateway, so a session cookie set over HTTP rides the upgrade. */
  jars?: Map<number, CookieJar>;
  /** Default: a frame of `window` (at any depth) or a window it opened. */
  isTrustedSource?: (source: unknown) => boolean;
  limits?: Partial<WebSocketBridgeLimits>;
  socketLimits?: Partial<GuestWebSocketLimits>;
  onError?: (message: string, port: number) => void;
}

export interface WebSocketBridge {
  dispose(): void;
  /** Sockets currently connecting or open. */
  active(): number;
  /** End every socket to `port` (it became unavailable). Returns how many. */
  closePort(port: number, reason?: string): number;
}

/** True when `source` is a frame nested (at any depth) in `owner`, or a window `owner` opened. */
export function isOwnFrame(owner: unknown, source: unknown): boolean {
  if (source === null || typeof source !== "object" || source === owner) return false;
  let current: unknown = source;
  for (let depth = 0; depth < 16; depth += 1) {
    let parent: unknown;
    let opener: unknown = null;
    try {
      parent = (current as { parent?: unknown }).parent;
      if (depth === 0) opener = (current as { opener?: unknown }).opener;
    } catch {
      return false;
    }
    if (opener === owner) return true;
    if (parent === owner) return true;
    if (parent === null || parent === undefined || parent === current) return false;
    current = parent;
  }
  return false;
}

interface OpenRequest {
  id: string;
  port: number;
  path: string;
  protocols: string[];
}

/** The shim's open message, validated; null for anything malformed. */
export function parseOpenRequest(data: unknown): OpenRequest | null {
  if (data === null || typeof data !== "object") return null;
  const message = data as Record<string, unknown>;
  if (message.type !== WS_OPEN_MESSAGE || message.version !== WS_PROTOCOL_VERSION) return null;
  const { id, port, path, protocols } = message;
  if (typeof id !== "string" || id.length === 0 || id.length > 128) return null;
  if (!isValidGuestPort(port)) return null;
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 8192 || /[\s\0#]/.test(path)) return null;
  if (protocols !== undefined && !Array.isArray(protocols)) return null;
  const list = (protocols ?? []) as unknown[];
  if (list.length > 32 || !list.every((each) => typeof each === "string" && each.length <= 256)) return null;
  return { id, port, path, protocols: list as string[] };
}

/** Byte length of a message as the shim counts it. */
function sizeOf(data: string | Uint8Array): number {
  return typeof data === "string" ? new TextEncoder().encode(data).length : data.length;
}

interface Tunnel {
  source: unknown;
  port: number;
  channel: BridgePort;
  abort: AbortController;
  socket: GuestWebSocket | null;
  closed: boolean;
  unacked: number;
  resume: (() => void) | null;
  end(code: number, reason: string, wasClean: boolean): void;
}

/**
 * End a tunnel from the page's side: tell the frame first (so the socket's own close report,
 * which follows, is not what the frame sees), then stop connecting or close the guest socket.
 */
function shut(tunnel: Tunnel, code: number, reason: string, mode: "close" | "abort"): void {
  tunnel.end(code, reason, false);
  if (tunnel.socket === null) tunnel.abort.abort();
  else if (mode === "close") tunnel.socket.close(code, "");
  else tunnel.socket.abort(code, "");
}

export function attachWebSocketBridge(options: WebSocketBridgeOptions): WebSocketBridge {
  const limits: WebSocketBridgeLimits = { ...DEFAULT_WEBSOCKET_BRIDGE_LIMITS, ...options.limits };
  const jars = options.jars ?? new Map<number, CookieJar>();
  const appOrigin = options.window.location.origin;
  const trusted = options.isTrustedSource ?? ((source: unknown) => isOwnFrame(options.window, source));
  const tunnels = new Set<Tunnel>();
  let disposed = false;

  const report = (message: string, port: number) => {
    try {
      options.onError?.(message, port);
    } catch {
      // a reporter must not break the tunnel
    }
  };

  const jarFor = (port: number): CookieJar => {
    let jar = jars.get(port);
    if (jar === undefined) {
      jar = new CookieJar();
      jars.set(port, jar);
    }
    return jar;
  };

  /** Refuse before anything was opened: an error the shim logs, then 1006 as a browser reports it. */
  const refuse = (channel: BridgePort, message: string) => {
    try {
      channel.postMessage({ t: "accepted" });
      channel.postMessage({ t: "error", message });
      channel.postMessage({ t: "close", code: CLOSE.abnormal, reason: "", wasClean: false });
      channel.close();
    } catch {
      // gone
    }
  };

  const open = async (request: OpenRequest, channel: BridgePort, source: unknown) => {
    const perFrame = [...tunnels].filter((each) => each.source === source).length;
    if (perFrame >= limits.maxSocketsPerFrame || tunnels.size >= limits.maxSockets) {
      const message = `Too many WebSockets: a preview may hold ${String(limits.maxSocketsPerFrame)} per page (${String(limits.maxSockets)} in all).`;
      report(message, request.port);
      refuse(channel, message);
      return;
    }

    const tunnel: Tunnel = {
      source,
      port: request.port,
      channel,
      abort: new AbortController(),
      socket: null,
      closed: false,
      unacked: 0,
      resume: null,
      end(code, reason, wasClean) {
        if (tunnel.closed) return;
        tunnel.closed = true;
        tunnels.delete(tunnel);
        tunnel.resume?.();
        tunnel.resume = null;
        try {
          channel.postMessage({ t: "close", code, reason, wasClean });
          channel.close();
        } catch {
          // gone
        }
      },
    };
    tunnels.add(tunnel);
    const post = (message: unknown, transfer?: Transferable[]) => {
      if (tunnel.closed) return;
      try {
        channel.postMessage(message, transfer);
      } catch {
        // gone
      }
    };

    channel.addEventListener("message", (event) => {
      const data = event.data as { t?: unknown; data?: unknown; code?: unknown; reason?: unknown; bytes?: unknown } | null;
      if (data === null || typeof data !== "object") return;
      if (data.t === "send") {
        const socket = tunnel.socket;
        if (socket === null || tunnel.closed) return;
        let payload: string | Uint8Array;
        if (typeof data.data === "string") payload = data.data;
        else if (data.data instanceof ArrayBuffer) payload = new Uint8Array(data.data);
        else return;
        const bytes = sizeOf(payload);
        socket.send(payload).then(
          () => post({ t: "sent", bytes }),
          () => post({ t: "sent", bytes }),
        );
      } else if (data.t === "close") {
        const code = typeof data.code === "number" ? data.code : CLOSE.normal;
        const reason = typeof data.reason === "string" ? data.reason : "";
        const allowed = code === CLOSE.normal || code === CLOSE.goingAway || (code >= 3000 && code <= 4999);
        if (tunnel.socket === null) {
          // Still connecting: cancel; the open's failure path reports 1006.
          tunnel.abort.abort();
          return;
        }
        if (code === CLOSE.goingAway) {
          // The frame's document is gone: nobody waits for the closing handshake.
          shut(tunnel, CLOSE.goingAway, "", "close");
          return;
        }
        tunnel.socket.close(allowed ? code : CLOSE.normal, reason);
      } else if (data.t === "ack") {
        const bytes = typeof data.bytes === "number" && Number.isFinite(data.bytes) ? data.bytes : 0;
        tunnel.unacked = Math.max(0, tunnel.unacked - bytes);
        if (tunnel.unacked <= limits.creditBytes / 2 && tunnel.resume !== null) {
          const resume = tunnel.resume;
          tunnel.resume = null;
          resume();
        }
      }
    });
    // Chromium fires `close` on a port whose other end's document is destroyed.
    channel.addEventListener("close", () => shut(tunnel, CLOSE.goingAway, "", "abort"));
    channel.start?.();
    post({ t: "accepted" });

    let allowed = true;
    if (options.isPortAllowed !== undefined) {
      try {
        allowed = await options.isPortAllowed(request.port);
      } catch {
        allowed = false;
      }
    }
    if (!allowed) {
      const message = `Port ${String(request.port)} is not a forwarded port of this workspace, so the preview's WebSocket will not connect to it.`;
      report(message, request.port);
      post({ t: "error", message });
      tunnel.end(CLOSE.abnormal, "", false);
      return;
    }
    if (tunnel.closed) return;

    const pathOnly = request.path.split("?")[0] ?? "/";
    const jar = jarFor(request.port);
    let socket: GuestWebSocket;
    try {
      socket = await openGuestWebSocket(options.connect, {
        port: request.port,
        target: request.path,
        protocols: request.protocols,
        origin: `http://${guestHost(request.port)}`,
        cookie: jar.header(pathOnly),
        signal: tunnel.abort.signal,
        ...(options.socketLimits === undefined ? {} : { limits: options.socketLimits }),
      });
    } catch (error) {
      const failure = error instanceof GatewayError ? error : toGatewayError(error);
      const message = `WebSocket to localhost:${String(request.port)}${request.path} failed: ${failure.message}`;
      if (failure.code !== "aborted") report(message, request.port);
      post({ t: "error", message });
      tunnel.end(CLOSE.abnormal, "", false);
      return;
    }
    if (tunnel.closed) {
      socket.abort(CLOSE.goingAway, "");
      return;
    }
    jar.store(socket.setCookies, pathOnly);
    tunnel.socket = socket;
    post({ t: "open", protocol: socket.protocol, extensions: socket.extensions });
    socket.start({
      onMessage: async (data) => {
        if (tunnel.closed) return;
        const bytes = sizeOf(data);
        if (typeof data === "string") {
          post({ t: "message", data, bytes });
        } else {
          // An exact copy, so the transfer hands over just this message.
          const buffer = data.slice().buffer;
          post({ t: "message", data: buffer, bytes }, [buffer]);
        }
        tunnel.unacked += bytes;
        if (tunnel.unacked > limits.creditBytes && !tunnel.closed) {
          await new Promise<void>((resolve) => {
            tunnel.resume = resolve;
          });
        }
      },
      onClose: (event: GuestWebSocketCloseEvent) => {
        tunnel.end(event.code, event.reason, event.wasClean);
      },
    });
  };

  const listener = (event: BridgeMessageEvent) => {
    if (disposed) return;
    const request = parseOpenRequest(event.data);
    if (request === null) return;
    const channel = event.ports[0];
    if (channel === undefined) return;
    if (event.origin !== appOrigin || !trusted(event.source)) {
      // Not ours to answer, and not worth a word to an untrusted sender.
      try {
        channel.close();
      } catch {
        // gone
      }
      return;
    }
    void open(request, channel, event.source).catch((error: unknown) => {
      report(error instanceof Error ? error.message : String(error), request.port);
    });
  };

  options.window.addEventListener("message", listener);

  const sweep = setInterval(() => {
    for (const tunnel of [...tunnels]) {
      let gone = false;
      try {
        gone = (tunnel.source as { closed?: unknown }).closed === true;
      } catch {
        gone = true;
      }
      if (gone) shut(tunnel, CLOSE.goingAway, "", "abort");
    }
  }, limits.sweepIntervalMs);
  (sweep as { unref?: () => void }).unref?.();

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(sweep);
      options.window.removeEventListener("message", listener);
      for (const tunnel of [...tunnels]) shut(tunnel, CLOSE.goingAway, "", "close");
    },
    active: () => tunnels.size,
    closePort(port, reason = `localhost:${String(port)} is no longer available.`) {
      let count = 0;
      for (const tunnel of [...tunnels]) {
        if (tunnel.port !== port) continue;
        count += 1;
        shut(tunnel, CLOSE.goingAway, reason.slice(0, 120), "abort");
      }
      return count;
    },
  };
}
