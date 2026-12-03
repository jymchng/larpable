/**
 * The preview service worker: real URLs for a site that lives in the guest.
 *
 * A preview has to be reachable at URLs, not handed over as a string of HTML. A Vite
 * build emits `<script type="module" src="/assets/index-abc.js">`, CSS that references
 * `/assets/index-def.woff2`, dynamic `import()` calls, and an SPA router that reads
 * `location.pathname`. Faking any of that with a blob URL works until the first relative
 * import; a service worker gets it right because the browser resolves those URLs exactly
 * as it will on Netlify.
 *
 * The division of labour is the point of this file being small:
 *
 * - the page decides *what* a path means (`src/preview/routing.ts`): MIME type, cache
 *   policy, SPA fallback, staleness. It sends the finished decisions with the bytes.
 * - this worker does *only* what needs a service worker: hold the published snapshot in
 *   memory and answer `fetch` events from it.
 *
 * So there is one MIME table in the product, not two, and no `Content-Type` can disagree
 * between them. `tests/preview-service-worker.test.ts` imports this module directly and
 * asserts it against the routing module's decisions, so the two cannot drift apart
 * silently.
 *
 * It is a *module* worker (`type: "module"` at registration) with no imports, which is
 * what lets a test import it: the exports below are the same functions the `fetch` handler
 * calls, and the listeners are only registered when a service-worker scope exists.
 */

export const PREVIEW_PREFIX = "/__preview__";

/**
 * Where the worker's scope ends up. Registered with `scope: PREVIEW_PREFIX`, so the
 * browser only sends it preview requests and the app is untouched.
 */
const SCOPE = `${PREVIEW_PREFIX}/`;

/** One published build. Replaced wholesale, so a request sees one build or another. */
let snapshot = null;

function parsePath(rawUrl) {
  let pathname;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    return null;
  }

  const withoutScope = pathname.startsWith(SCOPE) ? pathname.slice(SCOPE.length) : null;
  if (withoutScope === null) return null;

  const [buildId = "", ...rest] = withoutScope.split("/");
  if (buildId.length === 0) return null;

  const segments = [];
  for (const segment of rest) {
    if (segment === "" || segment === ".") continue;
    // Rejected, never resolved: there is nothing above the build to serve.
    if (segment === "..") return null;
    segments.push(segment);
  }

  return { buildId, path: `/${segments.join("/")}` };
}

/**
 * Answer one preview request.
 *
 * Exported rather than inlined in the listener so the routing can be tested without a
 * service-worker scope, a browser, or a guest. The order of the checks matters: an empty
 * state is "no build yet" (503) before it is "missing file" (404), and a stale build id is
 * refused (409) before its bytes are looked up — a preview must never serve the previous
 * build's HTML under the current build's URL.
 */
export function handlePreviewRequest(request, state) {
  const target = parsePath(request.url);
  if (target === null) return null;

  const current = state.snapshot;
  if (current === null) {
    return textResponse(
      503,
      "No preview build has been published yet. Build the project, then open the preview again.",
    );
  }

  if (target.buildId !== current.buildId) {
    return textResponse(
      409,
      `This page belongs to build ${target.buildId}, but the current build is ${current.buildId}. ` +
        "Reload the preview to see the current build.",
    );
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse(405, `The preview is read-only; ${request.method} is not answered.`, {
      allow: "GET, HEAD",
    });
  }

  const wanted = target.path === "/" ? "/index.html" : target.path;
  const direct = current.files.get(wanted) ?? current.files.get(`${wanted}/index.html`);
  if (direct !== undefined) return fileResponse(request, direct, current.buildId);

  if (current.fallbackPath !== null) {
    const fallback = current.files.get(current.fallbackPath);
    // 200, not 404: this is a rewrite, which is what Netlify does with the same rule.
    if (fallback !== undefined) return fileResponse(request, fallback, current.buildId);
  }

  return textResponse(
    404,
    `No file at ${wanted} in build ${current.buildId}, and no single-page fallback is configured.`,
    { "x-larpable-build": current.buildId },
  );
}

