---
name: webapp-project
description: "Production-shaped Next.js App Router web application delivery: scaffold from the bundled template, model PostgreSQL with Drizzle ORM, add Better Auth sign-in with 16 OAuth providers and multi-tenant authorisation, build the screens with Server Components plus server actions and route handlers, then prove the result with Vitest and Playwright before shipping through GitHub Actions. Use when asked to build a web app, SaaS product or internal dashboard; to start a new Next.js 15 project instead of patching an existing one; to add sign-in, sign-up, sessions, MFA, roles, permissions, organisations or tenant isolation; to design or change a database schema, migration or seed; to add a protected API route, server action, form or admin page; to set up ESLint, Prettier, Husky, commitlint, knip or CI for a TypeScript web app; or to deploy a Next.js app to Vercel, Docker or a VPS."
---

# Building a Next.js Web Application

This skill converts a request like "build me an app where teams can do X" into a real,
runnable Next.js repository. It ships two things:

- `template/` — a complete, opinionated project: Next.js App Router, TypeScript, Tailwind,
  shadcn/ui primitives, Drizzle + PostgreSQL, Better Auth with 16 OAuth providers, Vitest,
  Playwright, ESLint, Prettier, Husky, commitlint, knip, Docker Compose and GitHub Actions.
- `references/` — the reasoning behind each layer, so decisions stay consistent as the
  project grows beyond what the template already does.

Copy the template, then extend it through the stages below. Do not redesign what the
template already settles unless the user explicitly asks for a different stack.

## Preflight — read the repository before you write anything

Every claim in this skill must be checked against the checkout in front of you. Run this
before the first edit, and again after pulling someone else's changes:

```bash
ls -1                            # repository root
ls -1 src src/app src/server src/db   # what actually exists today
sed -n 1,120p package.json       # real scripts, real versions, pinned toolchain
sed -n 1,120p .env.example       # the only environment variables you may use
cat drizzle.config.ts            # schema path, migrations directory, dialect
sed -n 1,80p next.config.ts      # headers, redirects, image and build settings
cat .github/workflows/ci.yml     # the gates CI will enforce on your branch
```

Record what you learned. If a fact is not visible in the repository — which provider the
user wants, which database is authoritative in production, whether a table is
tenant-scoped — ask instead of guessing, because those answers change the schema and the
threat model.

## Operating rules (non-negotiable)

1. **pnpm only.** `package.json` pins `packageManager: pnpm@11.15.0` and requires
   Node `>=22.12.0` and pnpm `>=11.0.0`. Never run `npm install`, `npm run`, `yarn` or
   `npx`; they rewrite lockfiles and desynchronise hooks.
2. **Never invent a command, script or path.** Every command in this document exists in
   `package.json`. If you need a new one, add it to `package.json`, run it once, and only
   then cite it.
3. **Never invent an environment variable.** `src/lib/env.ts` validates the whole surface
   at boot with `@t3-oss/env-nextjs` and Zod, so an undeclared variable is `undefined` at
   runtime. Add new variables to three places in the same change: `.env.example`, the
   `server`/`client` schema in `src/lib/env.ts`, and the `runtimeEnv` map.
4. **Secrets stay server-side.** Nothing secret gets a `NEXT_PUBLIC_` prefix, and no
   module under `src/server/`, `src/db/` or `src/lib/` may be imported from a
   `"use client"` file — those imports are the usual leak path.
5. **Tenant isolation is code, not convention.** Every tenant-scoped row carries an
   organisation/tenant column, and every read goes through the authorisation helpers in
   `src/server/auth/authorisation.ts` and the permission map in
   `src/server/auth/permissions.ts`. A query that filters on `id` alone is a bug.
6. **Schema changes ship as migrations.** Edit `src/db/schema/`, run `pnpm db:generate`,
   read the generated SQL, then `pnpm db:migrate`. Never hand-edit a database that other
   environments will not see.
