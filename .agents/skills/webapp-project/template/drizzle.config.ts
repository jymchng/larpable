import "dotenv/config";

import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit configuration.
 *
 * WHY the URL is read here and not imported from `src/lib/env.ts`: drizzle-kit
 * runs outside Next.js, and pulling in the app's env module (which validates
 * every server secret, including auth keys) would require the whole set just to
 * generate SQL. One variable, one check, one readable failure.
 *
 * WHY `casing: "snake_case"` is duplicated from `src/db/index.ts`: the generator
 * derives column names from this value when it diffs the schema against the
 * database. If the two ever disagree, generated migrations would rename every
 * column, so they must stay in lockstep.
 *
 * WHY `strict: true`: drizzle-kit then asks for confirmation before statements
 * such as DROP TABLE, which is the difference between a typo and an incident.
 */
const databaseUrl = process.env["DATABASE_URL"];

if (!databaseUrl) {
  throw new Error(
    "DATABASE_URL is not set. Copy .env.example to .env and run `docker compose up -d db` before using drizzle-kit.",
  );
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./src/db/migrations",
  casing: "snake_case",
  dbCredentials: {
    url: databaseUrl,
  },
  strict: true,
  verbose: true,
});