function fileResponse(request, file, buildId) {
  const headers = new Headers(file.headers);
  headers.set("x-larpable-build", buildId);
  // `file.headers` already carries the type, the cache policy and — for a document — the
  // COOP/COEP pair that lets this app frame it at all (`PREVIEW_DOCUMENT_HEADERS`). What is
  // added here is the pair that makes the build's *subresources* usable: the frame shares
  // this app's origin (a worker cannot answer an opaque one, which is why the sandbox has
  // `allow-same-origin`), and these bytes are a build's static output the page already
  // holds, so saying "any origin may use these" gives nothing away.
  headers.set("access-control-allow-origin", "*");
  headers.set("cross-origin-resource-policy", "cross-origin");
  // HEAD must not carry a body, and a module worker cannot stream one it never reads.
  const body = request.method === "HEAD" ? null : file.body;
  return new Response(body, { status: 200, headers });
}

function textResponse(status, message, extraHeaders = {}) {
  const headers = new Headers({
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // These bodies are often what an iframe is showing, and this app is cross-origin
    // isolated: without its own COOP the *document* is refused with
    // ERR_BLOCKED_BY_RESPONSE and the user gets Chromium's error page instead of the
    // sentence that explains what went wrong. Same headers as the build's HTML; see
    // PREVIEW_DOCUMENT_HEADERS in `src/preview/routing.ts`.
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cross-origin-resource-policy": "cross-origin",
    ...extraHeaders,
  });
  return new Response(message, { status, headers });
}

/**
 * Take a published snapshot.
 *
 * The page sends the bytes already typed and cache-decided (`routing.ts`), so all this
 * does is rebuild the map. It returns the count so the caller can assert that every file
 * arrived: a silently dropped asset is a preview that renders without its stylesheet.
 */
export function installSnapshot(message) {
  const files = new Map();
  for (const file of message.files ?? []) {
    files.set(file.path, {
      body: file.body,
      headers: file.headers ?? {},
      size: file.body?.byteLength ?? file.body?.size ?? 0,
    });
  }

  snapshot = {
    buildId: message.buildId,
    fallbackPath: message.fallbackPath ?? null,
    files,
    publishedAt: Date.now(),
  };
  return files.size;
}

export function currentBuildId() {
  return snapshot?.buildId ?? null;
}

export function clearSnapshot() {
  snapshot = null;
}

// ---------------------------------------------------------------------------
// Server mode: the preview of a *running* app
// ---------------------------------------------------------------------------

/**
 * A second way to answer a preview request: ask the page, which asks the guest.
 *
 * A static build is bytes, so `installSnapshot` can hold them. A running app (Next.js,
 * Express, a dev server) has no such set: `/_next/image?url=…` does not exist until it is
 * requested, and its HTML is produced per request. A service worker cannot call the
 * kernel — it has no `fetch()` into the guest — so the request has to travel back to a page
 * that does: this worker posts `larpable:preview:forward`, the page answers with the
 * status, headers and body, and the worker hands that to the browser.
 *
 * What stays the same as the static path: the URL shape (`/__preview__/<id>/…`), the
 * document headers a cross-origin-isolated app needs, and the rule that a stale id is
 * refused rather than served. What changes is only where the bytes come from.
 */
const FORWARD_TIMEOUT_MS = 30_000;

/**
 * How long a streamed answer may go without a chunk after the browser asked for one. Long, because
 * Server-Sent Events are legitimately quiet; finite, because a page that died mid-answer must not
 * leave the frame loading forever.
 */
const FORWARD_STREAM_STALL_MS = 5 * 60_000;

/**
 * How long the worker waits for a page to *claim* a forward request before it answers from the
 * snapshot path instead.
 *
 * The claim exists because the worker cannot know on its own whether a session is being
 * forwarded. The page that forwards it holds that fact, and a worker's memory does not survive a
 * restart: Chromium stops an idle worker after about thirty seconds, and a new script version
 * replaces the old instance outright. Storing the session in a variable therefore meant that a
 * preview which had been attached — and which had been working — could revert, silently, to the
 * snapshot path's "No preview build has been published yet" the moment the worker was replaced,
 * with nothing in the pane to explain it. So the worker asks the page for every request it cannot
 * answer from a published build, and the page that owns the session claims it immediately (one
 * message hop). No claim inside this window means no page is forwarding this session, and the
 * snapshot answer is then the honest one — which is also why a stale frame still gets its 409
 * rather than a thirty-second wait.
 */
