/**
 * Session tokens: minting, proving, revoking.
 *
 * THE TOKEN IS A SECRET THE DATABASE NEVER HOLDS
 * ----------------------------------------------
 * A session row's primary key is `sha256(token)` in hex, not the token. The token is handed to
 * the browser once and never written anywhere server-side. That is the difference between a
 * database dump being a list of expired rows and being a set of live credentials — and the same
 * reason a password is not stored verbatim, with the same consequence that a token cannot be
 * recovered, only replaced.
 *
 * WHY NOT A JWT
 * -------------
 * A JWT would let the app verify a session without calling this service, at the cost of
 * revocation: a stolen token stays valid until it expires, and "sign out everywhere" becomes a
 * blocklist that has to be consulted anyway — i.e. the database call comes back. This
 * application has one long-lived client and a session check on turn start, so a lookup is
 * cheap and revocation is exact. The token carries no claims, so there is nothing in it to
 * leak by decoding.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 32 bytes of CSPRNG output, base64url — 43 characters, no padding, URL- and cookie-safe. */
export function mintToken() {
  return randomBytes(32).toString("base64url");
}

/**
 * @param {string} token
 * @returns {string} hex sha256
 */
export function hashToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * A user id. `u_` marks the prefix in a log line or a URL; the 16 hex characters are 64 bits
 * of randomness, which is plenty to be unguessable and short enough to read.
 */
export function mintUserId() {
  return `u_${randomBytes(8).toString("hex")}`;
}

/**
 * Constant-time string comparison for anything compared against user input. Lengths differ
 * harmlessly — a wrong-length secret is a wrong secret, and leaking the length of a hash is
 * not a leak worth a branch.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function safeEqual(a, b) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Create a session and return the token to hand the browser. Only the hash is stored.
 *
 * @param {import("pg").Pool} pool
 * @param {{ userId: string, ttlMs: number, userAgent?: string | null }} options
 * @returns {Promise<{ token: string, expiresAt: Date }>}
 */
export async function createSession(pool, { userId, ttlMs, userAgent = null }) {
  const token = mintToken();
  const id = hashToken(token);
  const { rows } = await pool.query(
    `insert into sessions (id, user_id, expires_at, user_agent)
     values ($1, $2, now() + ($3::bigint || ' milliseconds')::interval, $4)
     returning expires_at`,
    [id, userId, String(ttlMs), userAgent?.slice(0, 512) ?? null],
  );
  return { token, expiresAt: rows[0].expires_at };
}

/**
 * Resolve a token to its user, or null. The single query behind every protected request.
 *
 * `last_seen_at` is bumped here rather than in a separate statement: this is the one moment
 * the service knows the user is active, and a second round trip to record it would be a
 * second chance to fail while the user waits.
 *
 * @param {import("pg").Pool} pool
 * @param {string} token
 * @returns {Promise<null | { id: string, email: string, name: string | null, picture: string | null, provider: string, sessionExpiresAt: Date }>}
 */
export async function resolveSession(pool, token) {
  if (typeof token !== "string" || token.length < 20) return null;
  const { rows } = await pool.query(
    `with touched as (
       update sessions s set expires_at = s.expires_at
       where s.id = $1 and s.revoked_at is null and s.expires_at > now()
       returning s.user_id, s.expires_at
     )
     select u.id, u.email, u.name, u.picture, u.provider, t.expires_at
     from touched t join users u on u.id = t.user_id`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (row === undefined) return null;
  await pool.query("update users set last_seen_at = now() where id = $1", [row.id]);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    picture: row.picture,
    provider: row.provider,
    sessionExpiresAt: row.expires_at,
  };
}

/**
 * @param {import("pg").Pool} pool
 * @param {string} token
 * @returns {Promise<boolean>} whether a session was revoked (false for an unknown token —
 *   signing out twice is not an error, and saying "unknown token" would confirm a token exists)
 */
export async function revokeSession(pool, token) {
  if (typeof token !== "string" || token.length === 0) return false;
  const { rowCount } = await pool.query(
    "update sessions set revoked_at = now() where id = $1 and revoked_at is null",
    [hashToken(token)],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * @param {import("pg").Pool} pool
 * @param {string} userId
 * @returns {Promise<number>} how many sessions were revoked
 */
export async function revokeAllSessions(pool, userId) {
  const { rowCount } = await pool.query(
    "update sessions set revoked_at = now() where user_id = $1 and revoked_at is null",
    [userId],
  );
  return rowCount ?? 0;
}
