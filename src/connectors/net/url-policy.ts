/**
 * The URL policy every connector request goes through (PRD 05 §12.4).
 *
 * Custom MCP server URLs, OAuth metadata endpoints and every URL a connector client asks the vault
 * to fetch are untrusted input. {@link validateServerUrl} decides whether the browser may be told
 * to send a request there at all.
 *
 * What it enforces:
 *
 * - `https:` only. Plain `http:` is accepted for a loopback host (`localhost`, `127.0.0.1`,
 *   `[::1]`) and only when local-network access is allowed — i.e. a developer running both
 *   Larpable and an MCP server on their own machine.
 * - No userinfo (`https://user:pass@host`): a URL is not a place to keep a credential, and a
 *   `user@` prefix is a classic way to disguise the real host.
 * - No literal private, loopback, link-local, CGNAT, unique-local, multicast, reserved or cloud
 *   metadata address — including the spellings a URL parser folds into one (decimal `2130706433`,
 *   octal `0177.0.0.1`, hex `0x7f.1`, IPv4-mapped `[::ffff:127.0.0.1]`, NAT64, 6to4).
 * - No obviously internal names (`localhost`, `*.localhost`, `*.local`, `*.internal`,
 *   `*.home.arpa`, single-label names such as `intranet`) unless local-network access is allowed.
 * - Fragments are stripped; length is bounded.
 *
 * **DNS rebinding.** A browser page cannot resolve DNS, so this policy can only judge the
 * *spelling* of a host. A public name that resolves (or later re-resolves) to `10.0.0.5` passes
 * it. That cannot be fully prevented client-side. The mitigations are structural:
 *
 * 1. `https:` is required, so the TLS certificate must be valid for the requested host name — a
 *    rebinding attacker's name will not have a certificate accepted by an internal service, and
 *    an internal service will not present one for the attacker's name.
 * 2. The vault attaches a credential only to the exact origins it was issued for, and sends
 *    `credentials: "omit"`, so no cookie or ambient credential reaches a rebound host.
 * 3. Redirects are never followed (`redirect: "manual"`), so a public endpoint cannot bounce a
 *    request onto an internal one.
 * 4. Browsers' own Private Network Access checks (where implemented) add a preflight for
 *    public→private requests.
 */

export type UrlPolicyResult = { ok: true; url: URL } | { ok: false; reason: string };

export interface UrlPolicyOptions {
  /** Allow loopback/private hosts (and `http:` for loopback). See {@link defaultAllowLocalNetwork}. */
  allowLocalNetwork?: boolean;
}

export const MAX_URL_LENGTH = 2048;

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Names that never denote a public service. Checked as exact names and as suffixes. */
const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".intranet", ".lan", ".corp"];

/** Addresses refused even when local-network access is allowed: cloud metadata and "any". */
const ALWAYS_BLOCKED_V4: readonly [number, number][] = [
  [0x00000000, 8], // 0.0.0.0/8 "this network" — 0.0.0.0 reaches the local host on most systems
  [0xa9fea9fe, 32], // 169.254.169.254 cloud instance metadata
  [0xa9fea9fb, 32], // 169.254.169.251 (some providers' metadata)
  [0xe0000000, 4], // 224.0.0.0/4 multicast
  [0xf0000000, 4], // 240.0.0.0/4 reserved + 255.255.255.255 broadcast
];

/** Non-public IPv4 ranges: [network, prefix length]. */
const PRIVATE_V4: readonly [number, number][] = [
  [0x00000000, 8], // 0.0.0.0/8
  [0x0a000000, 8], // 10.0.0.0/8
  [0x64400000, 10], // 100.64.0.0/10 CGNAT
  [0x7f000000, 8], // 127.0.0.0/8 loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local (incl. metadata)
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0000000, 24], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 24], // 192.0.2.0/24 TEST-NET-1
  [0xc0a80000, 16], // 192.168.0.0/16
  [0xc6120000, 15], // 198.18.0.0/15 benchmarking
  [0xc6336400, 24], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 24], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 4], // 224.0.0.0/4 multicast
  [0xf0000000, 4], // 240.0.0.0/4 reserved, broadcast
];

function inRange(address: number, [network, prefix]: [number, number]): boolean {
  if (prefix === 0) return true;
  const mask = prefix === 32 ? 0xffffffff : (~0 << (32 - prefix)) >>> 0;
  return ((address & mask) >>> 0) === ((network & mask) >>> 0);
}