const FORWARD_OWNERSHIP_MS = 2_000;

/** The session a running app is being served under, or null in static mode. */
let forwarder = null;
/** Requests waiting for a page's answer, keyed by request id. */
const pendingForwards = new Map();

export function installForwarder(message) {
  forwarder = {
    buildId: message.buildId,
    timeoutMs: message.timeoutMs ?? FORWARD_TIMEOUT_MS,
  };
  return forwarder.buildId;
}

export function clearForwarder() {
  forwarder = null;
}

export function forwarderBuildId() {
  return forwarder === null ? null : forwarder.buildId;
}

/** A page's answer, as a `Response` an iframe can render. */
export function forwardResponse(reply) {
  const headers = new Headers(reply.headers ?? {});
  headers.set("x-larpable-served-by", "app");
  return new Response(reply.body ?? null, { status: reply.status ?? 502, headers });
}

// ---------------------------------------------------------------------------
// Port routes: `/__preview__/port-<n>/…` is `http://localhost:<n>/…` in the guest
// ---------------------------------------------------------------------------

const PORT_ROUTE = /^port-([1-9]\d{0,4})$/;

/**
 * `https://app/__preview__/port-3000/a/b?x=1#f` → `{ routeId: "port-3000", port: 3000,
 * target: "/a/b?x=1" }`. Null for any other URL, a port outside 1–65535, or a leading zero.
 * The fragment never leaves the browser.
 */
export function portRouteOf(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!url.pathname.startsWith(SCOPE)) return null;
  const rest = url.pathname.slice(SCOPE.length);
  const slash = rest.indexOf("/");
  const routeId = slash === -1 ? rest : rest.slice(0, slash);
  const match = PORT_ROUTE.exec(routeId);
  if (match === null) return null;
  const port = Number(match[1]);
  if (port < 1 || port > 65535) return null;
  return { routeId, port, target: `${slash === -1 ? "/" : rest.slice(slash)}${url.search}` };
}

/**
 * Route a port frame's root-absolute subresource request to its port, by *who asked*.
 *
 * A dev server's page asks for `/src/main.ts` and `/api/todos`. Those URLs are outside this
 * worker's scope, but a controlled client's subresource requests still come here, and the client
 * that asked is a `/__preview__/port-3000/` document — so the request means `localhost:3000`'s
 * `/src/main.ts`. This is routing, not rewriting: no body is touched (PRD 07 §5.6). Only
 * same-origin requests are routed; cross-origin ones (a CDN) go to the network untouched.
 *
 * Returns the preview URL to forward, or null.
 */
export function clientRouteFor(requestUrl, clientUrl) {
  let request;
  let client;
  try {
    request = new URL(requestUrl);
    client = new URL(clientUrl);
  } catch {
    return null;
  }
  if (request.origin !== client.origin) return null;
  if (request.pathname.startsWith(SCOPE)) return null;
  const route = portRouteOf(clientUrl);
  if (route === null) return null;
  return `${request.origin}${SCOPE}${route.routeId}${request.pathname}${request.search}`;
}

/** Headers every port-route answer needs to load inside this cross-origin-isolated app. */
export function decoratePortResponseHeaders(headers, request) {
  headers.set("cross-origin-resource-policy", "cross-origin");
  const isDocument =
    request.mode === "navigate" || request.destination === "iframe" || request.destination === "document";
  if (isDocument) {
    // The frame lives inside a `require-corp` app: without its own COEP it is refused outright.
    // The guest's own values win when it sent them.
    if (!headers.has("cross-origin-embedder-policy")) headers.set("cross-origin-embedder-policy", "require-corp");
    if (!headers.has("cross-origin-opener-policy")) headers.set("cross-origin-opener-policy", "same-origin");
  }
}

/**
 * The preview WebSocket shim (`public/preview-ws-shim.js`), at the URL the gateway's injected
 * `<script>` names. It lives under this worker's scope so a port frame's request for it is never
 * mistaken for one of the guest's own root-absolute files; the worker fetches the static file.
 */
export const WS_SHIM_PATH = `${PREVIEW_PREFIX}/ws-shim.js`;
export const WS_SHIM_FILE = "/preview-ws-shim.js";

