import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as relations from "./relations";
import * as schema from "./schema";

/**
 * The single database client.
 *
 * WHY a lazy, cached singleton instead of a module-level connection: Next.js
 * re-evaluates modules on every hot reload in development and per worker in
 * production. Opening a new pool each time exhausts PostgreSQL's connection
 * limit and leaks sockets. Keeping one client on `globalThis` survives HMR, and
 * keeping it behind `getDb()` means importing this module in a build step (or
 * in a component that only needs the types) does not require a live database.
 *
 * WHY `casing: "snake_case"`: TypeScript keeps camelCase (`emailVerified`) while
 * Postgres gets snake_case (`email_verified`). Declaring it here and in
 * `drizzle.config.ts` means no column needs a hand-written SQL name, and the
 * migration generator and the query builder agree by construction.
 *
 * WHY the relations are merged into `schema`: `db.query.users.findMany({ with:
 * { memberships: true } })` only type-checks and only resolves in one query if
 * the relation metadata is registered on the client.
 */

const schemaWithRelations = { ...schema, ...relations };

function createDb() {
  // Bracket access because `noPropertyAccessFromIndexSignature` is on: `env` is
  // an index signature, so a missing variable is `undefined` here and gets the
  // explicit message below instead of silently becoming an empty string.
  const connectionString = process.env["DATABASE_URL"];

  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and run `docker compose up -d db`.",
    );
  }

  // `prepare: false` keeps the client usable behind Supabase's pgBouncer and
  // other transaction-mode poolers, which cannot hold named prepared
  // statements. It costs one extra round-trip per query, which is the right
  // trade for a deploy target that is not known in advance.
  const client = postgres(connectionString, {
    max: process.env["NODE_ENV"] === "production" ? 10 : 1,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
  });

  return drizzle(client, { schema: schemaWithRelations, casing: "snake_case" });
}

type Database = ReturnType<typeof createDb>;

const globalForDb = globalThis as unknown as {
  __webappDb?: Database;
};

export function getDb(): Database {
  globalForDb.__webappDb ??= createDb();
  return globalForDb.__webappDb;
}

/**
 * The client itself, greased for the common case.
 *
 * WHY a Proxy rather than a module-level `drizzle()` call: `db.select()` still
 * reads as a plain import, but the connection is only opened on first property
 * access. `next build` can therefore evaluate route modules without a database,
 * and a cold import costs nothing.
 */
export const db: Database = new Proxy({} as Database, {
  get(_target, property) {
    const instance = getDb();
    const value: unknown = Reflect.get(instance, property, instance);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export { schema, schemaWithRelations };
export type Db = Database;
