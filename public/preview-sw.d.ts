/**
 * Types for `preview-sw.js`, the preview service worker.
 *
 * The worker has to be a plain module file in `public/` — Vite copies it verbatim and the
 * browser registers it by URL — so it cannot be written in TypeScript. This declaration is
 * what lets `tests/preview-service-worker.test.ts` import it and still be type-checked.
 *
 * Keep it in step with the exports in `preview-sw.js`; the test fails loudly if a function
 * it uses disappears.
 */

export interface PreviewSnapshotFile {
  path: string;
  body: Uint8Array | string;
  headers?: Record<string, string>;
}

export interface PreviewSnapshotMessage {
  buildId: string;
  fallbackPath?: string | null;
  files: PreviewSnapshotFile[];
}

export interface PreviewWorkerState {
  readonly snapshot: {
    buildId: string;
    fallbackPath: string | null;
    files: Map<string, { body: Uint8Array | string; headers: Record<string, string>; size: number }>;
    publishedAt: number;
  } | null;
}

export const PREVIEW_PREFIX: string;

export function handlePreviewRequest(
  request: { url: string; method?: string },
  state: PreviewWorkerState,
): Response | null;

export function installSnapshot(message: PreviewSnapshotMessage): number;

export function currentBuildId(): string | null;

export function clearSnapshot(): void;

/** The session a running app is being forwarded under, or null in static mode. */
export function installForwarder(message: {
  buildId: string | null;
  timeoutMs?: number;
}): string | null;

export function clearForwarder(): void;

export function forwarderBuildId(): string | null;

export interface ForwardRequestOptions {
  requestId?: string;
  /** How long a *claimed* request may take. Default 30 s. */
  timeoutMs?: number;
  /** How long a page has to claim the request. Default 2 s. */
  ownershipMs?: number;
  /** What to answer when no page claims the request: the snapshot path's own response. */
  fallback?: () => Response;
  post: (message: unknown) => void;
  /** The URL to forward, when it is not `request.url` (a port frame's routed subresource). */
  url?: string;
  /** The `buildId` the message names. Default: the installed forwarder's session. */
  buildId?: string | null;
  /** Adjust a streamed answer's headers. Default: `x-larpable-served-by: app`. */
  decorate?: (headers: Headers) => void;
  /** How long a streamed body may go without a chunk. Default 5 min. */
  stallMs?: number;
  /** The request body cap. Default `MAX_REQUEST_BODY_BYTES`. */
  maxBodyBytes?: number;
}

/** The request shape the worker reads. A DOM `Request` satisfies it. */
export interface ForwardableRequest {
  url: string;
  method?: string;
  headers?: Headers;
  mode?: string;
  destination?: string;
  /** Read incrementally (and cancelled past the cap) when present. */
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  /** The frame's abort (a FetchEvent request's `signal`): cancels the forward at any stage. */
  signal?: AbortSignal;
}

/**
 * The largest request body the worker forwards. Equal to the gateway's
 * `DEFAULT_GUEST_HTTP_LIMITS.maxRequestBodyBytes` (asserted in `tests/gateway/port-route.test.ts`).
 */
export const MAX_REQUEST_BODY_BYTES: number;

/** The request's declared `Content-Length`, or null when absent or malformed. */
export function declaredContentLength(request: { headers?: Headers }): number | null;

/** The 413 plain-text answer for an upload over the cap. */
export function requestTooLargeResponse(maxBytes?: number, size?: number | null): Response;

/** Read a request body without ever holding more than `maxBytes` of it. */
export function readRequestBody(
  request: ForwardableRequest,
  maxBytes?: number,
): Promise<{ body: ArrayBuffer | null; tooLarge?: undefined } | { tooLarge: true; size: number | null }>;

/** The worker's end of a stream channel: a `MessagePort` or anything shaped like one. */
export interface StreamPortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
  close(): void;
  start?(): void;
}

/**
 * Ask the pages for one request's bytes.
 *
 * Resolves with the claiming page's answer, with `fallback()` when no page claims it inside the
 * ownership window, or with a 504 when a claim is never answered.
 */
export function forwardRequest(
  request: ForwardableRequest,
  options: ForwardRequestOptions,
): Promise<Response>;

export function settleForward(message: {
  requestId: string;
  status?: number;
  headers?: Record<string, string>;
  body?: ArrayBuffer | null;
}): boolean;

/** A page owns the request; with a port (or `message.port`) the answer is streamed. */
export function claimForward(message: { requestId: string; port?: StreamPortLike }, port?: StreamPortLike | null): boolean;

/** `/__preview__/port-<n>/<path>?q` → its port and origin-form target, or null. */
export function portRouteOf(url: string): { routeId: string; port: number; target: string } | null;

/** A port frame's same-origin, out-of-scope request → the port route URL to forward, or null. */
export function clientRouteFor(requestUrl: string, clientUrl: string): string | null;

/** CORP on every port answer; COEP/COOP on documents unless the guest set them. */
export function decoratePortResponseHeaders(headers: Headers, request: { mode?: string; destination?: string }): void;

/** The 502 when no page claims a port-route request. */
export function noGatewayResponse(port: number): Response;

/** A request's headers as ordered, lower-cased pairs. */
export function requestHeaderPairs(request: { headers?: Headers }): Array<[string, string]>;

/** The worker's end of a streamed forward: sends the body, resolves on the page's head. */
export function streamForwardReply(
  port: StreamPortLike,
  options: {
    body: ArrayBuffer | null;
    decorate?: (headers: Headers) => void;
    stallMs?: number;
    /** The frame's abort: posts `{t:"cancel"}` at any stage, before or after the head. */
    signal?: AbortSignal;
  },
): Promise<Response>;

export function forwardResponse(reply: { status?: number; headers?: Record<string, string>; body?: ArrayBuffer | null }): Response;

/** `/__preview__/ws-shim.js`: where the gateway's injected `<script>` loads the WebSocket shim. */
export const WS_SHIM_PATH: string;
/** The static file the worker serves for it. */
export const WS_SHIM_FILE: string;
/** `/__preview__/capture-shim.js`: console and network capture (PRD 07 §18.5). */
export const CAPTURE_SHIM_PATH: string;
/** The static file the worker serves for it. */
export const CAPTURE_SHIM_FILE: string;
/** The shim a URL names, or null. One entry exists per injected shim. */
export function shimForRequest(
  rawUrl: string,
  origin: string,
): { path: string; file: string; what: string } | null;
/** True for any shim's URL on `origin`. */
export function isWsShimRequest(rawUrl: string, origin: string): boolean;
