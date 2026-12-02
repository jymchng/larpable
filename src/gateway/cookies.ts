/**
 * A small per-port cookie jar (RFC 6265, the parts a single-host dev server uses).
 *
 * Why the gateway keeps cookies at all: the preview's responses are built by a service worker,
 * and a `Response` constructed there cannot carry `Set-Cookie` (a forbidden response header), nor
 * does the worker see the browser's `Cookie` request header. Without a jar, a guest app's login
 * would "succeed" and forget the session on the next request. So `Set-Cookie` from the guest is
 * stored here, and replayed as `Cookie` on later requests to the same port — and the Larpable
 * origin's own cookies never reach the guest (the gateway drops any `Cookie` the browser sends).
 *
 * Deliberately simple: one host (`localhost:<port>`), so `Domain` is ignored and every cookie is
 * host-only; `Secure` is accepted because `localhost` is a secure context in browsers; `SameSite`
 * is not enforced (every request comes from the same preview). Cookies that page script sets with
 * `document.cookie` are not seen (they land on the Larpable origin) — a documented limitation.
 */

export interface StoredCookie {
  name: string;
  value: string;
  path: string;
  /** Epoch ms, or null for a session cookie. */
  expires: number | null;
  httpOnly: boolean;
  createdAt: number;
}

/** Most cookies one port may hold; the oldest is evicted past it. */
export const MAX_COOKIES_PER_PORT = 64;
/** Largest `name=value` accepted, as browsers do. */
export const MAX_COOKIE_BYTES = 4096;

/** RFC 6265 §5.1.4 default-path: the request path's "directory". */
export function defaultCookiePath(requestPath: string): string {
  const path = requestPath.split("?")[0] ?? "/";
  if (!path.startsWith("/")) return "/";
  const lastSlash = path.lastIndexOf("/");
  return lastSlash <= 0 ? "/" : path.slice(0, lastSlash);
}

/** RFC 6265 §5.1.4 path-match. */
export function pathMatches(requestPath: string, cookiePath: string): boolean {
  const path = requestPath.split("?")[0] ?? "/";
  if (path === cookiePath) return true;
  if (!path.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || path.charAt(cookiePath.length) === "/";
}

/**
 * Parse one `Set-Cookie` value. Returns null for one that must be ignored (no `=`, empty name,
 * oversized). An expiry in the past is returned with that expiry: storing it deletes.
 */
export function parseSetCookie(header: string, requestPath: string, now: number): StoredCookie | null {
  const [pair = "", ...attributes] = header.split(";");
  const eq = pair.indexOf("=");
  if (eq <= 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (name.length === 0 || name.length + value.length > MAX_COOKIE_BYTES) return null;

  let path: string | null = null;
  let expires: number | null = null;
  let maxAgeSeen = false;
  let httpOnly = false;
  for (const attribute of attributes) {
    const index = attribute.indexOf("=");
    const key = (index === -1 ? attribute : attribute.slice(0, index)).trim().toLowerCase();
    const raw = index === -1 ? "" : attribute.slice(index + 1).trim();
    if (key === "path") {
      path = raw.startsWith("/") ? raw : null;
    } else if (key === "max-age") {
      if (/^-?\d+$/.test(raw)) {
        maxAgeSeen = true;
        const seconds = Number(raw);
        expires = seconds <= 0 ? 0 : now + seconds * 1000;
      }
    } else if (key === "expires" && !maxAgeSeen) {
      const parsed = Date.parse(raw);
      if (!Number.isNaN(parsed)) expires = parsed;
    } else if (key === "httponly") {
      httpOnly = true;
    }
  }
  return { name, value, path: path ?? defaultCookiePath(requestPath), expires, httpOnly, createdAt: now };
}

export class CookieJar {
  #cookies: StoredCookie[] = [];
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Apply a response's `Set-Cookie` values, for the request path that produced them. */
  store(setCookies: readonly string[], requestPath: string): void {
    const now = this.#now();
    for (const header of setCookies) {
      const cookie = parseSetCookie(header, requestPath, now);
      if (cookie === null) continue;
      const existing = this.#cookies.findIndex((c) => c.name === cookie.name && c.path === cookie.path);
      if (existing !== -1) {
        cookie.createdAt = this.#cookies[existing]?.createdAt ?? now;
        this.#cookies.splice(existing, 1);
      }
      if (cookie.expires !== null && cookie.expires <= now) continue;
      this.#cookies.push(cookie);
    }
    this.#evict(now);
  }

  /** The `Cookie` header value for a request path, or null when no cookie applies. */
  header(requestPath: string): string | null {
    const now = this.#now();
    this.#evict(now);
    const matching = this.#cookies
      .filter((cookie) => pathMatches(requestPath, cookie.path))
      // Longer paths first, then older first (RFC 6265 §5.4).
      .sort((a, b) => b.path.length - a.path.length || a.createdAt - b.createdAt);
    if (matching.length === 0) return null;
    return matching.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  }

  /** Every live cookie (for a future "clear site data" control and for tests). */
  list(): StoredCookie[] {
    this.#evict(this.#now());
    return this.#cookies.map((cookie) => ({ ...cookie }));
  }

  clear(): void {
    this.#cookies = [];
  }

  #evict(now: number): void {
    this.#cookies = this.#cookies.filter((cookie) => cookie.expires === null || cookie.expires > now);
    while (this.#cookies.length > MAX_COOKIES_PER_PORT) this.#cookies.shift();
  }
}