/**
 * Parse an IPv4 address the way `inet_aton` (and the WHATWG URL parser) do: 1–4 parts, each
 * decimal, octal (`0` prefix) or hex (`0x` prefix); the last part fills the remaining bytes.
 * Returns the 32-bit value, or `undefined` when `host` is not an IPv4 literal.
 */
export function parseIPv4(host: string): number | undefined {
  const text = host.endsWith(".") ? host.slice(0, -1) : host;
  if (text === "") return undefined;
  const parts = text.split(".");
  if (parts.length > 4) return undefined;
  const values: number[] = [];
  for (const part of parts) {
    let value: number;
    if (/^0x[0-9a-f]*$/i.test(part)) value = part.length === 2 ? 0 : parseInt(part.slice(2), 16);
    else if (/^0[0-7]+$/.test(part)) value = parseInt(part.slice(1), 8);
    else if (/^(0|[1-9][0-9]*)$/.test(part)) value = Number(part);
    else return undefined;
    if (!Number.isFinite(value)) return undefined;
    values.push(value);
  }
  const last = values.pop() as number;
  if (values.some((v) => v > 255)) return undefined;
  if (last >= 256 ** (4 - values.length)) return undefined;
  let result = last;
  values.forEach((v, i) => {
    result += v * 256 ** (3 - i);
  });
  return result >>> 0;
}

/** Parse an IPv6 literal (with or without brackets) into eight 16-bit groups. */
export function parseIPv6(host: string): number[] | undefined {
  let text = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  if (!text.includes(":")) return undefined;
  // An embedded dotted IPv4 tail ("::ffff:1.2.3.4") becomes two groups.
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) return undefined;
    const octets = tail.split(".").map(Number);
    if (octets.some((o) => o > 255)) return undefined;
    const [a, b, c, d] = octets as [number, number, number, number];
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const parse = (part: string): number[] | undefined => {
    if (part === "") return [];
    const groups = part.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return undefined;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = parse(halves[0] as string);
  const rest = halves.length === 2 ? parse(halves[1] as string) : [];
  if (head === undefined || rest === undefined) return undefined;
  if (halves.length === 1) return head.length === 8 ? head : undefined;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return undefined;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function embeddedV4(groups: number[], index: number): number {
  return (((groups[index] as number) << 16) >>> 0) + (groups[index + 1] as number);
}

function v6Classification(groups: number[]): { private: boolean; embedded?: number } {
  const [g0, g1, g2, g3, g4, g5] = groups as [number, number, number, number, number, number];
  const allZeroUpTo = (n: number) => groups.slice(0, n).every((g) => g === 0);
  // ::ffff:a.b.c.d (IPv4-mapped) and ::a.b.c.d (deprecated IPv4-compatible, incl. :: and ::1).
  if (allZeroUpTo(5) && g5 === 0xffff) return { private: false, embedded: embeddedV4(groups, 6) };
  if (allZeroUpTo(6)) {
    const v4 = embeddedV4(groups, 6);
    // :: (unspecified) and ::1 (loopback) are themselves non-public.
    if (v4 <= 1) return { private: true };
    return { private: false, embedded: v4 };
  }
  // 64:ff9b::/96 NAT64 — the target is the embedded IPv4 address.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return { private: false, embedded: embeddedV4(groups, 6) };
  }
  // 2002::/16 6to4 — the embedded IPv4 is in groups 1–2.
  if (g0 === 0x2002) return { private: false, embedded: embeddedV4(groups, 1) };
  if ((g0 & 0xfe00) === 0xfc00) return { private: true }; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return { private: true }; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return { private: true }; // fec0::/10 site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return { private: true }; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return { private: true }; // 2001:db8::/32 documentation
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return { private: true }; // 100::/64 discard
  return { private: false };
}

function strip(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.endsWith(".") && !h.endsWith("..")) h = h.slice(0, -1);
  return h;
}

/**
 * True when `host` is an IP literal (any spelling) in a non-public range: loopback, private,
 * link-local (incl. cloud metadata), CGNAT, unique-local, multicast, reserved, documentation,
 * or an IPv6 form that embeds one of those IPv4 addresses. Host *names* return false — use
 * {@link validateServerUrl} for the name rules.
 */
export function isPrivateAddress(host: string): boolean {
  const h = strip(host);
  const v4 = parseIPv4(h);
  if (v4 !== undefined) return PRIVATE_V4.some((range) => inRange(v4, range));
  const v6 = parseIPv6(h);
  if (v6 === undefined) return false;
  const c = v6Classification(v6);
  if (c.private) return true;
  return c.embedded !== undefined && PRIVATE_V4.some((range) => inRange(c.embedded as number, range));
}

