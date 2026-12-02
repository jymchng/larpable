import { describe, expect, it } from "vitest";

import { CookieJar, MAX_COOKIES_PER_PORT, defaultCookiePath, parseSetCookie, pathMatches } from "../../src/gateway/cookies";
import { GatewayError, statusForGatewayError, toGatewayError } from "../../src/gateway/errors";
import { GuestConnectError } from "../../src/env/guest-connect";
import {
  filterRequestHeaders,
  filterResponseHeaders,
  guestHost,
  headerValue,
  headerValues,
  isGuestLoopbackUrl,
  mapLocation,
  mapRequestOrigin,
  stripHopByHop,
  toHeaderPairs,
} from "../../src/gateway/headers";

describe("header filtering", () => {
  it("normalises records and pairs to lower-cased pairs", () => {
    expect(toHeaderPairs({ "Content-Type": "a" })).toEqual([["content-type", "a"]]);
    expect(toHeaderPairs([["X-A", "1"]])).toEqual([["x-a", "1"]]);
    expect(toHeaderPairs(null)).toEqual([]);
    expect(toHeaderPairs(undefined)).toEqual([]);
  });

  it("strips RFC 9110 hop-by-hop headers and the ones Connection names", () => {
    const pairs = toHeaderPairs([
      ["Connection", "keep-alive, X-Secret-Hop"],
      ["Keep-Alive", "timeout=5"],
      ["Proxy-Authorization", "Basic x"],
      ["Proxy-Connection", "keep-alive"],
      ["TE", "trailers"],
      ["Trailer", "x"],
      ["Transfer-Encoding", "chunked"],
      ["Upgrade", "websocket"],
      ["X-Secret-Hop", "1"],
      ["Accept", "*/*"],
    ]);
    expect(stripHopByHop(pairs)).toEqual([["accept", "*/*"]]);
  });

  it("never forwards the Larpable origin's cookies, internal headers, or framing it computes itself", () => {
    expect(
      filterRequestHeaders({
        Cookie: "larpable=1",
        Host: "larpable.app",
        "Content-Length": "3",
        "Accept-Encoding": "gzip",
        Expect: "100-continue",
        "X-Larpable-Gateway": "token",
        Authorization: "Bearer app-token",
        "Content-Type": "application/json",
      }),
    ).toEqual([
      ["authorization", "Bearer app-token"],
      ["content-type", "application/json"],
    ]);
  });

  it("refuses header injection", () => {
    expect(() => filterRequestHeaders([["x-a", "1\r\nHost: evil"]])).toThrow(GatewayError);
    expect(() => filterRequestHeaders([["bad name", "1"]])).toThrow(/Invalid request header name/);
  });

  it("drops framing and length from responses but keeps repeated Set-Cookie", () => {
    expect(
      filterResponseHeaders([
        ["content-length", "5"],
        ["transfer-encoding", "chunked"],
        ["connection", "close"],
        ["set-cookie", "a=1"],
        ["set-cookie", "b=2"],
        ["content-type", "text/html"],
      ]),
    ).toEqual([
      ["set-cookie", "a=1"],
      ["set-cookie", "b=2"],
      ["content-type", "text/html"],
    ]);
  });

  it("reads first and all values", () => {
    const pairs: Array<[string, string]> = [
      ["a", "1"],
      ["a", "2"],
    ];
    expect(headerValue(pairs, "A")).toBe("1");
    expect(headerValue(pairs, "b")).toBeNull();
    expect(headerValues(pairs, "a")).toEqual(["1", "2"]);
    expect(guestHost(5173)).toBe("localhost:5173");
  });
});

describe("mapLocation", () => {
  const base = "/__preview__/port-3000/";

  it("maps localhost and 127.0.0.1 on the same port to the route", () => {
    expect(mapLocation("http://localhost:3000/login?next=/a#top", 3000, base)).toBe("/__preview__/port-3000/login?next=/a#top");
    expect(mapLocation("http://127.0.0.1:3000/", 3000, base)).toBe("/__preview__/port-3000/");
    expect(mapLocation("http://LOCALHOST:3000", 3000, base)).toBe("/__preview__/port-3000/");
    expect(mapLocation("http://localhost/x", 80, "/__preview__/port-80/")).toBe("/__preview__/port-80/x");
  });

  it("maps root-absolute paths into the route", () => {
    expect(mapLocation("/dashboard", 3000, base)).toBe("/__preview__/port-3000/dashboard");
  });

  it("leaves everything else alone", () => {
    expect(mapLocation("http://localhost:4000/x", 3000, base)).toBe("http://localhost:4000/x");
    expect(mapLocation("https://localhost:3000/x", 3000, base)).toBe("https://localhost:3000/x");
    expect(mapLocation("https://accounts.example.com/oauth", 3000, base)).toBe("https://accounts.example.com/oauth");
    expect(mapLocation("//cdn.example.com/x", 3000, base)).toBe("//cdn.example.com/x");
    expect(mapLocation("/\\evil.com", 3000, base)).toBe("/\\evil.com");
    expect(mapLocation("next", 3000, base)).toBe("next");
    expect(mapLocation("../up", 3000, base)).toBe("../up");
  });

  it("recognises loopback URLs strictly", () => {
    expect(isGuestLoopbackUrl(new URL("http://localhost:3000/"), 3000)).toBe(true);
    expect(isGuestLoopbackUrl(new URL("http://0.0.0.0:3000/"), 3000)).toBe(false);
    expect(isGuestLoopbackUrl(new URL("http://localhost:3001/"), 3000)).toBe(false);
  });
});

