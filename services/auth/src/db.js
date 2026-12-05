/**
 * The database: one pool, one migration, and the two queries every request needs.
 *
 * A single `Pool` for the process lifetime. Edge scales by running several instances of this
 * app, so nothing here may assume it is the only writer — every mutation is a single statement
 * whose correctness does not depend on reading first (`update ... returning`, `insert ... on
 * conflict`), and the in-flight-login rows are consumed by a conditional `update` rather than
 * a select followed by an update.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * @param {string} connectionString
 * @returns {pg.Pool}
 */
export function createPool(connectionString) {
  const pool = new pg.Pool({
    connectionString,
    // Small on purpose: Edge runs several instances of the app and the managed database has a
    // connection limit. Ten is plenty for a sign-in flow and leaves room for the other
    // instances.
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // An idle client erroring (the database restarted, the network blipped) is emitted on the
  // pool, and an unhandled `error` event kills the process. Log and keep serving: the next
  // request gets a fresh connection.
  pool.on("error", (error) => {
    console.error(`[db] idle client error: ${error.message}`);
  });
  return pool;
}

/**
 * Apply `schema.sql`. Idempotent by construction (`create ... if not exists`), so it runs on
 * every boot and is also safe to run against an existing database.
 *
 * @param {pg.Pool} pool
 * @returns {Promise<void>}
 */
export async function migrate(pool) {
  const sql = readFileSync(join(here, "..", "schema.sql"), "utf8");
  await pool.query(sql);
}

/**
 * Housekeeping that has to happen for expired rows not to accumulate forever. Cheap, and run
 * on a timer rather than per request so a quiet service does not pay for it.
 *
 * @param {pg.Pool} pool
 * @returns {Promise<{ sessions: number, states: number, codes: number }>}
 */
export async function sweep(pool) {
  const [sessions, states, codes] = await Promise.all([
    pool.query("delete from sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days'"),
    pool.query("delete from login_states where expires_at < now() - interval '1 hour'"),
    pool.query("delete from login_codes where expires_at < now() - interval '1 hour'"),
  ]);
  return { sessions: sessions.rowCount ?? 0, states: states.rowCount ?? 0, codes: codes.rowCount ?? 0 };
}
