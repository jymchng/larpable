/**
 * Install the port gateway on the page that owns the kernel: register the preview worker and
 * answer its `port-<n>` requests through `connect`.
 *
 * This is the one call the browser UI needs for "type `localhost:3000`": after it resolves,
 * pointing an iframe at `portRouteUrl(3000, "/")` renders the guest's server. It is separate from
 * `attachGuestServer` (`src/preview/attach.ts`), which serves *one* configured `app-*` session;
 * the gateway serves every approved port at once and needs no per-port setup.
 */

import type { GuestConnect } from "../env/guest-connect";
import {
  browserWorkerContainer,
  registerPreviewWorker,
  type PreviewWorkerContainer,
} from "../preview/client";
import type { CookieJar } from "./cookies";
import type { GuestHttpLimits } from "./http";
import { createConnectionPool, type ConnectionPoolLimits, type GuestConnectionPool } from "./pool";
import { attachPortGateway, portRouteUrl, type GatewayMessageContainer, type PortGateway } from "./port-route";
import { attachWebSocketBridge, type BridgeWindow, type WebSocketBridge, type WebSocketBridgeOptions } from "./ws-bridge";

export interface InstallPortGatewayOptions {
  /** `environment.guestConnect.bind(environment)` in the app. */
  connect: GuestConnect;
  /** Default: `navigator.serviceWorker`. Null means "no service worker in this browser". */
  container?: PreviewWorkerContainer | null;
  isPortAllowed?: (port: number) => boolean | Promise<boolean>;
  limits?: Partial<GuestHttpLimits>;
  jars?: Map<number, CookieJar>;
  onError?: (message: string, port: number) => void;
  /**
   * Where preview frames ask for WebSockets (`public/preview-ws-shim.js` posts to its top
   * window). Default: this page's `window`; null means "no WebSocket tunnel".
   */
  window?: BridgeWindow | null;
  webSocketLimits?: WebSocketBridgeOptions["limits"];
  socketLimits?: WebSocketBridgeOptions["socketLimits"];
  /** Keep-alive reuse of HTTP connections per port (`pool.ts`). False: one connection per request. */
  connectionPool?: Partial<ConnectionPoolLimits> | false;
}

/** The HTTP gateway plus the WebSocket tunnel, disposed together. */
export interface InstalledPortGateway extends PortGateway {
  /** Null when there is no window to listen on (tests, workers). */
  webSockets: WebSocketBridge | null;
  /** The HTTP keep-alive pool, or null when pooling is off. */
  connections: GuestConnectionPool | null;
  /**
   * `port` became unavailable: end every tunnelled WebSocket to it and close its idle HTTP
   * connections. Returns the number of WebSockets ended.
   */
  closePort(port: number): number;
}

export type InstallPortGatewayResult =
  | { ok: true; gateway: InstalledPortGateway; urlFor(port: number, path?: string): string }
  | { ok: false; message: string };

export async function installPortGateway(options: InstallPortGatewayOptions): Promise<InstallPortGatewayResult> {
  const container = options.container === undefined ? browserWorkerContainer() : options.container;
  if (container === null) {
    return {
      ok: false,
      message:
        "This browser has no service worker, so workspace ports cannot be previewed: the frame's " +
        "requests would reach this app instead of the workspace.",
    };
  }
  // One jar per port for both HTTP and WebSockets: a session cookie set by a page rides the upgrade.
  const jars = options.jars ?? new Map<number, CookieJar>();
  // HTTP requests reuse idle keep-alive sockets per port; WebSockets always dial their own.
  const connections = options.connectionPool === false ? null : createConnectionPool(options.connect, options.connectionPool);
  // Listen before the worker can forward anything, so no request is broadcast to nobody.
  const http = attachPortGateway({
    // The same object as the registration's container: `Client.postMessage` fires there.
    container: container as unknown as GatewayMessageContainer,
    connect: connections?.connect ?? options.connect,
    ...(options.isPortAllowed === undefined ? {} : { isPortAllowed: options.isPortAllowed }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    jars,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  const bridgeWindow = options.window === undefined ? browserWindow() : options.window;
  const webSockets =
    bridgeWindow === null
      ? null
      : attachWebSocketBridge({
          connect: options.connect,
          window: bridgeWindow,
          jars,
          ...(options.isPortAllowed === undefined ? {} : { isPortAllowed: options.isPortAllowed }),
          ...(options.onError === undefined ? {} : { onError: options.onError }),
          ...(options.webSocketLimits === undefined ? {} : { limits: options.webSocketLimits }),
          ...(options.socketLimits === undefined ? {} : { socketLimits: options.socketLimits }),
        });
  const gateway: InstalledPortGateway = {
    dispose() {
      http.dispose();
      webSockets?.dispose();
      connections?.dispose();
    },
    answered: () => http.answered(),
    failures: () => http.failures(),
    webSockets,
    connections,
    closePort: (port) => {
      connections?.closePort(port);
      return webSockets?.closePort(port) ?? 0;
    },
  };
  try {
    await registerPreviewWorker({ container });
  } catch (error) {
    gateway.dispose();
    return {
      ok: false,
      message: `The preview worker could not be registered, so workspace ports cannot be previewed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  return { ok: true, gateway, urlFor: (port, path = "/") => portRouteUrl(port, path) };
}

/** This page's window, when there is one. */
function browserWindow(): BridgeWindow | null {
  return typeof window === "undefined" ? null : (window as unknown as BridgeWindow);
}
