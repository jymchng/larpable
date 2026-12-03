/**
 * The port route end to end, minus the browser: the service worker's functions
 * (`public/preview-sw.js`), a real `MessageChannel`, the page's gateway (`port-route.ts` +
 * `forward-channel.ts`), `guestHttpRequest`, and a fake guest socket.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MAX_REQUEST_BODY_BYTES,
  claimForward,
  clientRouteFor,
  declaredContentLength,
  decoratePortResponseHeaders,
  forwardRequest,
  isWsShimRequest,
  shimForRequest,
  noGatewayResponse,
  portRouteOf,
  readRequestBody,
  requestHeaderPairs,
  streamForwardReply,
  type ForwardableRequest,
} from "../../public/preview-sw.js";
import { CookieJar } from "../../src/gateway/cookies";
import {
  attachPortGateway,
  gatewayErrorAnswer,
  parsePortRouteId,
  parsePortRouteUrl,
  portRouteBase,
  portRouteId,
  portRouteUrl,
  servePortRequest,
  type GatewayMessageEvent,
} from "../../src/gateway/port-route";
import { DEFAULT_GUEST_HTTP_LIMITS, readAllBytes } from "../../src/gateway/http";
import { FORWARD_CLAIM_MESSAGE, attachPreviewForwarder } from "../../src/preview/forwarder";
import { exactBuffer, openForwardStream, type PortLike } from "../../src/preview/forward-channel";
import { bytesOf, fakeConnect, textOf, type FakeServer } from "./fake-socket";

const ORIGIN = "https://larpable.test";

/** A `navigator.serviceWorker` stand-in: listeners, and a way to deliver the worker's broadcast. */
function container() {
  const listeners = new Set<(event: GatewayMessageEvent) => void>();
  return {
    addEventListener(_type: "message", listener: (event: GatewayMessageEvent) => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: "message", listener: (event: GatewayMessageEvent) => void) {
      listeners.delete(listener);
    },
    get size() {
      return listeners.size;
    },
    /** What the worker's `client.postMessage` does; the source is the worker's message handler. */
    deliver(message: unknown) {
      const source = {
        postMessage(reply: unknown, transfer?: Transferable[]) {
          const data = reply as { type?: string; requestId: string };
          if (data.type === FORWARD_CLAIM_MESSAGE) claimForward(data, (transfer?.[0] as MessagePort | undefined) ?? null);
        },
      };
      for (const listener of listeners) listener({ data: message, source });
    },
  };
}

/** Run one browser request through worker → page → guest, like the fetch handler does. */
function viaWorker(
  page: ReturnType<typeof container>,
  request: ForwardableRequest,
  options: { url?: string; ownershipMs?: number; timeoutMs?: number; post?: (message: unknown) => void } = {},
) {
  const url = options.url ?? request.url;
  const route = portRouteOf(url);
  if (route === null) throw new Error(`not a port route: ${url}`);
  return forwardRequest(request, {
    url,
    buildId: route.routeId,
    ownershipMs: options.ownershipMs ?? 1_000,
    timeoutMs: options.timeoutMs ?? 5_000,
    fallback: () => noGatewayResponse(route.port),
    decorate: (headers) => decoratePortResponseHeaders(headers, request),
    post: options.post ?? ((message) => queueMicrotask(() => page.deliver(message))),
  });
}