/** Addresses no setting unlocks (metadata, unspecified, multicast, broadcast). */
function isAlwaysBlocked(host: string): boolean {
  const h = strip(host);
  const v4 = parseIPv4(h);
  if (v4 !== undefined) return ALWAYS_BLOCKED_V4.some((range) => inRange(v4, range));
  const v6 = parseIPv6(h);
  if (v6 === undefined) return false;
  if (v6.every((g) => g === 0)) return true; // ::
  if (((v6[0] as number) & 0xff00) === 0xff00) return true; // multicast
  // fd00:ec2::254 — AWS IPv6 instance metadata.
  if (v6[0] === 0xfd00 && v6[1] === 0x0ec2 && v6.slice(2, 7).every((g) => g === 0) && v6[7] === 0x254) return true;
  const c = v6Classification(v6);
  return c.embedded !== undefined && ALWAYS_BLOCKED_V4.some((range) => inRange(c.embedded as number, range));
}

function isLoopbackHost(host: string): boolean {
  const h = strip(host);
  if (LOOPBACK_NAMES.has(h) || h.endsWith(".localhost")) return true;
  const v4 = parseIPv4(h);
  if (v4 !== undefined) return inRange(v4, [0x7f000000, 8]);
  const v6 = parseIPv6(h);
  if (v6 === undefined) return false;
  if (v6.slice(0, 7).every((g) => g === 0) && v6[7] === 1) return true;
  const c = v6Classification(v6);
  return c.embedded !== undefined && inRange(c.embedded, [0x7f000000, 8]);
}

function isInternalName(host: string): boolean {
  const h = strip(host);
  if (h === "localhost") return true;
  if (INTERNAL_SUFFIXES.some((suffix) => h.endsWith(suffix) || h === suffix.slice(1))) return true;
  // A single-label name ("intranet", "router") is resolved through local search domains.
  return !h.includes(".") && !h.startsWith("[");
}

/**
 * Decide whether a URL may be requested. Returns the parsed URL with its fragment removed.
 *
 * Reasons are short, user-readable sentences and never echo the URL (it may carry a secret in
 * its query string).
 */
export function validateServerUrl(raw: string, opts: UrlPolicyOptions = {}): UrlPolicyResult {
  const allowLocal = opts.allowLocalNetwork === true;
  if (typeof raw !== "string") return { ok: false, reason: "The URL must be text." };
  const text = raw.trim();
  if (text === "") return { ok: false, reason: "Enter a URL." };
  if (text.length > MAX_URL_LENGTH) return { ok: false, reason: `The URL is longer than ${String(MAX_URL_LENGTH)} characters.` };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "That is not a valid URL." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "Only https:// URLs are supported." };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "The URL must not contain a user name or password. Use the authentication options instead." };
  }
  url.hash = "";
  const host = url.hostname;
  if (host === "") return { ok: false, reason: "The URL has no host." };
  if (isAlwaysBlocked(host)) {
    return { ok: false, reason: "That address is reserved and cannot be used." };
  }
  const loopback = isLoopbackHost(host);
  const privateAddress = isPrivateAddress(host);
  const internalName = parseIPv4(strip(host)) === undefined && parseIPv6(strip(host)) === undefined && isInternalName(host);
  if (url.protocol === "http:") {
    if (!(allowLocal && loopback)) {
      return {
        ok: false,
        reason: loopback
          ? "Local servers are only allowed while Larpable itself runs locally."
          : "The URL must use https://. Plain http:// is only allowed for a server on this computer.",
      };
    }
  }
  if (!allowLocal && (loopback || privateAddress || internalName)) {
    return {
      ok: false,
      reason: "Private-network, local and internal addresses are not allowed. Use the server's public https:// URL.",
    };
  }
  return { ok: true, url };
}

/**
 * Whether local-network URLs are allowed by default: only when Larpable itself is served from
 * this computer (a developer setup). A deployed Larpable never reaches into the visitor's LAN.
 */
export function defaultAllowLocalNetwork(): boolean {
  const loc = (globalThis as { location?: { hostname?: string } }).location;
  if (loc === undefined || typeof loc.hostname !== "string") return false;
  return isLoopbackHost(loc.hostname);
}

/** The origin of an allowed URL, or `undefined`. */
export function originOf(raw: string): string | undefined {
  try {
    return new URL(raw).origin;
  } catch {
    return undefined;
  }
}
