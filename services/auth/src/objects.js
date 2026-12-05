/**
 * The object store.
 *
 * WHERE THE BYTES LIVE
 * --------------------
 * On the app's Wasmer volume, mounted at `/data`, under `objects/`. The volume is also
 * reachable through the standard S3 API (`wasmer app volume enable-s3` +
 * `wasmer app volume credentials`), which is what makes this an *object store* and not a
 * directory: the same bytes are addressable by any S3 client, while this module is the
 * authenticated door the app uses so a browser never holds volume credentials.
 *
 * WHY A KEY IS NEVER A PATH
 * -------------------------
 * Users choose their own object keys. `../../etc/passwd` is a legal S3 key and an illegal
 * filesystem path, so every key goes through `normaliseKey` first: forward slashes only, no
 * `.` or `..` segment, no leading or trailing slash, no empty segment, no control characters,
 * and a length bound. The result is then joined under the user's own directory, so even a key
 * that somehow survived normalisation cannot escape it — and `resolveInside` re-checks the
 * resolved path, which is the check that actually holds if the string rules ever drift.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

/** 512 bytes is the object-store maximum for a key; 1024 characters of UTF-8 is our bound. */
const MAX_KEY_LENGTH = 1024;

/** @returns {string | null} why the key is unacceptable, or null when it is fine */
export function keyProblem(key) {
  if (typeof key !== "string" || key === "") return "a key is required";
  if (key.length > MAX_KEY_LENGTH) return `a key may be at most ${MAX_KEY_LENGTH} characters`;
  if (key.startsWith("/")) return "a key may not start with /";
  if (key.endsWith("/")) return "a key may not end with /";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) return "a key may not contain control characters";
  if (key.includes("\\")) return "a key may not contain a backslash";
  if (key.includes("//")) return "a key may not contain an empty segment";
  for (const segment of key.split("/")) {
    if (segment === "." || segment === "..") return "a key may not contain . or .. segments";
  }
  return null;
}

/**
 * @param {string} key
 * @returns {string} the key, unchanged — the function exists to be called so the *check* is not
 *   optional at a call site, and throws rather than returning a "cleaned" key, because silently
 *   rewriting a user's key means reading back a different object than was written
 */
export function normaliseKey(key) {
  const problem = keyProblem(key);
  if (problem !== null) throw new Error(problem);
  return key;
}

/**
 * Join `relative` under `root`, and refuse anything that resolves outside it.
 *
 * The trailing separator in the comparison is what stops `/data/objects/alice` from matching
 * `/data/objects/alice-evil`: a `startsWith(root)` test accepts that prefix.
 *
 * @param {string} root
 * @param {string} relative
 * @returns {string}
 */
export function resolveInside(root, relative) {
  const base = resolve(root);
  const target = resolve(base, relative);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error("resolved path escapes the storage root");
  }
  return target;
}

/**
 * The on-disk path for one user's object.
 *
 * @param {string} storageDir
 * @param {string} userId
 * @param {string} key
 * @returns {string}
 */
export function objectPath(storageDir, userId, key) {
  normaliseKey(key);
  // The user id is ours (`u_` + hex), but it is still passed through `resolveInside` rather
  // than trusted: one path-building convention, checked in one place.
  return resolveInside(storageDir, join(userId, key));
}

/**
 * An ETag that changes when the bytes do. Content MD5 in quotes is the S3 convention; this
 * uses sha256 because MD5 collisions are cheap and the value is only ever used for change
 * detection, not for integrity against an adversary — but sha256 costs nothing.
 *
 * @param {Buffer} bytes
 * @returns {string}
 */
export function etagFor(bytes) {
  return `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`;
}

/**
 * @param {import("pg").Pool} pool
 * @param {{ storageDir: string }} config
 * @param {{ userId: string, key: string, bytes: Buffer, contentType: string }} input
 * @returns {Promise<{ key: string, size: number, contentType: string, etag: string }>}
 */