function guestAnswers(text: string) {
  return async (server: FakeServer) => {
    await server.request();
    server.send(text);
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("route ids and URLs", () => {
  it("names and parses port routes strictly", () => {
    expect(portRouteId(3000)).toBe("port-3000");
    expect(portRouteBase(5173)).toBe("/__preview__/port-5173/");
    expect(portRouteUrl(3000, "/a?b=1")).toBe("/__preview__/port-3000/a?b=1");
    expect(portRouteUrl(3000, "x")).toBe("/__preview__/port-3000/x");
    expect(parsePortRouteId("port-3000")).toBe(3000);
    for (const bad of ["port-0", "port-03000", "port-65536", "port-", "port-3000x", "app-3000", "port-999999"]) {
      expect(parsePortRouteId(bad)).toBeNull();
    }
  });

  it("parses preview URLs into port and origin-form target, dropping the fragment", () => {
    expect(parsePortRouteUrl(`${ORIGIN}/__preview__/port-3000/a/b?x=1#frag`)).toEqual({
      port: 3000,
      target: "/a/b?x=1",
      origin: ORIGIN,
    });
    expect(parsePortRouteUrl(`${ORIGIN}/__preview__/port-3000`)).toMatchObject({ target: "/" });
    expect(parsePortRouteUrl(`${ORIGIN}/__preview__/b-123/index.html`)).toBeNull();
    expect(parsePortRouteUrl(`${ORIGIN}/elsewhere`)).toBeNull();
    expect(parsePortRouteUrl("not a url")).toBeNull();
  });

  it("agrees with the worker's parser", () => {
    for (const url of [
      `${ORIGIN}/__preview__/port-3000/a?x=1#f`,
      `${ORIGIN}/__preview__/port-1/`,
      `${ORIGIN}/__preview__/port-65535`,
    ]) {
      const page = parsePortRouteUrl(url);
      const worker = portRouteOf(url);
      expect(worker?.port).toBe(page?.port);
      expect(worker?.target).toBe(page?.target);
    }
    expect(portRouteOf(`${ORIGIN}/__preview__/port-70000/`)).toBeNull();
    expect(portRouteOf(`${ORIGIN}/__preview__/port-007/`)).toBeNull();
    expect(portRouteOf(`${ORIGIN}/__preview__/b-1/`)).toBeNull();
    expect(portRouteOf("::")).toBeNull();
  });
});

describe("clientRouteFor (worker)", () => {
  const client = `${ORIGIN}/__preview__/port-5173/index.html`;

  it("routes a port frame's root-absolute same-origin requests to its port", () => {
    expect(clientRouteFor(`${ORIGIN}/src/main.ts?t=1`, client)).toBe(`${ORIGIN}/__preview__/port-5173/src/main.ts?t=1`);
    expect(clientRouteFor(`${ORIGIN}/@vite/client`, client)).toBe(`${ORIGIN}/__preview__/port-5173/@vite/client`);
  });

  it("leaves cross-origin requests, preview URLs and non-port clients alone", () => {
    expect(clientRouteFor("https://cdn.example/x.js", client)).toBeNull();
    expect(clientRouteFor(`${ORIGIN}/__preview__/port-5173/x`, client)).toBeNull();
    expect(clientRouteFor(`${ORIGIN}/x`, `${ORIGIN}/__preview__/b-1/`)).toBeNull();
    expect(clientRouteFor("bad", client)).toBeNull();
  });
});

describe("decoratePortResponseHeaders (worker)", () => {
  it("adds CORP always, and COEP/COOP to documents unless the guest set them", () => {
    const doc = new Headers({ "cross-origin-embedder-policy": "credentialless" });
    decoratePortResponseHeaders(doc, { mode: "navigate" });
    expect(doc.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(doc.get("cross-origin-embedder-policy")).toBe("credentialless");
    expect(doc.get("cross-origin-opener-policy")).toBe("same-origin");

    const script = new Headers();
    decoratePortResponseHeaders(script, { mode: "cors", destination: "script" });
    expect(script.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(script.has("cross-origin-embedder-policy")).toBe(false);

    const frame = new Headers();
    decoratePortResponseHeaders(frame, { destination: "iframe" });
    expect(frame.get("cross-origin-embedder-policy")).toBe("require-corp");
  });

  it("collects request headers as pairs", () => {
    expect(requestHeaderPairs(new Request(`${ORIGIN}/`, { headers: { Accept: "text/html", "X-A": "1" } }))).toEqual([
      ["accept", "text/html"],
      ["x-a", "1"],
    ]);
    expect(requestHeaderPairs({})).toEqual([]);
  });
});

describe("port route, worker to guest and back", () => {
  it("serves a GET from the guest port with its status, headers and body", async () => {
    const page = container();
    const guest = fakeConnect(
      guestAnswers("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 20\r\nX-Powered-By: bun\r\n\r\n<h1>Hello guest</h1>"),
    );
    const gateway = attachPortGateway({ container: page, connect: guest.connect });

    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/hello?x=1#ignored`));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(response.headers.get("x-powered-by")).toBe("bun");
    expect(response.headers.get("x-larpable-served-by")).toBe("port-3000");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(response.headers.has("content-length")).toBe(false);
    expect(await response.text()).toBe("<h1>Hello guest</h1>");

    const written = guest.servers[0]?.written() ?? "";
    expect(written.startsWith("GET /hello?x=1 HTTP/1.1\r\nHost: localhost:3000\r\n")).toBe(true);
    expect(guest.calls[0]?.port).toBe(3000);
    expect(gateway.answered()).toBe(1);
    gateway.dispose();
    expect(page.size).toBe(0);
  });

  it("carries a POST body and the request headers, and maps Origin to the guest", async () => {
    const page = container();
    const guest = fakeConnect(async (server) => {
      await server.request(9);
      server.send("HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\nok");
    });
    attachPortGateway({ container: page, connect: guest.connect });

    const response = await viaWorker(
      page,
      new Request(`${ORIGIN}/__preview__/port-8080/api/todos`, {
        method: "POST",
        body: '{"a":"b"}',
        headers: { "content-type": "application/json", origin: ORIGIN, "x-larpable-secret": "never" },
      }),
    );
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(await response.text()).toBe("ok");
    const written = guest.servers[0]?.written() ?? "";
    expect(written).toContain("POST /api/todos HTTP/1.1\r\n");
    expect(written).toContain("content-type: application/json\r\n");
    expect(written).toContain("Content-Length: 9\r\n");
    expect(written.endsWith('\r\n\r\n{"a":"b"}')).toBe(true);
    expect(written).not.toContain("x-larpable");
  });

  it("streams a chunked body incrementally (SSE) and cancels the guest socket when the frame stops reading", async () => {
    const page = container();
    let server!: FakeServer;
    const guest = fakeConnect(async (s) => {
      server = s;
      await s.request();
      s.send("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n");
      s.send("d\r\ndata: first\n\n\r\n");
    });
    attachPortGateway({ container: page, connect: guest.connect });

    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/events`));
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = response.body!.getReader();
    expect(textOf((await reader.read()).value!)).toBe("data: first\n\n");
    server.send("e\r\ndata: second\n\n\r\n");
    expect(textOf((await reader.read()).value!)).toBe("data: second\n\n");
    await reader.cancel("navigated away");
    await vi.waitFor(() => expect(server.closed).toBe(true));
  });

  it("answers a HEAD and a 304 without a body", async () => {
    const page = container();
    const guest = fakeConnect(async (server) => {
      const request = await server.request();
      server.send(
        request.startsWith("HEAD")
          ? "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n"
          : "HTTP/1.1 304 Not Modified\r\nETag: \"x\"\r\n\r\n",
      );
    });
    attachPortGateway({ container: page, connect: guest.connect });
    const head = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/`, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    const notModified = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/`, { headers: { "if-none-match": '"x"' } }));
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe('"x"');
  });

  it("maps a localhost redirect to the same route and keeps others", async () => {
    const page = container();
    const guest = fakeConnect(async (server) => {
      const request = await server.request();
      server.send(
        request.startsWith("GET /out")
          ? "HTTP/1.1 302 Found\r\nLocation: https://accounts.example.com/o\r\nContent-Length: 0\r\n\r\n"
          : "HTTP/1.1 302 Found\r\nLocation: http://localhost:3000/login?next=%2F\r\nContent-Length: 0\r\n\r\n",
      );
    });
    attachPortGateway({ container: page, connect: guest.connect });
    const local = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/`, { redirect: "manual" }));
    expect(local.status).toBe(302);
    expect(local.headers.get("location")).toBe("/__preview__/port-3000/login?next=%2F");
    const away = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/out`, { redirect: "manual" }));
    expect(away.headers.get("location")).toBe("https://accounts.example.com/o");
  });

  it("keeps the guest's cookies in a per-port jar and never sends the Larpable origin's", async () => {
    const page = container();
    const jars = new Map<number, CookieJar>();
    const guest = fakeConnect(async (server) => {
      const request = await server.request();
      server.send(
        request.startsWith("POST /login")
          ? "HTTP/1.1 204 No Content\r\nSet-Cookie: sid=abc; Path=/; HttpOnly\r\nSet-Cookie: theme=dark\r\n\r\n"
          : "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi",
      );
    });
    attachPortGateway({ container: page, connect: guest.connect, jars });
    const login = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/login`, { method: "POST" }));
    expect(login.headers.has("set-cookie")).toBe(false);
    await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/me`));
    expect(guest.servers[1]?.written()).toContain("cookie: sid=abc; theme=dark\r\n");
    // Another port has its own jar.
    await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-4000/me`));
    expect(guest.servers[2]?.written()).not.toContain("cookie:");
    expect(jars.get(3000)?.list()).toHaveLength(2);
  });

  it("explains a refused connection instead of hanging", async () => {
    const page = container();
    const guest = fakeConnect(undefined, { refuse: [3999] });
    const errors: string[] = [];
    const gateway = attachPortGateway({ container: page, connect: guest.connect, onError: (message) => errors.push(message) });
    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3999/`, { headers: { accept: "text/html" } }));
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("Nothing is listening on port 3999");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(errors).toHaveLength(1);
    expect(gateway.failures()).toHaveLength(1);
  });

  it("refuses a port the workspace has not approved", async () => {
    const page = container();
    const guest = fakeConnect();
    attachPortGateway({ container: page, connect: guest.connect, isPortAllowed: (port) => port === 3000 });
    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-22/`));
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("not a forwarded port");
    expect(guest.calls).toHaveLength(0);
  });

  it("awaits an async port policy (a re-poll on a miss) before dialling or refusing", async () => {
    const page = container();
    const guest = fakeConnect(guestAnswers("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"));
    const asked: number[] = [];
    attachPortGateway({
      container: page,
      connect: guest.connect,
      isPortAllowed: async (port) => {
        asked.push(port);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return port === 3000;
      },
    });
    const allowed = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/`));
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe("ok");
    const refused = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-4000/`));
    expect(refused.status).toBe(403);
    expect(asked).toEqual([3000, 4000]);
    expect(guest.calls.map((call) => call.port)).toEqual([3000]);
  });

  it("refuses when the port policy throws", async () => {
    const page = container();
    const guest = fakeConnect();
    attachPortGateway({
      container: page,
      connect: guest.connect,
      isPortAllowed: () => Promise.reject(new Error("discovery gone")),
    });
    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/`));
    expect(response.status).toBe(403);
    expect(guest.calls).toHaveLength(0);
  });

  it("says no tab serves the port when no page claims the request", async () => {
    const page = container();
    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/`), { ownershipMs: 5 });
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("No Larpable tab is serving");
  });

  it("routes a client-routed subresource with the original method and headers", async () => {
    const page = container();
    const guest = fakeConnect(guestAnswers("HTTP/1.1 200 OK\r\nContent-Type: text/javascript\r\nContent-Length: 1\r\n\r\n;"));
    attachPortGateway({ container: page, connect: guest.connect });
    const request = new Request(`${ORIGIN}/src/main.ts?v=1`);
    const routed = clientRouteFor(request.url, `${ORIGIN}/__preview__/port-5173/`);
    const response = await viaWorker(page, request, { url: routed! });
    expect(await response.text()).toBe(";");
    expect(guest.servers[0]?.written()).toContain("GET /src/main.ts?v=1 HTTP/1.1\r\n");
  });

  it("ignores messages that are not port routes or not streamable", () => {
    const page = container();
    const guest = fakeConnect();
    attachPortGateway({ container: page, connect: guest.connect });
    page.deliver(null);
    page.deliver({ type: "other" });
    page.deliver({ type: "larpable:preview:forward", requestId: 1, url: "x" });
    page.deliver({ type: "larpable:preview:forward", requestId: "r", url: `${ORIGIN}/__preview__/b-1/`, stream: true });
    page.deliver({ type: "larpable:preview:forward", requestId: "r", url: `${ORIGIN}/__preview__/port-3000/` });
    expect(guest.calls).toHaveLength(0);
  });
});

