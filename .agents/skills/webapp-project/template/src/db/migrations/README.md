# Migrations

Generated SQL lives here. The files are produced by `drizzle-kit` and are
committed, because they are the only record of how a production database got to
its current shape.

## Workflow

```bash
pnpm db:generate   # diff src/db/schema against the last snapshot -> new .sql
pnpm db:migrate    # apply pending files to DATABASE_URL
pnpm db:push       # dev-only: push the schema without writing a migration
pnpm db:studio     # browse the database
```

## Rules

- **Never edit a migration that has run anywhere else.** Add a new one; a
  rewritten file silently diverges from the databases already migrated.
- **Read the generated SQL before committing.** `drizzle-kit` will happily
  emit `DROP COLUMN` for a renamed field. Confirm renames with
  `ALTER TABLE ... RENAME COLUMN`, because the generator sees a drop plus an
  add.
- **`drizzle.config.ts` has `strict: true`,** so destructive statements prompt
  for confirmation interactively. That prompt does not exist in CI: generate
  migrations locally and let the deploy apply the committed files.
- **`casing: "snake_case"` is set in both `drizzle.config.ts` and
  `src/db/index.ts`.** If those two ever disagree, the generator thinks every
  column was renamed. Change them together or not at all.

## Why the first migration creates the auth tables

Better Auth owns `users`, `sessions`, `accounts` and `verifications`. They are
declared in `src/db/schema/auth.ts` with exactly the columns its Drizzle adapter
reads and writes, so the same migration that creates the app's own tables also
creates the authentication tables. Nothing else has to be provisioned by hand.