describe("mapRequestOrigin", () => {
  const options = { port: 3000, appOrigin: "https://larpable.app", routeBase: "/__preview__/port-3000/" };

  it("presents the guest's own origin and referer", () => {
    expect(
      mapRequestOrigin(
        [
          ["origin", "https://larpable.app"],
          ["referer", "https://larpable.app/__preview__/port-3000/form?x=1"],
          ["accept", "*/*"],
        ],
        options,
      ),
    ).toEqual([
      ["origin", "http://localhost:3000"],
      ["referer", "http://localhost:3000/form?x=1"],
      ["accept", "*/*"],
    ]);
  });

  it("drops a referer elsewhere on the Larpable origin and passes foreign values through", () => {
    expect(
      mapRequestOrigin(
        [
          ["referer", "https://larpable.app/settings"],
          ["origin", "https://other.example"],
        ],
        options,
      ),
    ).toEqual([["origin", "https://other.example"]]);
    expect(mapRequestOrigin([["referer", "https://other.example/x"]], options)).toEqual([["referer", "https://other.example/x"]]);
  });
});

describe("errors", () => {
  it("maps codes to HTTP statuses", () => {
    expect(statusForGatewayError("invalid-port")).toBe(400);
    expect(statusForGatewayError("invalid-request")).toBe(400);
    expect(statusForGatewayError("too-large")).toBe(413);
    expect(statusForGatewayError("timeout")).toBe(504);
    expect(statusForGatewayError("unsupported")).toBe(501);
    expect(statusForGatewayError("connection-refused")).toBe(502);
    expect(statusForGatewayError("malformed-response")).toBe(502);
  });

  it("wraps any error", () => {
    const own = new GatewayError("timeout", "slow");
    expect(toGatewayError(own)).toBe(own);
    expect(toGatewayError(new GuestConnectError("connection-refused", "refused", 1)).code).toBe("connection-refused");
    expect(toGatewayError(Object.assign(new Error("x"), { name: "AbortError" })).code).toBe("aborted");
    expect(toGatewayError("text", "malformed-response")).toMatchObject({ code: "malformed-response", message: "text" });
  });
});

describe("cookies", () => {
  it("computes default paths and path matches (RFC 6265 §5.1.4)", () => {
    expect(defaultCookiePath("/")).toBe("/");
    expect(defaultCookiePath("/login")).toBe("/");
    expect(defaultCookiePath("/a/b/c?x=1")).toBe("/a/b");
    expect(defaultCookiePath("relative")).toBe("/");
    expect(pathMatches("/a/b", "/a")).toBe(true);
    expect(pathMatches("/a", "/a")).toBe(true);
    expect(pathMatches("/a/", "/a/")).toBe(true);
    expect(pathMatches("/ab", "/a")).toBe(false);
    expect(pathMatches("/a/b?x", "/a/")).toBe(true);
  });

  it("parses attributes", () => {
    const now = 1_000_000;
    expect(parseSetCookie("sid=abc; Path=/; HttpOnly; Secure; SameSite=Lax", "/login", now)).toEqual({
      name: "sid",
      value: "abc",
      path: "/",
      expires: null,
      httpOnly: true,
      createdAt: now,
    });
    expect(parseSetCookie("a=1; Max-Age=10", "/x/y", now)).toMatchObject({ path: "/x", expires: now + 10_000 });
    expect(parseSetCookie("a=1; Max-Age=0", "/", now)?.expires).toBe(0);
    expect(parseSetCookie("a=1; Max-Age=10; Expires=Thu, 01 Jan 1970 00:00:00 GMT", "/", now)?.expires).toBe(now + 10_000);
    expect(parseSetCookie("a=1; Expires=Thu, 01 Jan 1970 00:00:01 GMT", "/", now)?.expires).toBe(1000);
    expect(parseSetCookie("a=1; Expires=garbage; Path=relative", "/p/q", now)).toMatchObject({ expires: null, path: "/p" });
    expect(parseSetCookie("novalue", "/", now)).toBeNull();
    expect(parseSetCookie("=x", "/", now)).toBeNull();
    expect(parseSetCookie(`big=${"x".repeat(5000)}`, "/", now)).toBeNull();
  });

  it("stores, replays, replaces and deletes cookies", () => {
    let now = 0;
    const jar = new CookieJar(() => now);
    expect(jar.header("/")).toBeNull();
    jar.store(["sid=1; Path=/", "pref=dark; Path=/app", "tmp=x; Max-Age=5"], "/login");
    expect(jar.header("/app/settings")).toBe("pref=dark; sid=1; tmp=x");
    expect(jar.header("/other")).toBe("sid=1; tmp=x");
    jar.store(["sid=2; Path=/"], "/");
    expect(jar.header("/")?.split("; ").sort()).toEqual(["sid=2", "tmp=x"]);
    now = 6000;
    expect(jar.header("/")).toBe("sid=2");
    jar.store(["sid=; Max-Age=0; Path=/"], "/");
    expect(jar.header("/")).toBeNull();
    expect(jar.list().map((c) => c.name)).toEqual(["pref"]);
    jar.clear();
    expect(jar.list()).toEqual([]);
  });

  it("bounds the number of cookies per port", () => {
    const jar = new CookieJar(() => 0);
    jar.store(
      Array.from({ length: MAX_COOKIES_PER_PORT + 5 }, (_, i) => `c${String(i)}=1; Path=/`),
      "/",
    );
    const names = jar.list().map((c) => c.name);
    expect(names).toHaveLength(MAX_COOKIES_PER_PORT);
    expect(names[0]).toBe("c5");
  });
});