7. **Behaviour changes arrive with tests.** A new branch in domain logic needs a Vitest
   case; a new user journey needs a Playwright spec in `e2e/`. A change that lowers
   coverage below the configured thresholds fails the gate.
8. **Documentation is a claim about the commit.** Write what the code does now. "Will be
   added later" belongs in an issue, not a docstring.
9. **Respect the hooks.** `pre-commit` runs `lint-staged` (ESLint with
   `--max-warnings=0` plus Prettier), `commit-msg` runs commitlint with the conventional
   config, and `pre-push` runs `pnpm typecheck` and `pnpm test`. Use `--no-verify` only
   when the user asks, and say so when you do.
10. **Keep diffs reviewable.** One stage per branch or commit series; do not mix a
    dependency bump, a schema migration and a UI redesign in one change.

## Workflow

### Stage 0 — Scaffold and baseline

```bash
cp -R <skill>/template/. ./my-app/     # or copy into an empty repository
cd my-app
cp .env.example .env.local             # fill in the values you actually have
pnpm install
docker compose up -d db                # local PostgreSQL from docker-compose.yml
pnpm db:migrate                        # apply src/db/migrations/0000_init.sql
pnpm db:seed                           # optional demo tenant and user
pnpm dev                               # http://localhost:3000
```

Exit criteria: the dev server renders the landing page, `pnpm check` passes on an
untouched checkout, and `git status` shows `.env.local` untracked. Read
`references/architecture.md` before adding the first route.

### Stage 1 — Model the domain

1. Add or edit tables under `src/db/schema/`, re-exporting from
   `src/db/schema/index.ts`.
2. `pnpm db:generate`, then read the emitted SQL in `src/db/migrations/` before applying
   it — the generator is confident, not correct.
3. `pnpm db:migrate` locally; for a disposable database `pnpm db:push` is acceptable, but
   never for a shared environment.
4. Update `src/db/seed.ts` so a fresh clone has data to click through.
5. Add indexes and unique constraints for every column you filter or join on.

Exit criteria: a fresh `pnpm db:migrate && pnpm db:seed` reproduces the schema from
scratch. Details and conventions: `references/database.md`.

### Stage 2 — Authentication, tenancy and permissions

1. Enable providers in `src/server/auth/providers.ts` and declare their credentials in
   `.env.example` and `src/lib/env.ts`; provider-by-provider steps live in
   `references/auth-oauth-providers.md`.
2. Bind the session to a tenant: organisation selection at sign-in, the tenant id added
   to the session by the auth hooks, and a guard on every tenant-scoped page, action and
   handler.
3. Express authorisation as named permissions, checked through
   `src/server/auth/authorisation.ts` rather than inline role comparisons.
4. Test the negative cases: anonymous user, wrong tenant, insufficient role.

Exit criteria: an unauthenticated request to a protected route redirects to sign-in, and a
cross-tenant request returns 404/403 instead of data. See `references/auth.md`.

### Stage 3 — Screens, data fetching and client state

1. Prefer Server Components; fetch in the server tree and pass plain data down.
2. Mutations go through server actions in `src/server/actions/` or route handlers,
   validate with Zod at the boundary, and revalidate the affected paths.
3. Client-side cache keys come from `src/lib/query-keys.ts`; never inline a query key
   string in a component.
4. Add shadcn/ui primitives through `components.json` conventions rather than ad-hoc
   components; shared wrappers live in `src/components/`.

Exit criteria: loading and error states exist for every fetch, and no client component
imports server-only modules. See `references/state-management.md`.

### Stage 4 — Integrations and webhooks

1. Put provider adapters in `src/server/` (billing lives in
   `src/server/billing/webhook.ts`) and keep route handlers thin: verify, parse, enqueue
   or delegate, respond.
2. Verify signatures against the raw body before parsing, and make handlers idempotent —
   providers retry.
3. Return 2xx only after the side effect is durable; unknown events are acknowledged, not
   crashed on.

