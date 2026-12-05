/**
 * Every value the service reads from its environment, in one place.
 *
 * WHY THIS IS A MODULE AND NOT `process.env` AT EACH USE SITE
 * -----------------------------------------------------------
 * Three of these decide whether the service is safe, and all three have a wrong default that
 * "works" — the service starts, serves, and is quietly exploitable:
 *
 * - the set of origins a login may return to (a wildcard here hands JWTs to any site),
 * - whether the session cookie carries `Secure` (off, and it travels over plain HTTP),
 * - whether the Google client is even configured (unset, and pressing the button produces a
 *   Google error page instead of a message the user can act on).
 *
 * Reading them in one function means the boot log can state what was decided, and a test can
 * assert the refusal without a database.
 */

/** A configuration the service refuses to start with, with the sentence to log. */
export class ConfigError extends Error {
  /**
   * @param {string} message what is wrong, in the operator's terms
   */
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Origins are compared without a trailing slash and in lower case, because
 * `https://x.app/` and `https://X.app` are the same origin to every browser and were not to
 * the first version of this check.
 *
 * @param {string} value
 * @returns {string | null} the normalised origin, or null when it is not an origin at all
 */
export function normaliseOrigin(value) {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  // A path, query or hash means this is a redirect target, not an origin. Accepting it would
  // let `https://evil.test/..%2f` style values through a check that looked like an allowlist.
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.origin.toLowerCase();
}

/**
 * Parse `AUTH_ALLOWED_ORIGINS` into the set of origins a login may return to.
 *
 * @param {string | undefined} raw comma-separated origins
 * @returns {string[]} normalised, deduplicated, in the order written
 */
export function parseAllowedOrigins(raw) {
  if (raw === undefined || raw.trim() === "") return [];
  const seen = new Set();
  for (const part of raw.split(",")) {
    const origin = normaliseOrigin(part);
    if (origin !== null) seen.add(origin);
  }
  return [...seen];
}

/**
 * Is this redirect target one of the allowed origins?
 *
 * The check is on the *origin* of the parsed URL, not a prefix of the string: a startsWith
 * test accepts `https://larpable.netlify.app.evil.test`, which is the whole bug class.
 *
 * @param {string} target
 * @param {readonly string[]} allowed
 * @returns {boolean}
 */
export function isAllowedRedirect(target, allowed) {
  let url;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  return allowed.includes(url.origin.toLowerCase());
}

/**
 * The configuration, resolved and validated.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{
 *   port: number,
 *   databaseUrl: string,
 *   publicUrl: string,
 *   allowedOrigins: string[],
 *   google: { clientId: string, clientSecret: string } | null,
 *   sessionTtlMs: number,
 *   cookieSecure: boolean,
 *   cookieDomain: string | null,
 *   storageDir: string,
 *   secureCookiesForced: boolean,
 * }}
 */
export function readConfig(env) {
  const databaseUrl = env.DATABASE_URL ?? env.DB_URL ?? "";
  if (databaseUrl === "") {
    throw new ConfigError(
      "DATABASE_URL is not set. On Wasmer Edge the managed database injects DB_HOST/DB_PORT/DB_NAME/DB_USERNAME/DB_PASSWORD instead, so compose one — see services/auth/server.js `databaseUrlFrom`.",
    );
  }

  const publicUrl = (env.AUTH_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (publicUrl === "") {
    throw new ConfigError("AUTH_PUBLIC_URL is not set. It is the origin Google redirects back to.");
  }
  if (normaliseOrigin(publicUrl) === null) {
    throw new ConfigError(`AUTH_PUBLIC_URL must be a bare origin, got ${JSON.stringify(publicUrl)}.`);
  }

  const allowedOrigins = parseAllowedOrigins(env.AUTH_ALLOWED_ORIGINS);
  if (allowedOrigins.length === 0) {
    throw new ConfigError(
      "AUTH_ALLOWED_ORIGINS is empty. Refusing to start: without it every login would be able to return a session token to any site that asks.",
    );
  }

  const clientId = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();
  // Half a client is a typo, not a configuration: fail loudly rather than treating it as
  // "not configured", which would hide the mistake behind a polite "not available yet".
  if ((clientId === "") !== (clientSecret === "")) {
    throw new ConfigError(
      "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together. One of them is missing.",
    );
  }

  const secureCookiesForced = (env.AUTH_FORCE_SECURE_COOKIES ?? "") === "1";
  const isHttps = publicUrl.startsWith("https://");

  return {
    port: Number(env.PORT ?? 8080),
    databaseUrl,
    publicUrl,
    allowedOrigins,
    google: clientId === "" ? null : { clientId, clientSecret },
    // 30 days. Long enough that a returning user does not sign in again every week, short
    // enough that a stolen token has a deadline. Rotating it on use is deliberate — see
    // `sessions.js`.
    sessionTtlMs: Number(env.AUTH_SESSION_TTL_MS ?? 30 * 24 * 60 * 60 * 1000),
    // `Secure` whenever the service is served over TLS, which on Edge it always is; forced off
    // only for a local HTTP test run, where a Secure cookie would be silently dropped.
    cookieSecure: isHttps || secureCookiesForced,
    cookieDomain: (env.AUTH_COOKIE_DOMAIN ?? "").trim() || null,
    storageDir: (env.AUTH_STORAGE_DIR ?? "/data/objects").trim(),
  };
}

/**
 * Compose a `postgres://` URL from the five variables Wasmer Edge injects.
 *
 * Wasmer gives DB_HOST/DB_PORT/DB_NAME/DB_USERNAME/DB_PASSWORD and deliberately does not give
 * DATABASE_URL. The password is generated and may contain `@`, `:` or `/`; those are encoded
 * rather than pasted in, because an unencoded `@` turns the rest of the password into a
 * hostname and the failure looks like a network error.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string | null} the URL, or null when the five are not all present
 */
export function databaseUrlFrom(env) {
  const host = env.DB_HOST;
  const name = env.DB_NAME;
  const user = env.DB_USERNAME;
  const password = env.DB_PASSWORD;
  if (!host || !name || !user || password === undefined) return null;
  const port = env.DB_PORT ?? "5432";
  // `sslmode=require` and not `verify-full`, plus `uselibpqcompat=true`.
  //
  // Two separate problems, both measured on the real deployment:
  //
  // - `verify-full` cannot work: Edge terminates TLS with a certificate signed by an authority
  //   the container does not have, so Node refuses the connection with "self-signed certificate
  //   in certificate chain". libpq's `require` means "encrypt, do not verify the chain", which
  //   is the intent here.
  // - node-postgres ≥ 8.16 no longer reads `sslmode` that way. Left to its own devices it treats
  //   `require` as `verify-full` and prints a deprecation warning saying so; passing
  //   `uselibpqcompat=true` opts into the libpq semantics explicitly. Without it the migration
  //   failed on every boot and the app answered 500.
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(name)}?sslmode=require&uselibpqcompat=true`;
}
