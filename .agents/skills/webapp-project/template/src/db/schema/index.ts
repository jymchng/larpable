/**
 * The schema barrel.
 *
 * WHY a single entry point: `drizzle.config.ts` points `schema` at this file and
 * `src/db/index.ts` builds the typed client from it, so a new table is added in
 * exactly one place and both the migration generator and `db.query` pick it up.
 *
 * Relations are intentionally not re-exported here: they are registered with the
 * client in `src/db/relations.ts` so the table modules stay free of relation
 * cycles (organisations -> projects -> organisations).
 */
export * from "./auth";
export * from "./organisations";
export * from "./projects";
export * from "./billing";