Exit criteria: replaying the same webhook twice changes state once.

### Stage 5 — Tests

```bash
pnpm test            # Vitest, unit and integration
pnpm test:watch      # while developing
pnpm test:coverage   # thresholds enforced
pnpm test:e2e        # Playwright against a real server and database
pnpm test:e2e:ui     # debugging
```

Unit tests sit beside the code as `*.test.ts`; end-to-end journeys live in `e2e/`.
Coverage thresholds, database fixtures and flake policy: `references/testing.md`.

### Stage 6 — Quality gates

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:coverage
pnpm test:e2e
pnpm build
pnpm knip            # unused files, exports and dependencies
```

`pnpm check` runs format, lint, typecheck and coverage in one go; `pnpm check:fix`
auto-fixes what it can. Fix the cause of a failure rather than widening a threshold,
adding an ignore comment or relaxing an ESLint rule.

### Stage 7 — Ship

1. Confirm `.github/workflows/ci.yml` passes locally-equivalent commands.
2. Add the new environment variables to every deployed environment before deploying code
   that reads them — the app fails fast at boot by design.
3. Make migrations part of the release: run `pnpm db:migrate` before the new revision
   receives traffic.
4. Tag the change and record it in the project changelog.

Exit criteria: the deployment workflow is green and a smoke test of the deployed URL
works. Provider-specific guidance: `references/deployment.md`.

## Reference index

| Reference | Read it when |
|---|---|
| `references/architecture.md` | Choosing where code lives, adding a route group, or deciding between Server and Client Components. |
| `references/tooling.md` | Adding a script, changing lint/format rules, touching hooks, knip or Renovate. |
| `references/database.md` | Designing tables, indexes, migrations, seeds or query helpers with Drizzle. |
| `references/testing.md` | Deciding what to test where, writing fixtures, or fixing slow or flaky suites. |
| `references/security.md` | Adding auth surfaces, headers, CSP, uploads, validation or rate limiting. |
| `references/deployment.md` | Configuring hosting, environment parity, migrations in release or observability. |
| `references/monorepo.md` | Extracting packages or apps, or sharing configuration through pnpm workspaces. |
| `references/state-management.md` | Choosing between server state, URL state and client state, or adding caching. |
| `references/auth.md` | Changing sessions, callbacks, MFA, roles, permissions or tenant context. |
| `references/auth-oauth-providers.md` | Turning on any of the 16 OAuth providers declared in `.env.example`. |

## Quality gates

Do not report work as finished until every line below is true:

- [ ] `pnpm format:check` passes.
- [ ] `pnpm lint` passes with zero warnings (`--max-warnings=0`).
- [ ] `pnpm typecheck` passes with no `any` added to silence it.
- [ ] `pnpm test:coverage` passes at the configured thresholds, and new behaviour has tests.
- [ ] `pnpm test:e2e` passes for every journey you touched.
- [ ] `pnpm build` succeeds and the production bundle contains no server-only module.
- [ ] Schema changes have a generated migration, and `pnpm db:migrate` runs clean from scratch.
- [ ] New environment variables exist in `.env.example`, `src/lib/env.ts` and every deployed environment.
- [ ] Documentation and comments describe the code as committed.
- [ ] No secret, `.env.local`, coverage report or build artefact is staged.

## When not to use this skill

- The task is a single bug fix or a review of someone else's codebase — fix the bug in
  place; do not scaffold a template around it.
- The user asked for a different stack (SvelteKit, Remix, Django, Laravel, a static site).
  This template is Next.js-specific; using it would fight the request.
- The request is a throwaway prototype, a design mock or a code snippet — a full
  production repository is overhead.
- The work is infrastructure-only (Terraform, Kubernetes manifests) with no application
  code to change.
- Installing dependencies or running `pnpm install` is out of scope for the current
  environment: deliver the code, list the commands the user must run, and say plainly that
  the gates were not executed.
