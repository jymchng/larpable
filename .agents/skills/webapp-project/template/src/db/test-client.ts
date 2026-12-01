import postgres from "postgres";

/**
 * Creates a throwaway database connection for tests.
 *
 * WHY a separate helper: the integration suite runs against a real PostgreSQL
 * (that is the point — it exercises constraints, enums and indexes that mocks
 * cannot), but it must never touch the development database. This function
 * refuses to run without `TEST_DATABASE_URL`, so a misconfigured environment
 * fails loudly instead of truncating someone's data.
 *
 * WHY not the app client: `src/db/index.ts` caches one global client for the
 * server. Tests need a client they can close after each file, otherwise Vitest
 * hangs on open handles and the exit code becomes meaningless.
 */

export function getTestDatabaseUrl(): string {
  const url = process.env["TEST_DATABASE_URL"];

  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. The integration suite needs its own database (see .env.example).",
    );
  }

  return url;
}

export function createTestClient() {
  return postgres(getTestDatabaseUrl(), {
    max: 1,
    idle_timeout: 1,
    prepare: false,
    onnotice: () => {
      // PostgreSQL emits NOTICE for `IF EXISTS` drops; keep test output readable.
    },
  });
}
