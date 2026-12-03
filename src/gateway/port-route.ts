/**
 * The `port-<n>` preview route: `/__preview__/port-3000/<path>` is `http://localhost:3000/<path>`
 * inside the workspace (PRD 07 §4.1, §5.1–5.6).
 *
 * The chain: iframe → `public/preview-sw.js` (intercepts the request, broadcasts it) → **this
 * module** on the page that owns the kernel (claims it, opens a stream channel) →
 * `guestHttpRequest` over `connect(port)` → the guest's server. The response streams back the
 * same way, chunk by chunk.
 *
 * What this route does *not* do is rewrite bodies (PRD §5.6: no blanket string replacement). The
 * single exception is explicit and tested: a document's HTML gets one `<script>` at the start of
 * `<head>` that loads the WebSocket shim (`html-inject.ts`, `ws-bridge.ts`), because a service
 * worker cannot see `new WebSocket()`. The
 * service worker instead routes a port frame's root-absolute *subresource* requests (`/src/x.ts`,
 * `/api/y`) to the same port by the requesting client (see `clientRouteFor` in the worker), and
 * redirects are mapped explicitly (`mapLocation`). What still escapes is a root-absolute
 * *navigation* (`<a href="/about">`): it leaves the worker's scope. A dedicated preview origin,
 * where the guest owns `/`, is the Phase 2 fix.
 *
 * Security properties, each tested:
 * - only a valid port 1–65535 that `isPortAllowed` accepts is dialled, and `connect` itself can
 *   only reach the guest's loopback;
 * - the Larpable origin's cookies and any `x-larpable-*` header are dropped; the guest's cookies
 *   live in a per-port jar (`cookies.ts`);
 * - errors answer with a plain-text page that says what happened, never a hang.
 */

import type { GuestConnect } from "../env/guest-connect";
import { isValidGuestPort } from "../env/guest-connect";
import { CookieJar } from "./cookies";
import { GatewayError, statusForGatewayError, toGatewayError } from "./errors";
import {
  filterRequestHeaders,
  filterResponseHeaders,
  headerValue,
  headerValues,
  mapLocation,
  mapRequestOrigin,
  type HeaderPairs,
} from "./headers";
import { injectShimStream, shouldInjectShim, SHIM_TAGS } from "./html-inject";
import { DEFAULT_GUEST_HTTP_LIMITS, guestHttpRequest, type GuestHttpLimits } from "./http";
import { FORWARD_CLAIM_MESSAGE, FORWARD_REQUEST_MESSAGE } from "../preview/forwarder";
import { claimWithStream, type ClaimTarget, type StreamedAnswer } from "../preview/forward-channel";

export const PREVIEW_ROUTE_PREFIX = "/__preview__/";

/** `3000` → `port-3000`: the route id in `/__preview__/<id>/`. */
export function portRouteId(port: number): string {
  return `port-${String(port)}`;
}

/** `port-3000` → 3000; anything else (leading zeros, out of range, other ids) → null. */
export function parsePortRouteId(id: string): number | null {
  const match = /^port-([1-9]\d{0,4})$/.exec(id);
  if (match === null) return null;
  const port = Number(match[1]);
  return isValidGuestPort(port) ? port : null;
}

/** `/__preview__/port-3000/`, with the trailing slash. */
export function portRouteBase(port: number): string {
  return `${PREVIEW_ROUTE_PREFIX}${portRouteId(port)}/`;
}

/** The preview URL for a guest path (`/x?y`), e.g. for the address bar. */
export function portRouteUrl(port: number, target = "/"): string {
  const path = target.startsWith("/") ? target.slice(1) : target;
  return `${portRouteBase(port)}${path}`;
}

/**
 * Parse a preview URL into its port and origin-form target (path + query, never the fragment).
 * `/__preview__/port-3000` without the slash is the route's root.
 */
export function parsePortRouteUrl(url: string): { port: number; target: string; origin: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!parsed.pathname.startsWith(PREVIEW_ROUTE_PREFIX)) return null;
  const rest = parsed.pathname.slice(PREVIEW_ROUTE_PREFIX.length);
  const slash = rest.indexOf("/");
  const id = slash === -1 ? rest : rest.slice(0, slash);
  const port = parsePortRouteId(id);
  if (port === null) return null;
  const path = slash === -1 ? "/" : rest.slice(slash);
  return { port, target: `${path}${parsed.search}`, origin: parsed.origin };
}

/** One request for a guest port, as the worker forwarded it. */
export interface PortRequest {
  port: number;
  method: string;
  /** Path + query. */
  target: string;
  headers: HeaderPairs;
  body: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array> | null;
  /** The Larpable origin the frame runs on, for `Origin`/`Referer` mapping. */
  appOrigin: string;
  /**
   * A navigation or frame load (the worker's `request.mode`/`destination`), as opposed to a
   * `fetch()` or subresource. Only a document's HTML gets the WebSocket shim (`html-inject.ts`).
   */
  isDocument?: boolean;
}