/** A body stream that hands out the same `chunk` forever, counting pulls and noting a cancel. */
function endlessBody(chunk: Uint8Array) {
  const seen = { pulls: 0, cancelled: null as unknown };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.pulls += 1;
        controller.enqueue(chunk);
      },
      cancel(reason) {
        seen.cancelled = reason ?? "cancelled";
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, seen };
}

describe("request body cap (PRD 07 §16 limits)", () => {
  it("is the gateway's own limit, so the worker and the page cannot disagree", () => {
    expect(MAX_REQUEST_BODY_BYTES).toBe(DEFAULT_GUEST_HTTP_LIMITS.maxRequestBodyBytes);
  });

  it("refuses a Content-Length over the cap with a 413 before reading a byte or asking a page", async () => {
    const page = container();
    const guest = fakeConnect();
    attachPortGateway({ container: page, connect: guest.connect });
    const { stream, seen } = endlessBody(new Uint8Array(1024));
    const arrayBuffer = vi.fn(() => Promise.resolve(new ArrayBuffer(0)));
    const post = vi.fn();
    const response = await viaWorker(
      page,
      {
        url: `${ORIGIN}/__preview__/port-3000/upload`,
        method: "POST",
        headers: new Headers({ "content-length": String(MAX_REQUEST_BODY_BYTES + 1) }),
        body: stream,
        arrayBuffer,
      },
      { post },
    );
    expect(response.status).toBe(413);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    const text = await response.text();
    expect(text).toContain(`(${String(MAX_REQUEST_BODY_BYTES + 1)} bytes)`);
    expect(text).toContain("32 MiB");
    expect(seen.pulls).toBe(0);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(guest.calls).toHaveLength(0);
  });

  it("cancels a streamed upload the moment it passes the cap, answers 413, and never dials the guest", async () => {
    const page = container();
    const guest = fakeConnect();
    const errors: string[] = [];
    const gateway = attachPortGateway({ container: page, connect: guest.connect, onError: (message) => errors.push(message) });
    // The same 1 MiB view enqueued again and again: the test holds no 32 MiB itself.
    const mib = new Uint8Array(1024 * 1024);
    const { stream, seen } = endlessBody(mib);
    const response = await viaWorker(page, {
      url: `${ORIGIN}/__preview__/port-3000/upload`,
      method: "POST",
      headers: new Headers({ "content-type": "application/octet-stream" }),
      body: stream,
    });
    expect(response.status).toBe(413);
    expect(await response.text()).toContain("upload limit");
    expect(seen.cancelled).not.toBeNull();
    // Stopped one chunk past the cap (plus at most a chunk of read-ahead), not at the end of the stream.
    const capChunks = MAX_REQUEST_BODY_BYTES / mib.byteLength;
    expect(seen.pulls).toBeGreaterThan(capChunks);
    expect(seen.pulls).toBeLessThanOrEqual(capChunks + 2);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(guest.calls).toHaveLength(0);
    expect(errors).toEqual([]);
    expect(gateway.answered()).toBe(0);
  });

  it("reads a body under the cap without a Content-Length, chunk by chunk", async () => {
    const chunks = [bytesOf("ab"), bytesOf("cd"), bytesOf("e")];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const read = await readRequestBody({ url: ORIGIN, method: "PUT", body: stream }, 5);
    expect(read.tooLarge).toBeUndefined();
    expect(textOf(new Uint8Array((read as { body: ArrayBuffer }).body))).toBe("abcde");
    const over = await readRequestBody(
      {
        url: ORIGIN,
        method: "PUT",
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.close();
          },
        }),
      },
      4,
    );
    expect(over).toEqual({ tooLarge: true, size: null });
    // No stream to read: the buffered fallback still checks the size.
    const buffered = await readRequestBody(
      { url: ORIGIN, method: "POST", arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) },
      4,
    );
    expect(buffered).toEqual({ tooLarge: true, size: 8 });
    expect(await readRequestBody({ url: ORIGIN, method: "GET" })).toEqual({ body: null });
  });

  it("parses only a plain integer Content-Length", () => {
    const of = (value: string) => declaredContentLength({ headers: new Headers({ "content-length": value }) });
    expect(of("12")).toBe(12);
    expect(of(" 7 ")).toBe(7);
    expect(of("-1")).toBeNull();
    expect(of("1e9")).toBeNull();
    expect(of("99999999999999999999")).toBeNull();
    expect(declaredContentLength({ headers: new Headers() })).toBeNull();
    expect(declaredContentLength({})).toBeNull();
  });

  it("the page refuses an oversized buffered body itself, without dialling", async () => {
    const guest = fakeConnect();
    const answer = await servePortRequest(
      { port: 3000, method: "POST", target: "/", headers: [], body: new Uint8Array(65), appOrigin: ORIGIN },
      { connect: guest.connect, limits: { maxRequestBodyBytes: 64 } },
    );
    expect(answer.status).toBe(413);
    expect(textOf(answer.body as Uint8Array)).toContain("64-byte upload limit");
    expect(guest.calls).toHaveLength(0);
  });
});