export async function putObject(pool, { storageDir }, { userId, key, bytes, contentType }) {
  const path = objectPath(storageDir, userId, key);
  // Written to a temporary name and renamed: a reader either sees the old object or the whole
  // new one, never half of them. `randomUUID` rather than the key, so two concurrent writes of
  // the same key cannot collide on the temp file.
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(temporary, bytes);
  try {
    await (await import("node:fs/promises")).rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  const etag = etagFor(bytes);
  const type = (contentType || "application/octet-stream").slice(0, 255);
  const { rows } = await pool.query(
    `insert into objects (user_id, key, size, content_type, etag)
     values ($1, $2, $3, $4, $5)
     on conflict (user_id, key) do update
       set size = excluded.size, content_type = excluded.content_type,
           etag = excluded.etag, updated_at = now()
     returning key, size, content_type, etag`,
    [userId, key, bytes.byteLength, type, etag],
  );
  // `bigint` arrives as a string from `pg` (a row of 2^63 would lose precision as a JS number).
  // Object sizes are bounded by the quota and are numbers here, so the conversion is safe — and
  // it is done so the PUT response and the GET list report the same shape. A client that has to
  // know which endpoint quotes its numbers will get it wrong.
  return { ...rows[0], size: Number(rows[0].size) };
}

/**
 * @param {import("pg").Pool} pool
 * @param {{ storageDir: string }} config
 * @param {{ userId: string, key: string }} input
 * @returns {Promise<null | { bytes: Buffer, contentType: string, etag: string }>}
 */
export async function getObject(pool, { storageDir }, { userId, key }) {
  const { rows } = await pool.query(
    "select key, content_type, etag from objects where user_id = $1 and key = $2",
    [userId, key],
  );
  const row = rows[0];
  // The index is the authority on what exists. A file on disk with no row is a leftover from a
  // failed write and is not served, so an object cannot outlive its owner's deletion.
  if (row === undefined) return null;
  try {
    const bytes = await readFile(objectPath(storageDir, userId, key));
    return { bytes, contentType: row.content_type, etag: row.etag };
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * @param {import("pg").Pool} pool
 * @param {{ storageDir: string }} config
 * @param {{ userId: string, key: string }} input
 * @returns {Promise<boolean>}
 */
export async function deleteObject(pool, { storageDir }, { userId, key }) {
  const { rowCount } = await pool.query("delete from objects where user_id = $1 and key = $2", [userId, key]);
  if ((rowCount ?? 0) === 0) return false;
  // The row is gone, so the bytes are already unreachable through the API. Removing them is
  // housekeeping, and a failure here must not turn a successful delete into an error.
  await rm(objectPath(storageDir, userId, key), { force: true }).catch(() => {});
  return true;
}

/**
 * @param {import("pg").Pool} pool
 * @param {{ userId: string }} input
 * @returns {Promise<Array<{ key: string, size: number, contentType: string, etag: string, updatedAt: Date }>>}
 */
export async function listObjects(pool, { userId }) {
  const { rows } = await pool.query(
    `select key, size, content_type, etag, updated_at from objects
     where user_id = $1 order by key`,
    [userId],
  );
  return rows.map((row) => ({
    key: row.key,
    size: Number(row.size),
    contentType: row.content_type,
    etag: row.etag,
    updatedAt: row.updated_at,
  }));
}

/**
 * Disk usage for one user, for the quota check in `server.js`.
 *
 * @param {import("pg").Pool} pool
 * @param {{ userId: string }} input
 * @returns {Promise<{ objects: number, bytes: number }>}
 */
export async function usage(pool, { userId }) {
  const { rows } = await pool.query(
    "select count(*)::int as objects, coalesce(sum(size), 0)::bigint as bytes from objects where user_id = $1",
    [userId],
  );
  return { objects: rows[0].objects, bytes: Number(rows[0].bytes) };
}

/** Exposed for the health check: does the volume actually exist and accept a write? */
export async function storageWritable({ storageDir }) {
  try {
    await mkdir(storageDir, { recursive: true });
    const probe = join(storageDir, `.probe-${randomUUID()}`);
    await writeFile(probe, "ok");
    await rm(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** @param {{ storageDir: string }} config */
export async function storageSize({ storageDir }) {
  try {
    const info = await stat(storageDir);
    return info.isDirectory();
  } catch {
    return false;
  }
}
