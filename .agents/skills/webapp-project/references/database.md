# Database

PostgreSQL 16 with Drizzle ORM, migrations committed as SQL, and a data-access layer that cannot accidentally read across tenants.

## Stack

| Piece | Choice | Notes |
| --- | --- | --- |
| Server | PostgreSQL 16 (`postgres:16-alpine` in `docker-compose.yml`) | Matches production major version. |
| Driver | `postgres` (postgres.js) 4.x | Prepared statements, tagged-template SQL, no code generation. |
| ORM / query builder | `drizzle-orm` 0.45 | Typed schema in TypeScript, SQL you can read. |
| Migrations | `drizzle-kit` 0.31 | Generates plain `.sql` files committed to the repo. |
| Validation | `zod` | Every value entering a query is parsed first. |
| Connection | One pooled client per process | Imported from `src/db/index.ts` only. |

## Layout

```
src/db/
  index.ts          postgres() client + drizzle(db, { schema }) export
  schema.ts         all table definitions, index definitions, relations
  seed.ts           idempotent fixtures (pnpm db:seed)
  migrations/       generated SQL + meta/ journal (committed, never edited)
```

`drizzle.config.ts` at the project root points `drizzle-kit` at `src/db/schema.ts`, writes to `src/db/migrations`, dialect `postgresql`, and reads `DATABASE_URL` from the environment.

Only `src/db/index.ts` constructs a connection. Two pools in one process exhaust Postgres connections in serverless environments; `globalThis` caching guards against HMR creating a new pool on every reload.

## Schema conventions

| Convention | Rule | Why |
| --- | --- | --- |
| Table names | `snake_case`, plural (`organisations`, `projects`, `project_members`) | Reads like SQL, no quoting surprises. |
| Primary keys | `uuid` default `gen_random_uuid()` (or text ids for Better Auth tables) | Non-guessable ids, merge-friendly. |
| Tenant column | `organisation_id` on every tenant-owned table, `not null`, FK with `on delete cascade` | Isolation is a column, not a convention. |
| Timestamps | `created_at` / `updated_at` as `timestamp with time zone`, default `now()` | Never store local time. |
| Soft delete | `deleted_at timestamptz null` only when audit needs it | Filtering everywhere is a cost; decide once. |
| Enums | Postgres enums or `text` + `check` constraint | Typed in TS via `$type<...>()`. |
| Money | Integer minor units + currency column | Floats lose cents. |
| JSON | `jsonb` with a `$type<T>()` shape and a `zod` parse on read | Untyped JSON is a future bug. |
| Naming | All FKs `<table_singular>_id`, indexes `<table>_<columns>_idx` | Greppable, predictable in `EXPLAIN`. |

### Example table

```ts
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("projects_org_slug_idx").on(t.organisationId, t.slug),
    index("projects_org_created_idx").on(t.organisationId, t.createdAt),
  ],
);
```

Every tenant-scoped index starts with `organisation_id`: queries are always filtered by tenant first, so a leading tenant column keeps the index usable.

## Migration workflow

| Command | Effect | Use |
| --- | --- | --- |
| `pnpm db:generate` | Diffs `schema.ts` against the journal and writes `.sql` | After every schema edit. Review the SQL. |
| `pnpm db:migrate` | Applies pending migrations | Local, CI, and production deploys. |
| `pnpm db:push` | Force-syncs schema without migration files | Throwaway local databases only. |
| `pnpm db:studio` | Drizzle Studio | Inspecting rows. |
| `pnpm db:seed` | `tsx src/db/seed.ts` | Fresh local database. |
| `pnpm db:drop` | Drops the schema | Reset when migrations have drifted. |

Rules:

1. **Never edit a committed migration.** Add a new one.
2. **Never run `db:push` against a shared environment.**
3. Renames are destructive: add the new column, backfill, switch reads, then drop the old one in a *later* migration.
4. Adding a `not null` column requires a default or a backfill in the same migration.
5. Production migrations run as a deploy step **before** the new build takes traffic, and must be backwards compatible with the previous release so a rollback stays possible.