/**
 * Console and network capture (PRD 07 §18.5), served the same way for the same reason: it lives
 * under this worker's scope so a port frame's request is never mistaken for one of the guest's own
 * root-absolute files.
 */
export const CAPTURE_SHIM_PATH = `${PREVIEW_PREFIX}/capture-shim.js`;
export const CAPTURE_SHIM_FILE = "/preview-capture-shim.js";

/** Every shim the worker serves, so adding one means adding a row rather than another branch. */
const SHIMS = [
  { path: WS_SHIM_PATH, file: WS_SHIM_FILE, what: "WebSocket" },
  { path: CAPTURE_SHIM_PATH, file: CAPTURE_SHIM_FILE, what: "console and network capture" },
];

/** The shim this URL names, or null. */
export function shimForRequest(rawUrl, origin) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  return SHIMS.find((shim) => shim.path === url.pathname) ?? null;
}

/** True for any shim's URL on this origin. Kept for callers that only need the yes/no. */
export function isWsShimRequest(rawUrl, origin) {
  return shimForRequest(rawUrl, origin) !== null;
}

async function wsShimResponse(origin, shim = SHIMS[0]) {
  try {
    const upstream = await fetch(new URL(shim.file, origin).href, { credentials: "same-origin" });
    const headers = new Headers(upstream.headers);
    headers.set("content-type", "text/javascript; charset=utf-8");
    headers.set("cross-origin-resource-policy", "same-origin");
    headers.set("x-content-type-options", "nosniff");
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    // A script that says what went wrong beats a silent 404: the page still loads, without WebSockets.
    return new Response(
      `console.warn(${JSON.stringify(`Larpable: the preview ${shim.what} shim could not be loaded (${String(error)}).`)});`,
      { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } },
    );
  }
}

/** The answer when no page claims a port-route request. */
export function noGatewayResponse(port) {
  return textResponse(
    502,
    `No Larpable tab is serving the workspace's ports, so localhost:${String(port)} cannot be reached. ` +
      "Open Larpable (with the machine running) and reload this preview.",
  );
}

/** A request's headers as ordered pairs (the shape the page's gateway takes). */
export function requestHeaderPairs(request) {
  const pairs = [];
  request.headers?.forEach?.((value, name) => {
    pairs.push([name.toLowerCase(), value]);
  });
  return pairs;
}

function hasRequestBody(request) {
  const method = (request.method ?? "GET").toUpperCase();
  return method !== "GET" && method !== "HEAD";
}

/**
 * The largest request body the worker forwards: the same number as the gateway's
 * `DEFAULT_GUEST_HTTP_LIMITS.maxRequestBodyBytes` (`src/gateway/http.ts`), which
 * `tests/gateway/port-route.test.ts` asserts. The worker enforces it *before* it holds the bytes,
 * so an oversized upload never fills the worker's memory: a `Content-Length` over the cap is
 * refused without reading anything, and a body without one is read chunk by chunk and abandoned
 * (its reader cancelled) the moment it passes the cap.
 */
export const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024;

/** The declared `Content-Length` as a number, or null when absent or not a plain integer. */
export function declaredContentLength(request) {
  const raw = request.headers?.get?.("content-length") ?? null;
  if (raw === null) return null;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/** The 413 the frame sees for an upload over the cap. */
export function requestTooLargeResponse(maxBytes = MAX_REQUEST_BODY_BYTES, size = null) {
  const limit = `${String(Math.round(maxBytes / (1024 * 1024)))} MiB (${String(maxBytes)} bytes)`;
  return textResponse(
    413,
    size === null
      ? `The request body is larger than the preview's ${limit} upload limit, so it was not sent to the app.`
      : `The request body (${String(size)} bytes) is larger than the preview's ${limit} upload limit, ` +
          "so it was not sent to the app.",
  );
}

/**
 * Read a request's body, never holding more than `maxBytes` of it.
 *
 * Resolves `{ body }` (an `ArrayBuffer`, or null for none) or `{ tooLarge: true, size }` — `size`
 * is the declared length when that is what gave it away, null when the stream overran.
 */
export async function readRequestBody(request, maxBytes = MAX_REQUEST_BODY_BYTES) {
  if (!hasRequestBody(request)) return { body: null };
  const declared = declaredContentLength(request);
  if (declared !== null && declared > maxBytes) return { tooLarge: true, size: declared };

  const stream = request.body ?? null;
  if (stream !== null && typeof stream.getReader === "function") {
    let reader;
    try {
      reader = stream.getReader();
    } catch {
      return { body: null };
    }
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        const chunk = next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel("the request body is over the preview's upload limit").catch(() => undefined);
          return { tooLarge: true, size: null };
        }
        chunks.push(chunk);
      }
    } catch {
      return { body: null };
    }
    if (total === 0) return { body: null };
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { body: out.buffer };
  }

  // No readable stream (an engine that does not expose one, a test double): buffer, then check.
  // The declared length above has already refused an announced oversized upload.
  if (typeof request.arrayBuffer !== "function") return { body: null };
  try {
    const body = await request.arrayBuffer();
    if (body.byteLength > maxBytes) return { tooLarge: true, size: body.byteLength };
    return { body: body.byteLength === 0 ? null : body };
  } catch {
    return { body: null };
  }
}