describe("cancellation at any stage", () => {
  it("closes the guest socket when the frame aborts before the response head", async () => {
    const page = container();
    let server!: FakeServer;
    let markReceived!: () => void;
    const received = new Promise<void>((resolve) => {
      markReceived = resolve;
    });
    const connect = fakeConnect(async (s) => {
      server = s;
      await s.request();
      markReceived();
      // ...and never answers.
    });
    const errors: string[] = [];
    const gateway = attachPortGateway({ container: page, connect: connect.connect, onError: (message) => errors.push(message) });
    const abort = new AbortController();
    const pending = viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/slow`, { signal: abort.signal }));
    await received;
    expect(server.closed).toBe(false);
    abort.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    await vi.waitFor(() => expect(server.closed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    // A cancellation is neither an answer nor a failure, and nothing is left waiting.
    expect(gateway.answered()).toBe(0);
    expect(errors).toEqual([]);
    expect(connect.calls).toHaveLength(1);
  });

  it("does not dial the guest when the frame aborts before any page claimed it", async () => {
    const page = container();
    const guest = fakeConnect();
    attachPortGateway({ container: page, connect: guest.connect });
    const abort = new AbortController();
    const held: unknown[] = [];
    const pending = viaWorker(
      page,
      new Request(`${ORIGIN}/__preview__/port-3000/form`, { method: "POST", body: "x=1", signal: abort.signal }),
      { post: (message) => held.push(message) },
    );
    abort.abort();
    expect((await pending).status).toBe(499);
    // The page's claim arrives after the frame gave up: the worker releases it at once.
    expect(held).toHaveLength(1);
    page.deliver(held[0]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(guest.calls).toHaveLength(0);
  });

  it("answers at once for a request that was aborted before it reached the worker", async () => {
    const abort = new AbortController();
    abort.abort();
    const post = vi.fn();
    const response = await viaWorker(container(), new Request(`${ORIGIN}/__preview__/port-3000/`, { signal: abort.signal }), { post });
    expect(response.status).toBe(499);
    expect(post).not.toHaveBeenCalled();
  });

  it("errors the body and closes the guest socket when the frame aborts mid-body", async () => {
    const page = container();
    let server!: FakeServer;
    const guest = fakeConnect(async (s) => {
      server = s;
      await s.request();
      s.send("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nfirst\r\n");
    });
    attachPortGateway({ container: page, connect: guest.connect });
    const abort = new AbortController();
    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/stream`, { signal: abort.signal }));
    const reader = response.body!.getReader();
    expect(textOf((await reader.read()).value!)).toBe("first");
    abort.abort();
    await expect(reader.read()).rejects.toThrow(/cancelled/);
    await vi.waitFor(() => expect(server.closed).toBe(true));
  });

  it("still turns a claimed request the guest never answers into a 504, and closes the socket", async () => {
    const page = container();
    let server: FakeServer | null = null;
    const guest = fakeConnect(async (s) => {
      server = s;
      await s.request();
    });
    attachPortGateway({ container: page, connect: guest.connect });
    const response = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/hang`), { timeoutMs: 50 });
    expect(response.status).toBe(504);
    expect(await response.text()).toContain("did not answer");
    await vi.waitFor(() => expect((server as FakeServer | null)?.closed).toBe(true));
  });

  it("releases a page whose claim arrives after the ownership window closed", async () => {
    const page = container();
    const guest = fakeConnect();
    attachPortGateway({ container: page, connect: guest.connect });
    const held: unknown[] = [];
    const response = await viaWorker(
      page,
      new Request(`${ORIGIN}/__preview__/port-3000/late`, { method: "POST", body: "late" }),
      { ownershipMs: 5, post: (message) => held.push(message) },
    );
    expect(response.status).toBe(502);
    page.deliver(held[0]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(guest.calls).toHaveLength(0);
  });
});

describe("servePortRequest", () => {
  it("does not dial the guest for a request that is already cancelled", async () => {
    const guest = fakeConnect();
    const abort = new AbortController();
    abort.abort();
    const answer = await servePortRequest(
      { port: 3000, method: "GET", target: "/", headers: [], body: null, appOrigin: ORIGIN },
      { connect: guest.connect, signal: abort.signal },
    );
    expect(answer.status).toBe(502);
    expect(guest.calls).toHaveLength(0);
  });

  it("rejects an invalid port and turns gateway failures into text answers", async () => {
    const guest = fakeConnect();
    const bad = await servePortRequest(
      { port: 0, method: "GET", target: "/", headers: [], body: null, appOrigin: ORIGIN },
      { connect: guest.connect },
    );
    expect(bad.status).toBe(400);

    const injected = await servePortRequest(
      { port: 3000, method: "GET", target: "/", headers: [["x", "a\nb"]], body: null, appOrigin: ORIGIN },
      { connect: guest.connect },
    );
    expect(injected.status).toBe(400);

    const thrown = await servePortRequest(
      { port: 3000, method: "GET", target: "/", headers: [], body: null, appOrigin: ORIGIN },
      { connect: () => Promise.reject("weird") },
    );
    expect(thrown.status).toBe(502);
    expect(textOf(thrown.body as Uint8Array)).toBe("weird");
  });

  it("decodes a gzip body the server sent despite Accept-Encoding: identity", async () => {
    const gzipped = new Uint8Array(
      await new Response(new Blob([new TextEncoder().encode("compressed hello")]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer(),
    );
    const guest = fakeConnect(async (server) => {
      await server.request();
      server.send(`HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: ${String(gzipped.length)}\r\n\r\n`);
      server.send(gzipped);
    });
    const answer = await servePortRequest(
      { port: 3000, method: "GET", target: "/", headers: [], body: null, appOrigin: ORIGIN },
      { connect: guest.connect },
    );
    expect(answer.headers.some(([name]) => name === "content-encoding")).toBe(false);
    expect(textOf(await readAllBytes(answer.body as ReadableStream<Uint8Array>))).toBe("compressed hello");
  });

  it("passes an unknown content-encoding through untouched", async () => {
    const guest = fakeConnect(guestAnswers("HTTP/1.1 200 OK\r\nContent-Encoding: br\r\nContent-Length: 3\r\n\r\nabc"));
    const answer = await servePortRequest(
      { port: 3000, method: "GET", target: "/", headers: [], body: null, appOrigin: ORIGIN },
      { connect: guest.connect },
    );
    expect(answer.headers).toContainEqual(["content-encoding", "br"]);
  });

  it("builds plain-text error answers", () => {
    const answer = gatewayErrorAnswer(504, "slow");
    expect(answer.status).toBe(504);
    expect(answer.headers).toContainEqual(["content-type", "text/plain; charset=utf-8"]);
  });
});

describe("forward channel", () => {
  it("sends nothing past the credits the worker gave (backpressure)", async () => {
    const channel = new MessageChannel();
    const stream = openForwardStream(channel.port1 as unknown as PortLike);
    const seen: Array<{ t: string }> = [];
    channel.port2.onmessage = (event) => seen.push(event.data as { t: string });
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(bytesOf(`chunk${String(pulls)}`));
      },
    }, { highWaterMark: 0 });
    const done = stream.respond({ status: 200, headers: [], body });
    await vi.waitFor(() => expect(seen.map((m) => m.t)).toEqual(["head"]));
    channel.port2.postMessage({ t: "pull" });
    await vi.waitFor(() => expect(seen.map((m) => m.t)).toEqual(["head", "chunk"]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toHaveLength(2);
    channel.port2.postMessage({ t: "cancel", reason: "bye" });
    await done;
    expect(stream.signal.aborted).toBe(true);
    channel.port2.close();
  });

  it("gives up when the worker stops pulling", async () => {
    const channel = new MessageChannel();
    const stream = openForwardStream(channel.port1 as unknown as PortLike, { stallMs: 10 });
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    await stream.respond({ status: 200, headers: [], body });
    expect(cancelled).toBe(true);
    expect(stream.signal.aborted).toBe(true);
    channel.port2.close();
  });

  it("reports a failing body as an error message", async () => {
    const channel = new MessageChannel();
    const stream = openForwardStream(channel.port1 as unknown as PortLike);
    const response = streamForwardReply(channel.port2, { body: null });
    expect(await stream.body()).toBeNull();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("guest reset"));
      },
    });
    void stream.respond({ status: 200, headers: [["x-a", "1"]], body });
    const answer = await response;
    expect(answer.headers.get("x-a")).toBe("1");
    expect(answer.headers.get("x-larpable-served-by")).toBeNull();
    await expect(answer.text()).rejects.toThrow("guest reset");
  });

  it("turns an error before the head into a 502, and survives forbidden headers and odd statuses", async () => {
    const first = new MessageChannel();
    const pending = streamForwardReply(first.port2, { body: null });
    first.port1.postMessage({ t: "error", message: "boom" });
    const failed = await pending;
    expect(failed.status).toBe(502);
    expect(await failed.text()).toContain("boom");
    first.port1.close();

    const second = new MessageChannel();
    const odd = streamForwardReply(second.port2, { body: null });
    second.port1.postMessage({ t: "head", status: 299, statusText: "Bad\nText", headers: [["bad header", "x"], ["x-ok", "1"]], hasBody: false });
    const answer = await odd;
    expect(answer.status).toBe(299);
    expect(answer.headers.get("x-ok")).toBe("1");
    second.port1.close();

    const third = new MessageChannel();
    const impossible = streamForwardReply(third.port2, { body: null });
    third.port1.postMessage({ t: "head", status: 1000, headers: [], hasBody: false });
    expect((await impossible).status).toBe(502);
    third.port1.close();
  });

  it("errors a streamed body that stalls in the worker", async () => {
    const channel = new MessageChannel();
    const pending = streamForwardReply(channel.port2, { body: null, stallMs: 10 });
    channel.port1.postMessage({ t: "head", status: 200, headers: [], hasBody: true });
    const response = await pending;
    await expect(response.text()).rejects.toThrow("stopped sending");
    channel.port1.close();
  });

  it("copies a view into an exact buffer, and reuses a whole one", () => {
    const whole = new Uint8Array([1, 2, 3]);
    expect(exactBuffer(whole)).toBe(whole.buffer);
    const view = new Uint8Array([1, 2, 3, 4]).subarray(1, 3);
    expect(new Uint8Array(exactBuffer(view))).toEqual(new Uint8Array([2, 3]));
  });
});

describe("session forwarder over the stream channel", () => {
  it("streams an app session's answer and passes the browser's headers and body to serve", async () => {
    const page = container();
    const served: Array<{ path: string; method: string; headers: unknown; body: string | null }> = [];
    const forwarder = attachPreviewForwarder({
      container: page,
      buildId: "app-1",
      serve: async (path, method, request) => {
        served.push({
          path,
          method,
          headers: request?.headers,
          body: request?.body ? textOf(new Uint8Array(request.body)) : null,
        });
        return { status: 200, headers: { "content-type": "text/plain" }, body: bytesOf("from app") };
      },
    });
    const request = new Request(`${ORIGIN}/__preview__/app-1/form`, {
      method: "POST",
      body: "a=1",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    const response = await forwardRequest(request, {
      ownershipMs: 1_000,
      buildId: "app-1",
      post: (message) => queueMicrotask(() => page.deliver(message)),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-larpable-served-by")).toBe("app");
    expect(await response.text()).toBe("from app");
    expect(served).toEqual([
      {
        path: "/form",
        method: "POST",
        headers: [["content-type", "application/x-www-form-urlencoded"]],
        body: "a=1",
      },
    ]);
    expect(forwarder.answered()).toBe(1);
  });

  it("streams a 502 when serve throws, and no body for HEAD", async () => {
    const page = container();
    const errors: string[] = [];
    attachPreviewForwarder({
      container: page,
      buildId: "app-2",
      onError: (message) => errors.push(message),
      serve: async (_path, method) => {
        if (method === "HEAD") return { status: 200, headers: {}, body: bytesOf("ignored") };
        throw new Error("guest down");
      },
    });
    const failed = await forwardRequest(new Request(`${ORIGIN}/__preview__/app-2/x`), {
      ownershipMs: 1_000,
      buildId: "app-2",
      post: (message) => queueMicrotask(() => page.deliver(message)),
    });
    expect(failed.status).toBe(502);
    expect(await failed.text()).toContain("guest down");
    expect(errors).toEqual(["guest down"]);

    const head = await forwardRequest(new Request(`${ORIGIN}/__preview__/app-2/x`, { method: "HEAD" }), {
      ownershipMs: 1_000,
      buildId: "app-2",
      post: (message) => queueMicrotask(() => page.deliver(message)),
    });
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
  });

  it("does not answer port routes", () => {
    const page = container();
    let calls = 0;
    attachPreviewForwarder({
      container: page,
      buildId: "app-3",
      serve: async () => {
        calls += 1;
        return { status: 200, headers: {}, body: new Uint8Array() };
      },
    });
    page.deliver({
      type: "larpable:preview:forward",
      requestId: "p",
      url: `${ORIGIN}/__preview__/port-3000/`,
      buildId: "port-3000",
      stream: true,
    });
    expect(calls).toBe(0);
  });
});

describe("WebSocket shim injection (PRD §5.3)", () => {
  const html = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 45\r\n\r\n<!doctype html><head><title>t</title></head>x";
  const asNavigation = (request: Request, mode: string, destination: string) =>
    Object.defineProperties(request, { mode: { value: mode }, destination: { value: destination } });

  it("injects the shim into a navigated document, and says so", async () => {
    const page = container();
    const guest = fakeConnect(guestAnswers(html));
    const gateway = attachPortGateway({ container: page, connect: guest.connect });
    const response = await viaWorker(page, asNavigation(new Request(`${ORIGIN}/__preview__/port-3000/`), "navigate", "iframe"));
    // Both shims, in that order: the WebSocket shim (PRD §5.3) and the console/network capture shim
    // (PRD 07 §18.5), injected as one insertion so a call site cannot ship one without the other.
    expect(await response.text()).toBe(
      '<!doctype html><head>' +
        '<script src="/__preview__/ws-shim.js" data-larpable-ws-shim></script>' +
        '<script src="/__preview__/capture-shim.js" data-larpable-capture></script>' +
        '<title>t</title></head>x',
    );
    expect(response.headers.get("x-larpable-ws-shim")).toBe("1");
    gateway.dispose();
  });

  it("also for an iframe load reported by destination only", async () => {
    const page = container();
    const guest = fakeConnect(guestAnswers(html));
    attachPortGateway({ container: page, connect: guest.connect });
    const response = await viaWorker(page, asNavigation(new Request(`${ORIGIN}/__preview__/port-3000/`), "same-origin", "document"));
    expect(await response.text()).toContain("ws-shim.js");
  });

  it("leaves a fetch() of HTML and non-HTML documents untouched", async () => {
    const page = container();
    const guest = fakeConnect(guestAnswers(html));
    attachPortGateway({ container: page, connect: guest.connect });
    const fetched = await viaWorker(page, new Request(`${ORIGIN}/__preview__/port-3000/fragment`));
    expect(await fetched.text()).toBe("<!doctype html><head><title>t</title></head>x");
    expect(fetched.headers.has("x-larpable-ws-shim")).toBe(false);

    const json = await servePortRequest(
      { port: 3000, method: "GET", target: "/", headers: [], body: null, appOrigin: ORIGIN, isDocument: true },
      {
        connect: fakeConnect(guestAnswers("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}")).connect,
      },
    );
    expect(textOf(await readAllBytes(json.body as ReadableStream<Uint8Array>))).toBe("{}");
  });

  it("the worker tells the page a request's mode and destination", async () => {
    const posted: Array<Record<string, unknown>> = [];
    void forwardRequest(asNavigation(new Request(`${ORIGIN}/__preview__/port-3000/`), "navigate", "iframe"), {
      requestId: "mode-1",
      post: (message: unknown) => {
        posted.push(message as Record<string, unknown>);
      },
      ownershipMs: 5,
      fallback: () => new Response(""),
    });
    expect(posted[0]).toMatchObject({ mode: "navigate", destination: "iframe" });
  });
});

describe("the shim's URL (worker)", () => {
  it("is recognised only on this origin and exact path", () => {
    expect(isWsShimRequest(`${ORIGIN}/__preview__/ws-shim.js`, ORIGIN)).toBe(true);
    expect(isWsShimRequest(`${ORIGIN}/__preview__/ws-shim.js?v=1`, ORIGIN)).toBe(true);
    expect(isWsShimRequest("https://evil.test/__preview__/ws-shim.js", ORIGIN)).toBe(false);
    expect(isWsShimRequest(`${ORIGIN}/__preview__/port-3000/ws-shim.js`, ORIGIN)).toBe(false);
    expect(isWsShimRequest("not a url", ORIGIN)).toBe(false);
  });

  it("serves the capture shim by path, and says which file it is", () => {
    // One table drives both shims, so a third would be a row rather than another branch. The file
    // name has to match what is actually in `public/`, or the worker 404s and the shim silently
    // never runs — a failure mode with no visible symptom except tools that see nothing.
    const shim = shimForRequest(`${ORIGIN}/__preview__/capture-shim.js`, ORIGIN);
    expect(shim).not.toBeNull();
    expect(shim?.file).toBe("/preview-capture-shim.js");
    expect(shimForRequest(`${ORIGIN}/__preview__/capture-shim.js`, "https://evil.test")).toBeNull();
    expect(shimForRequest(`${ORIGIN}/__preview__/port-3000/capture-shim.js`, ORIGIN)).toBeNull();
  });
});
