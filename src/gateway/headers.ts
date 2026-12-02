/**
 * Header policy for the port gateway (PRD 07 §5.5), as pure functions.
 *
 * Headers travel as ordered `[name, value]` pairs with lower-cased names, never as a record: a
 * response may carry several `Set-Cookie` lines, and folding them into one comma-joined string
 * breaks cookies whose `Expires` contains a comma.
 */

import { GatewayError } from "./errors";

export type HeaderPairs = Array<[string, string]>;
export type HeaderInput = HeaderPairs | Readonly<Record<string, string>> | null | undefined;

/**
 * Hop-by-hop headers (RFC 9110 §7.6.1) plus the framing headers this client writes itself.
 * They describe one connection, not the message, so a proxy must not forward them.
 */
export const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Request headers the gateway owns: it computes them (`host`, `content-length`,
 * `accept-encoding`), or they would leak the Larpable origin's own state to the guest
 * (`cookie` — the guest's cookies come from the gateway's per-port jar instead), or they are
 * internal (`x-larpable-*`).
 */
const GATEWAY_OWNED_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "accept-encoding",
  "cookie",
  "expect",
]);

/** An RFC 9110 token: methods and header names. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export function isToken(value: string): boolean {
  return TOKEN.test(value);
}

/** A field value may not contain CR, LF or NUL — the bytes of header injection. */
export function isSafeHeaderValue(value: string): boolean {
  return !/[\r\n\0]/.test(value);
}

/** `HeaderInput` as ordered, lower-cased pairs. */
export function toHeaderPairs(input: HeaderInput): HeaderPairs {
  if (input === null || input === undefined) return [];
  if (Array.isArray(input)) return input.map(([name, value]) => [name.toLowerCase(), value]);
  return Object.entries(input).map(([name, value]) => [name.toLowerCase(), value]);
}

/** Names listed in `Connection: a, b` are hop-by-hop for this message too. */
function connectionTokens(headers: HeaderPairs): Set<string> {
  const listed = new Set<string>();
  for (const [name, value] of headers) {
    if (name !== "connection") continue;
    for (const token of value.split(",")) {
      const trimmed = token.trim().toLowerCase();
      if (trimmed.length > 0) listed.add(trimmed);
    }
  }
  return listed;
}

/** Drop hop-by-hop headers, including any the message's `Connection` header names. */
export function stripHopByHop(headers: HeaderPairs): HeaderPairs {
  const listed = connectionTokens(headers);
  return headers.filter(([name]) => !HOP_BY_HOP_HEADERS.has(name) && !listed.has(name));
}

/**
 * The headers a browser request may carry to the guest: hop-by-hop and gateway-owned headers
 * removed, internal `x-larpable-*` headers removed, and anything that could inject a header line
 * rejected outright (a request that cannot be sent faithfully is not sent at all).
 */
export function filterRequestHeaders(input: HeaderInput): HeaderPairs {
  const out: HeaderPairs = [];
  for (const [name, value] of stripHopByHop(toHeaderPairs(input))) {
    if (GATEWAY_OWNED_REQUEST_HEADERS.has(name) || name.startsWith("x-larpable-")) continue;
    if (!isToken(name)) throw new GatewayError("invalid-request", `Invalid request header name: ${JSON.stringify(name)}`);
    if (!isSafeHeaderValue(value)) {
      throw new GatewayError("invalid-request", `Request header ${name} contains a line break.`);
    }
    out.push([name, value]);
  }
  return out;
}

/**
 * Response headers the browser may see: hop-by-hop framing removed (the gateway decodes
 * chunked bodies itself) and `content-length` removed, because the body handed to the browser
 * is a stream whose length the gateway does not vouch for.
 */
export function filterResponseHeaders(headers: HeaderPairs): HeaderPairs {
  return stripHopByHop(headers).filter(([name]) => name !== "content-length");
}

/** First value of a header, or null. */
export function headerValue(headers: HeaderPairs, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const [key, value] of headers) if (key === wanted) return value;
  return null;
}

/** Every value of a header, in order. */
export function headerValues(headers: HeaderPairs, name: string): string[] {
  const wanted = name.toLowerCase();
  return headers.filter(([key]) => key === wanted).map(([, value]) => value);
}

/** The `Host` a guest server expects to see: the address the developer would type. */
export function guestHost(port: number): string {
  return `localhost:${String(port)}`;
}

/** True for `localhost` / `127.0.0.1` URLs on `port` (http only; port 80 may be implicit). */
export function isGuestLoopbackUrl(url: URL, port: number): boolean {
  if (url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1") return false;
  const urlPort = url.port === "" ? 80 : Number(url.port);
  return urlPort === port;
}

/**
 * Where a redirect's `Location` should send the frame (PRD 07 §5.6).
 *
 * - `http://localhost:<port>/x` or `http://127.0.0.1:<port>/x` → `<routeBase>x`: the same
 *   server, so the same route, never the user's own machine;
 * - a root-absolute `/x` → `<routeBase>x`: the app's root is the route's root;
 * - anything else (relative paths, other hosts, other ports, `//cdn`) is returned untouched.
 *
 * `routeBase` ends with `/`, e.g. `/__preview__/port-3000/`.
 */
export function mapLocation(location: string, port: number, routeBase: string): string {
  const trimmed = location.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    return `${routeBase}${trimmed.slice(1)}`;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return location;
  }
  if (!isGuestLoopbackUrl(url, port)) return location;
  return `${routeBase}${url.pathname.slice(1)}${url.search}${url.hash}`;
}

/**
 * `Origin` and `Referer` as the guest would see them if the developer had opened
 * `http://localhost:<port>` directly. Frameworks compare `Origin` with `Host` for CSRF
 * (Next.js server actions do); the Larpable origin means nothing to the guest.
 *
 * Only values on the gateway's own origin and route are mapped; a referrer from elsewhere is
 * dropped rather than leaking the Larpable URL.
 */
export function mapRequestOrigin(
  headers: HeaderPairs,
  options: { port: number; appOrigin: string; routeBase: string },
): HeaderPairs {
  const guestOrigin = `http://${guestHost(options.port)}`;
  const out: HeaderPairs = [];
  for (const [name, value] of headers) {
    if (name === "origin") {
      out.push([name, value === options.appOrigin ? guestOrigin : value]);
      continue;
    }
    if (name === "referer") {
      const prefix = `${options.appOrigin}${options.routeBase}`;
      if (value.startsWith(prefix)) out.push([name, `${guestOrigin}/${value.slice(prefix.length)}`]);
      else if (!value.startsWith(options.appOrigin)) out.push([name, value]);
      continue;
    }
    out.push([name, value]);
  }
  return out;
}