/** The request's `AbortSignal` (Chromium sets one on a FetchEvent's request), when it has one. */
function abortSignalOf(request) {
  const signal = request.signal ?? null;
  if (signal === null || typeof signal !== "object" || typeof signal.addEventListener !== "function") return null;
  return signal;
}

/** Tell the page a request is over and close the channel; safe on a closed port. */
function cancelPort(port, reason) {
  try {
    port.postMessage({ t: "cancel", reason });
  } catch {
    // gone
  }
  try {
    port.close();
  } catch {
    // already closed
  }
}

/** What a request the frame abandoned resolves with. Nobody reads it: the browser has moved on. */
function abortedResponse() {
  return textResponse(499, "The preview cancelled this request.");
}

/** Build a `Response` from a page's head message, falling back for a status `Response` refuses. */
function responseFrom(head, body, decorate) {
  const headers = new Headers();
  for (const pair of head.headers ?? []) {
    try {
      headers.append(pair[0], pair[1]);
    } catch {
      // A forbidden or invalid header (Set-Cookie): the browser would drop it anyway.
    }
  }
  decorate(headers);
  const status = head.status ?? 502;
  try {
    return new Response(body, { status, statusText: head.statusText ?? "", headers });
  } catch {
    try {
      return new Response(body, { status, headers });
    } catch {
      return textResponse(502, `The app answered with a status the browser cannot represent (${String(status)}).`);
    }
  }
}

/**
 * The worker's end of a streamed forward (`src/preview/forward-channel.ts` is the page's end).
 *
 * Sends the request body, then resolves with a `Response` as soon as the page sends the head. The
 * body is a pull stream: each `pull` asks the page for one chunk, so the browser's reading pace
 * is the guest's sending pace. Cancelling it (navigation, abort) tells the page, which closes the
 * guest socket. A page that stops answering mid-body errors the stream after `stallMs`, rather
 * than leaving the frame loading forever.
 *
 * `options.signal` is the frame's own abort (the FetchEvent request's `signal`): at any stage —
 * before the head as much as mid-body — it posts `{t:"cancel"}` so the page aborts the guest
 * exchange and closes the socket.
 */