Because everything is plain SQL, the generated files are readable in review and can be applied by any Postgres client when the pipeline demands it.

## Query patterns

Reads live in `src/server/queries/*.ts`; writes in `src/server/actions/*.ts` (or `src/server/services/*.ts` when reused). Both go through Drizzle — a raw `db.execute(sql\`...\`)` is allowed only for reporting queries with a comment explaining why.

```ts
export async function listProjects(organisationId: string) {
  return db.query.projects.findMany({
    where: eq(projects.organisationId, organisationId),
    orderBy: [desc(projects.createdAt)],
    limit: 50,
  });
}
```

| Requirement | Pattern |
| --- | --- |
| Tenant-safe read | `organisationId` is the first parameter; every `where` starts with it. |
| Join with ownership | Join memberships and filter `memberships.userId` in the same `where`. |
| Pagination | Keyset (`createdAt`, `id`) instead of `offset` for large sets. |
| Counts | Separate `count(*)` query or `$count` on the query API; never `rows.length` of a limited page. |
| Atomic multi-row write | `db.transaction(async (tx) => { ... })` |
| Optimistic locking | `updatedAt` or a `version` column in the `where` clause, check `rowCount`. |
| Search | `ilike` with a trigram index, or Postgres `tsvector` when it matters. |

`import "server-only"` at the top of `src/db/index.ts` and every repository module makes an accidental client import a build error instead of a leaked `DATABASE_URL`.

## Transactions and concurrency

- Wrap multi-table invariants in `db.transaction`; a single `insert` does not need one.
- Never `await` a network call (Stripe, email) inside a transaction — it holds a connection and a lock.
- On unique-violation (`code 23505`), convert to a domain error (`{ ok: false, error: "slug_taken" }`) rather than surfacing driver text.
- Set a `statement_timeout` for the app role so a runaway query cannot pin the pool.

## Tenant isolation

| Layer | Mechanism |
| --- | --- |
| Type system | Repository signatures require `organisationId`. |
| Query builder | Every tenant-scoped query filters on it; a lint-review rule of thumb is "no `eq(projects.id, ...)` without a sibling tenant filter". |
| Database (optional, recommended for high-risk data) | Row-level security with `current_setting('app.organisation_id')` set per request in a transaction. |
| API surface | Route handlers resolve the tenant from the session, never from the request body. |

A cross-tenant read returns "not found", not "forbidden".

## Seeding

`src/db/seed.ts` is idempotent (`onConflictDoNothing` / upsert on natural keys) and creates:

| Fixture | Content |
| --- | --- |
| Users | One owner, one admin, one member, one outsider (for isolation tests). |
| Organisation | `acme` with the slug used in e2e specs. |
| Projects | A handful covering empty, populated and long-text states. |
| Billing | A free plan plus a pro plan stub. |

Seed data must never include real secrets, real emails, or anything that would be damaging if it leaked.

## Testing the database

- Unit tests mock the repository layer; they do not open a connection.
- Integration tests run against `TEST_DATABASE_URL` (`webapp_test`), created by the init script in `docker-compose.yml`.
- Each test file runs in a transaction that is rolled back, or truncates the tables it owns in `beforeEach`.
- e2e uses the same test database and asserts through the UI; see `testing.md`.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `relation ... does not exist` | Migrations not applied | `pnpm db:migrate`. |
| Migration journal mismatch | Hand-edited migrations | Restore the journal, regenerate. |
| `too many clients already` | Multiple pools | Import only `src/db/index.ts`; check HMR guard. |
| Snapshot drift after rename | `db:push` used | Reset the local DB with `db:drop` + migrate + seed. |
| Query returns other tenants' rows | Missing tenant filter | Fix the repository signature; add a regression test. |
| Timeouts on list pages | Unindexed tenant + sort | Add a composite `(organisation_id, created_at)` index. |