export interface PortGatewayOptions {
  connect: GuestConnect;
  /**
   * Approved ports (PRD §15: "only route approved workspace-local ports"). Default: any valid port.
   * May be async, so the app can re-poll discovery once before refusing a server that has just
   * started listening.
   */
  isPortAllowed?: (port: number) => boolean | Promise<boolean>;
  limits?: Partial<GuestHttpLimits>;
  /** Per-port cookie jars. Default: a fresh map (cookies live as long as the gateway). */
  jars?: Map<number, CookieJar>;
  signal?: AbortSignal;
}

const encoder = new TextEncoder();

/** A plain-text answer the frame can show (with the headers a cross-origin-isolated frame needs). */
export function gatewayErrorAnswer(status: number, message: string): StreamedAnswer {
  return {
    status,
    statusText: "",
    headers: [
      ["content-type", "text/plain; charset=utf-8"],
      ["cache-control", "no-store"],
      ["x-content-type-options", "nosniff"],
      ["x-larpable-gateway-error", "1"],
    ],
    body: encoder.encode(message),
  };
}

/** `gzip`/`deflate` bodies decoded on the page, for servers that ignore `Accept-Encoding: identity`. */
function decodeContent(
  headers: HeaderPairs,
  body: ReadableStream<Uint8Array> | null,
): { headers: HeaderPairs; body: ReadableStream<Uint8Array> | null } {
  const encoding = headerValue(headers, "content-encoding")?.trim().toLowerCase() ?? null;
  if (body === null || encoding === null || encoding === "identity") return { headers, body };
  if ((encoding !== "gzip" && encoding !== "deflate") || typeof DecompressionStream === "undefined") {
    return { headers, body };
  }
  const decoded = body.pipeThrough(new DecompressionStream(encoding) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return { headers: headers.filter(([name]) => name !== "content-encoding"), body: decoded };
}

/**
 * Serve one request from a guest port and return what the frame should see.
 *
 * Never throws: a gateway failure becomes a plain-text answer with a status from
 * `statusForGatewayError` (502 "nothing is listening on port 3000", 504 timeout, 413 too large).
 */
export async function servePortRequest(request: PortRequest, options: PortGatewayOptions): Promise<StreamedAnswer> {
  const routeBase = portRouteBase(request.port);
  if (!isValidGuestPort(request.port)) {
    return gatewayErrorAnswer(400, `Port ${String(request.port)} is not a TCP port.`);
  }
  let allowed = true;
  if (options.isPortAllowed !== undefined) {
    try {
      allowed = await options.isPortAllowed(request.port);
    } catch {
      allowed = false;
    }
  }
  if (!allowed) {
    return gatewayErrorAnswer(
      403,
      `Port ${String(request.port)} is not a forwarded port of this workspace, so the preview will not connect to it.`,
    );
  }

  // The frame gave up already (navigation, abort): do not dial the guest at all.
  if (options.signal?.aborted === true) {
    return gatewayErrorAnswer(statusForGatewayError("aborted"), "The request was cancelled.");
  }
  // The worker refuses an oversized upload before reading it (`MAX_REQUEST_BODY_BYTES`); this is
  // the defensive second check, so a buffered body over the cap never reaches the guest socket.
  const maxBodyBytes = options.limits?.maxRequestBodyBytes ?? DEFAULT_GUEST_HTTP_LIMITS.maxRequestBodyBytes;
  const bufferedBytes =
    request.body instanceof ArrayBuffer || request.body instanceof Uint8Array ? request.body.byteLength : null;
  if (bufferedBytes !== null && bufferedBytes > maxBodyBytes) {
    return gatewayErrorAnswer(
      413,
      `The request body (${String(bufferedBytes)} bytes) is larger than the preview's ${String(maxBodyBytes)}-byte upload limit, so it was not sent to the app.`,
    );
  }

  const jars = options.jars ?? new Map<number, CookieJar>();
  let jar = jars.get(request.port);
  if (jar === undefined) {
    jar = new CookieJar();
    jars.set(request.port, jar);
  }

  try {
    const filtered = mapRequestOrigin(filterRequestHeaders(request.headers), {
      port: request.port,
      appOrigin: request.appOrigin,
      routeBase,
    });
    const response = await guestHttpRequest(
      options.connect,
      {
        port: request.port,
        method: request.method,
        target: request.target,
        headers: filtered,
        cookie: jar.header(request.target),
        body: request.body,
      },
      { ...(options.signal === undefined ? {} : { signal: options.signal }), ...(options.limits === undefined ? {} : { limits: options.limits }) },
    );

    jar.store(headerValues(response.headers, "set-cookie"), request.target);
    let headers = filterResponseHeaders(response.headers)
      .filter(([name]) => name !== "set-cookie" && name !== "set-cookie2")
      .map(([name, value]): [string, string] =>
        name === "location" ? [name, mapLocation(value, request.port, routeBase)] : [name, value],
      );
    const decoded = decodeContent(headers, response.body);
    headers = decoded.headers;
    let body = decoded.body;
    if (body !== null && shouldInjectShim({ isDocument: request.isDocument === true, status: response.status, headers })) {
      // The byte-level changes a document gets: the WebSocket shim's <script> (PRD §5.3) and the
      // console/network capture shim (PRD 07 §18.5), injected together so neither can be forgotten.
      body = injectShimStream(body, SHIM_TAGS);
      headers.push(["x-larpable-ws-shim", "1"]);
    }
    headers.push(["x-larpable-served-by", portRouteId(request.port)]);
    return { status: response.status, statusText: response.statusText, headers, body };
  } catch (error) {
    const failure = error instanceof GatewayError ? error : toGatewayError(error);
    return gatewayErrorAnswer(statusForGatewayError(failure.code), failure.message);
  }
}

/** Where forwarded requests arrive (`navigator.serviceWorker`), as a minimal structural type. */
export interface GatewayMessageContainer {
  addEventListener(type: "message", listener: (event: GatewayMessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: GatewayMessageEvent) => void): void;
}

export interface GatewayMessageEvent {
  data: unknown;
  source?: ClaimTarget | null;
}

export interface PortGateway {
  dispose(): void;
  /** Requests answered (head sent). */
  answered(): number;
  /** Failure messages, newest last. */
  failures(): readonly string[];
}

export interface AttachPortGatewayOptions extends Omit<PortGatewayOptions, "signal"> {
  container: GatewayMessageContainer;
  onError?: (message: string, port: number) => void;
}

/**
 * Answer the worker's forwarded requests for `port-<n>` routes.
 *
 * Only messages whose URL is a port route are claimed; everything else (a build session, an
 * `app-*` session) is left to `attachPreviewForwarder`. A disallowed port is still claimed — and
 * answered with a 403 — so the frame learns why instead of waiting for a timeout.
 */
export function attachPortGateway(options: AttachPortGatewayOptions): PortGateway {
  let count = 0;
  const failures: string[] = [];
  const jars = options.jars ?? new Map<number, CookieJar>();

  const listener = (event: GatewayMessageEvent) => {
    const data = event.data as {
      type?: unknown;
      requestId?: unknown;
      url?: unknown;
      method?: unknown;
      headers?: unknown;
      hasBody?: unknown;
      stream?: unknown;
      mode?: unknown;
      destination?: unknown;
    } | null;
    if (data === null || typeof data !== "object" || data.type !== FORWARD_REQUEST_MESSAGE) return;
    if (typeof data.requestId !== "string" || typeof data.url !== "string") return;
    const route = parsePortRouteUrl(data.url);
    if (route === null) return;
    // Only the streamed protocol: a worker old enough not to offer it predates port routes.
    if (data.stream !== true) return;
    const stream = claimWithStream(event.source, data.requestId, FORWARD_CLAIM_MESSAGE);
    if (stream === null) return;

    const headers: HeaderPairs = Array.isArray(data.headers)
      ? (data.headers as unknown[]).filter(
          (pair): pair is [string, string] =>
            Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string",
        )
      : [];
    const method = typeof data.method === "string" ? data.method : "GET";
    const hasBody = data.hasBody === true;
    const isDocument =
      data.mode === "navigate" || data.destination === "document" || data.destination === "iframe" || data.destination === "frame";

    void (async () => {
      const body = hasBody ? await stream.body() : null;
      // The worker cancelled before sending the body (the frame aborted, the upload was over the
      // cap, the claim came too late): nobody is listening, so no guest socket is opened.
      if (stream.signal.aborted) return;
      const answer = await servePortRequest(
        { port: route.port, method, target: route.target, headers, body, appOrigin: route.origin, isDocument },
        {
          connect: options.connect,
          jars,
          signal: stream.signal,
          ...(options.isPortAllowed === undefined ? {} : { isPortAllowed: options.isPortAllowed }),
          ...(options.limits === undefined ? {} : { limits: options.limits }),
        },
      );
      // Cancelled while the guest was answering: `guestHttpRequest` saw the same signal and closed
      // the socket; there is no frame left to tell, and a cancellation is not a failure.
      if (stream.signal.aborted && answer.headers.some(([name]) => name === "x-larpable-gateway-error")) return;
      if (answer.headers.some(([name]) => name === "x-larpable-gateway-error")) {
        const message = new TextDecoder().decode(answer.body as Uint8Array);
        failures.push(message);
        options.onError?.(message, route.port);
      }
      count += 1;
      await stream.respond(answer);
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message);
      options.onError?.(message, route.port);
    });
  };

  options.container.addEventListener("message", listener);
  return {
    dispose() {
      options.container.removeEventListener("message", listener);
    },
    answered: () => count,
    failures: () => [...failures],
  };
}