export function streamForwardReply(port, options) {
  const decorate = options.decorate ?? (() => undefined);
  const stallMs = options.stallMs ?? FORWARD_STREAM_STALL_MS;
  const signal = options.signal ?? null;

  return new Promise((resolve) => {
    let controller = null;
    let pendingPull = null;
    let stallTimer = null;
    let done = false;

    const clearStall = () => {
      if (stallTimer !== null) clearTimeout(stallTimer);
      stallTimer = null;
    };
    const onAbort = () => {
      if (done) return;
      try {
        port.postMessage({ t: "cancel", reason: "aborted" });
      } catch {
        // gone
      }
      if (controller === null) {
        resolve(abortedResponse());
      } else {
        try {
          controller.error(new Error("The preview cancelled this request."));
        } catch {
          // already closed
        }
      }
      finish();
    };
    const finish = () => {
      done = true;
      clearStall();
      signal?.removeEventListener?.("abort", onAbort);
      const resume = pendingPull;
      pendingPull = null;
      resume?.();
      try {
        port.close();
      } catch {
        // already closed
      }
    };

    port.onmessage = (event) => {
      const message = event.data ?? {};
      if (done) return;
      if (message.t === "head") {
        if (!message.hasBody) {
          resolve(responseFrom(message, null, decorate));
          finish();
          return;
        }
        const body = new ReadableStream({
          start(c) {
            controller = c;
          },
          pull() {
            if (done) return undefined;
            return new Promise((resume) => {
              pendingPull = resume;
              port.postMessage({ t: "pull" });
              clearStall();
              stallTimer = setTimeout(() => {
                if (done) return;
                controller?.error(new Error("The app stopped sending data."));
                try {
                  port.postMessage({ t: "cancel", reason: "stalled" });
                } catch {
                  // gone
                }
                finish();
              }, stallMs);
            });
          },
          cancel(reason) {
            if (done) return;
            try {
              port.postMessage({ t: "cancel", reason: String(reason ?? "cancelled") });
            } catch {
              // gone
            }
            finish();
          },
        });
        resolve(responseFrom(message, body, decorate));
      } else if (message.t === "chunk") {
        clearStall();
        if (message.bytes) controller?.enqueue(new Uint8Array(message.bytes));
        const resume = pendingPull;
        pendingPull = null;
        resume?.();
      } else if (message.t === "end") {
        controller?.close();
        finish();
      } else if (message.t === "error") {
        if (controller === null) {
          resolve(textResponse(502, `The app's answer failed: ${String(message.message ?? "unknown error")}`));
        } else {
          controller.error(new Error(String(message.message ?? "The app's answer failed.")));
        }
        finish();
      }
    };
    port.start?.();
    if (signal !== null) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const transfer = options.body ? [options.body] : [];
    port.postMessage({ t: "body", body: options.body ?? null }, transfer);
  });
}

/**
 * Ask the page for one request's bytes, with a budget and an ownership window.
 *
 * Two timers, because there are two different questions. The first is "is any page forwarding
 * this session at all", and it is answered by the page's claim in milliseconds or not at all —
 * `options.fallback()` is the snapshot path's own answer, which is what this worker would have
 * replied before forwarding existed. The second is "the page owns it, so how long may the guest
 * take", and only starts once a claim arrives: an iframe waiting on a page that is itself waiting
 * on a guest app that never answers would hang forever, and a hanging preview looks like a frozen
 * tab. 504 says "the app did not answer", which is the truth.
 *
 * The message carries the request's headers and says whether it has a body (`hasBody`); a page
 * that claims with a `MessagePort` (`stream: true`) gets the body over the port and streams the
 * answer back (`streamForwardReply`). A page that claims without one answers with a single
 * `larpable:preview:forward:reply`, as before.
 */
export function forwardRequest(request, options) {
  const requestId =
    options.requestId ?? `f-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = options.timeoutMs ?? FORWARD_TIMEOUT_MS;
  const ownershipMs = options.ownershipMs ?? FORWARD_OWNERSHIP_MS;
  const url = options.url ?? request.url;

  const tooSlow = () =>
    textResponse(
      504,
      `The app did not answer for ${url} within ${String(Math.round(timeoutMs / 1000))} s. ` +
        "It may still be compiling; reload the preview.",
    );

  const maxBodyBytes = options.maxBodyBytes ?? MAX_REQUEST_BODY_BYTES;
  const signal = abortSignalOf(request);

  // An announced oversized upload is refused before any page is asked or any byte is read.
  if (hasRequestBody(request)) {
    const declared = declaredContentLength(request);
    if (declared !== null && declared > maxBodyBytes) {
      return Promise.resolve(requestTooLargeResponse(maxBodyBytes, declared));
    }
  }
  if (signal?.aborted === true) return Promise.resolve(abortedResponse());

  return new Promise((resolve) => {
    let timer = null;
    let settled = false;
    let streamPort = null;
    /** True once `streamForwardReply` owns the port (and with it, the abort). */
    let streaming = false;

    const onAbort = () => {
      // Before the stream took over: tell a claiming page now, so it never dials the guest (or
      // closes the socket it opened), and stop waiting. After, `streamForwardReply` handles it.
      if (settled || streaming) return;
      if (streamPort !== null) cancelPort(streamPort, "aborted");
      settle(abortedResponse());
    };

    const settle = (response) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener?.("abort", onAbort);
      pendingForwards.delete(requestId);
      resolve(response);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(
      () => settle(options.fallback === undefined ? tooSlow() : options.fallback()),
      ownershipMs,
    );

    pendingForwards.set(requestId, {
      /** A page said "this session is mine": the guest now has a real budget. */
      claim(port) {
        if (settled) {
          // Too late (the ownership window closed, or the frame gave up): release the page.
          if (port !== undefined && port !== null) cancelPort(port, "expired");
          return;
        }
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          if (streamPort !== null) cancelPort(streamPort, "timeout");
          settle(tooSlow());
        }, timeoutMs);
        if (port === undefined || port === null || streamPort !== null) return;
        streamPort = port;
        void readRequestBody(request, maxBodyBytes).then((read) => {
          if (settled) return;
          if (read.tooLarge === true) {
            // The page is waiting for the body: tell it there is none, so it never dials the guest.
            cancelPort(port, "request body too large");
            settle(requestTooLargeResponse(maxBodyBytes, read.size ?? null));
            return;
          }
          streaming = true;
          return streamForwardReply(port, {
            body: read.body,
            decorate: options.decorate ?? ((headers) => headers.set("x-larpable-served-by", "app")),
            ...(options.stallMs === undefined ? {} : { stallMs: options.stallMs }),
            ...(signal === null ? {} : { signal }),
          }).then(settle);
        });
      },
      /** The page's bytes. */
      reply(reply) {
        settle(forwardResponse(reply));
      },
    });

    options.post({
      type: "larpable:preview:forward",
      requestId,
      url,
      method: request.method ?? "GET",
      buildId: options.buildId !== undefined ? options.buildId : (forwarder?.buildId ?? null),
      headers: requestHeaderPairs(request),
      hasBody: hasRequestBody(request),
      stream: true,
      // A document gets the WebSocket shim injected (`src/gateway/html-inject.ts`); a fetch() does not.
      mode: request.mode ?? null,
      destination: request.destination ?? null,
    });
  });
}

/** Resolve a pending forward with the page's answer. Returns false for an unknown id. */
export function settleForward(message) {
  const pending = pendingForwards.get(message.requestId);
  if (pending === undefined) return false;
  pending.reply(message);
  return true;
}

/**
 * Record that a page owns this request's session, so the long budget applies. A claim that
 * carries a `MessagePort` (the message event's `ports[0]`, or `message.port` in tests) switches
 * the request to the streamed answer.
 */
export function claimForward(message, port) {
  const channel = port ?? message.port ?? null;
  const pending = pendingForwards.get(message.requestId);
  if (pending === undefined) {
    // A claim for a request that is already over (answered by the fallback, timed out, aborted):
    // the page is waiting on this port for a body, so release it rather than leave it waiting.
    if (channel !== null) cancelPort(channel, "expired");
    return false;
  }
  pending.claim(channel);
  return true;
}

// ---------------------------------------------------------------------------
// Service-worker wiring
// ---------------------------------------------------------------------------

const inServiceWorker =
  typeof self !== "undefined" &&
  typeof globalThis.ServiceWorkerGlobalScope !== "undefined" &&
  self instanceof globalThis.ServiceWorkerGlobalScope;

/**
 * Which controlled clients are port frames: `clientId` → preview URL of the client (or null for a
 * client known *not* to be one). Filled from navigations (`resultingClientId`) and, after a worker
 * restart, from `clients.get()`. A cache, never the authority.
 */
const clientRoutes = new Map();
const MAX_CLIENT_ROUTES = 500;

function rememberClientRoute(clientId, url) {
  if (clientRoutes.size >= MAX_CLIENT_ROUTES) {
    const oldest = clientRoutes.keys().next().value;
    if (oldest !== undefined) clientRoutes.delete(oldest);
  }
  clientRoutes.set(clientId, url);
}

function forwardPortRequest(request, url, route) {
  return forwardRequest(request, {
    url,
    buildId: route.routeId,
    ...(forwarder === null ? {} : { timeoutMs: forwarder.timeoutMs }),
    fallback: () => noGatewayResponse(route.port),
    decorate: (headers) => decoratePortResponseHeaders(headers, request),
    post: (message) => {
      void self.clients.matchAll({ includeUncontrolled: true, type: "window" }).then((clients) => {
        for (const client of clients) client.postMessage(message);
      });
    },
  });
}

if (inServiceWorker) {
  self.addEventListener("install", (event) => {
    // The worker is only useful once it controls a page, so it takes over at once.
    event.waitUntil(self.skipWaiting());
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
  });

  self.addEventListener("message", (event) => {
    const message = event.data ?? {};
    if (message.type === "larpable:preview:publish") {
      const count = installSnapshot(message);
      event.source?.postMessage?.({
        type: "larpable:preview:published",
        buildId: message.buildId,
        files: count,
      });
    } else if (message.type === "larpable:preview:clear") {
      clearSnapshot();
      clearForwarder();
    } else if (message.type === "larpable:preview:forward:install") {
      const buildId = installForwarder(message);
      event.source?.postMessage?.({ type: "larpable:preview:forward:installed", buildId });
    } else if (message.type === "larpable:preview:forward:claim") {
      claimForward(message, event.ports?.[0]);
    } else if (message.type === "larpable:preview:forward:reply") {
      settleForward(message);
    }
  });

  self.addEventListener("fetch", (event) => {
    const request = event.request;

    const shim = shimForRequest(request.url, self.location.origin);
    if (shim !== null) {
      event.respondWith(wsShimResponse(self.location.origin, shim));
      return;
    }

    // A port route: always the guest, never a snapshot.
    const direct = portRouteOf(request.url);
    if (direct !== null) {
      if (event.resultingClientId) rememberClientRoute(event.resultingClientId, request.url);
      event.respondWith(forwardPortRequest(request, request.url, direct));
      return;
    }

    const snapshotAnswer = handlePreviewRequest(request, {
      get snapshot() {
        return snapshot;
      },
    });
    // `null` means "not a preview URL". It may still be a port frame's root-absolute request.
    if (snapshotAnswer === null) {
      if (!event.clientId) return;
      const known = clientRoutes.get(event.clientId);
      if (known === null) return;
      if (known !== undefined) {
        const routed = clientRouteFor(request.url, known);
        const route = routed === null ? null : portRouteOf(routed);
        if (route !== null) event.respondWith(forwardPortRequest(request, routed, route));
        return;
      }
      // Unknown client (the worker restarted): ask once, then remember.
      if (new URL(request.url).origin !== self.location.origin) return;
      event.respondWith(
        self.clients.get(event.clientId).then((client) => {
          const clientUrl = client?.url ?? null;
          const routed = clientUrl === null ? null : clientRouteFor(request.url, clientUrl);
          const route = routed === null ? null : portRouteOf(routed);
          rememberClientRoute(event.clientId, route === null ? null : clientUrl);
          if (route === null) return fetch(request);
          return forwardPortRequest(request, routed, route);
        }),
      );
      return;
    }

    const target = parsePath(request.url);
    if (target === null) {
      event.respondWith(snapshotAnswer);
      return;
    }

    // A published build that answers *this* session needs no round trip.
    const published = snapshot !== null && snapshot.buildId === target.buildId;
    // The session this worker was told about, when it still remembers. It is a fast path, not the
    // mechanism: a worker instance that started after the page attached has no memory of the
    // session at all, and the page is the only thing that can say whether one is being forwarded.
    const installed = forwarder !== null && forwarder.buildId === target.buildId;

    if (published && !installed) {
      event.respondWith(snapshotAnswer);
      return;
    }

    // Everything else is asked of the pages. The page that owns the session claims it in one
    // message hop; a page that does not own it stays silent, and `FORWARD_OWNERSHIP_MS` later the
    // snapshot answer goes out — which is what a stale frame has always got.
    event.respondWith(
      forwardRequest(request, {
        ...(forwarder === null ? {} : { timeoutMs: forwarder.timeoutMs }),
        fallback: () => snapshotAnswer,
        post: (message) => {
          // Every client is asked: the frame's requests may be attributed to a page the
          // worker cannot single out, and a page that is not the app ignores the message.
          void self.clients.matchAll({ includeUncontrolled: true, type: "window" }).then((clients) => {
            for (const client of clients) client.postMessage(message);
          });
        },
      }),
    );
  });
}
