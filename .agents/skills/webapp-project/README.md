# webapp-project

A Claude Code skill for building production-shaped Next.js web applications. It ships a
complete, opinionated project template — App Router, TypeScript, Tailwind CSS, shadcn/ui,
Drizzle ORM on PostgreSQL, Better Auth with 16 OAuth providers, multi-tenant authorisation,
Vitest, Playwright, ESLint, Prettier, Husky, commitlint, knip, Docker Compose and GitHub
Actions — plus ten references that explain the reasoning behind each layer.

The skill is deliberately narrow: it builds a new application from this template, or
extends an application that already follows it. It is not a general Next.js advice manual
and it does not silently substitute another stack.

## 1. Requirements

| Requirement | Why |
|---|---|
| Claude Code (or any agent runtime that discovers `SKILL.md`) | The skill is discovered from `webapp-project/SKILL.md`; there is no runtime code to install. |
| Node.js `>=22.12.0` | Pinned in `template/package.json` under `engines`; the toolchain (Next 15, Vitest 3, ESLint 9) assumes it. |
| pnpm `>=11.0.0` (`packageManager: pnpm@11.15.0`) | The template's scripts, workspace file and hooks all call pnpm; npm and yarn rewrite the lockfile and break the hooks. |
| PostgreSQL 15+ | Provided for local development by `template/docker-compose.yml`; `DATABASE_URL` and `TEST_DATABASE_URL` point at it. |
| Docker (or a local PostgreSQL) | Optional but strongly recommended: the compose file starts the database the migrations and tests expect. |
| OAuth credentials, if sign-in with a third-party provider is required | Every provider in `.env.example` is disabled until its client id and secret are supplied. |
| Playwright browsers (`pnpm exec playwright install`) | Required only for `pnpm test:e2e`; the unit suite does not need them. |

## 2. Install

Copy the skill directory into your agent's skills location, or keep it in the repository
and point the agent at it:

```bash
# user-level skills
cp -R webapp-project ~/.claude/skills/

# or project-level, committed alongside the code
mkdir -p .claude/skills && cp -R webapp-project .claude/skills/
```

Nothing is installed for the skill itself. Dependencies for the *generated* project are
installed inside that project:

```bash
cd my-app && pnpm install
```

## 3. Invocation

```
/webapp-project build a multi-tenant invoicing app for small agencies
```

Or, without slash commands, ask in plain language — the description triggers on building a
web app, starting a Next.js project, adding authentication, OAuth, sessions, roles or
tenant isolation, changing a Drizzle schema or migration, adding a protected route or
server action, setting up Vitest/Playwright/ESLint/Husky/CI, or deploying a Next.js app.
See "When not to use this skill" in `SKILL.md` for the cases the skill declines.

## 4. Quick start (what the agent runs, and what you get)

```bash
cp -R template/. ./my-app/
cd my-app
cp .env.example .env.local
pnpm install
docker compose up -d db
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Within one session the agent should leave you with a running app, a schema that migrates
from scratch, at least one tested user journey, and a green `pnpm check`.

## 5. What it produces

The template is the deliverable. Every path below exists in `template/`; the generated
project's own `README.md` and `CONTRIBUTING.md` describe day-to-day use.

| Path | Purpose |
|---|---|
| `template/package.json` | 30 scripts, pinned `engines` (Node `>=22.12.0`, pnpm `>=11.0.0`), `packageManager: pnpm@11.15.0`, and the full dependency set. |
| `template/pnpm-workspace.yaml` | Workspace root, so the project can grow into a monorepo. |
| `template/tsconfig.json` | Strict TypeScript with the `@/*` path alias. |
| `template/next.config.ts` | Security headers, image and build configuration, bundle-analyzer hook. |
| `template/postcss.config.mjs`, `template/tailwind.config.ts` | Tailwind CSS pipeline and design tokens. |
| `template/eslint.config.mjs` | Flat ESLint config for Next.js, TypeScript, import order and testing rules. |
| `template/prettier.config.mjs`, `template/.prettierignore` | Formatting rules and ignore list. |
| `template/.npmrc`, `template/.gitignore` | pnpm behaviour pins; ignores build output, coverage, `.env*.local`. |
| `template/.env.example` | The authoritative environment surface: 55 variables including 16 OAuth providers. |
| `template/components.json` | shadcn/ui generator configuration. |
| `template/drizzle.config.ts` | Schema path, migrations directory and dialect for `drizzle-kit`. |
| `template/vitest.config.ts` | jsdom environment, shared `tests/setup.ts` and coverage thresholds. |
| `template/playwright.config.ts` | `./e2e` test directory, desktop and mobile projects, `webServer` bootstrap. |
| `template/commitlint.config.ts`, `template/.lintstagedrc.json` | Conventional commits and staged-file commands. |
| `template/.husky/pre-commit` | `lint-staged`: ESLint `--max-warnings=0` plus Prettier on staged files. |
| `template/.husky/commit-msg` | commitlint against the conventional config. |
| `template/.husky/pre-push` | `pnpm typecheck` and `pnpm test` before anything leaves the machine. |
| `template/docker-compose.yml`, `template/docker/init-test-db.sql` | Local PostgreSQL 16 service and the test-database bootstrap script. |
| `template/knip.json`, `template/renovate.json`, `template/.github/dependabot.yml` | Unused-code detection, dependency updates. |
| `template/README.md`, `template/CONTRIBUTING.md`, `template/CODE_OF_CONDUCT.md`, `template/LICENSE` | Onboarding, contribution workflow, conduct policy and licence. |
| `template/.github/workflows/ci.yml` | `quality` (format check, lint, typecheck, knip), `unit` (coverage) and `build` jobs. |
| `template/.github/workflows/deploy.yml` | Release pipeline on `v*.*.*` tags or a confirmed manual dispatch. |
| `template/.github/workflows/dependency-review.yml` | Blocks vulnerable or unlicensed dependency changes in pull requests. |
| `template/.storybook/main.ts`, `template/.storybook/preview.ts` | Storybook configuration for component work. |
| `template/sentry.server.config.ts`, `template/sentry.edge.config.ts` | Error reporting for the Node and edge runtimes. |
| `template/tests/setup.ts` | Global Vitest setup: Testing Library matchers and MSW lifecycle. |
| `template/e2e/auth.spec.ts`, `template/e2e/projects.spec.ts`, `template/e2e/tenant-isolation.spec.ts` | End-to-end journeys, including cross-tenant access attempts. |
| `template/src/app/layout.tsx`, `template/src/app/page.tsx` | Root layout (providers, fonts, metadata) and landing page. |
| `template/src/app/error.tsx`, `loading.tsx`, `not-found.tsx` | Segment-level error, loading and 404 boundaries. |
| `template/src/app/(auth)/sign-in/page.tsx`, `sign-up/page.tsx` | Sign-in and registration routes. |
| `template/src/app/(dashboard)/[orgSlug]/page.tsx` and its `projects/`, `billing/`, `settings/` sub-routes | Tenant-scoped dashboard: overview, project list and creation, billing, settings. |
| `template/src/app/api/auth/[...all]/route.ts` | Better Auth request handler. |
| `template/src/app/api/stripe/checkout/route.ts` | Checkout session creation for subscription upgrades. |
| `template/src/lib/env.ts` | Zod-validated environment schema shared by server and client. |
| `template/src/lib/query-keys.ts`, `template/src/lib/query-client.ts`, `template/src/lib/utils.ts` | Query-key factory, client provider and class-name helper. |
| `template/src/server/auth/providers.ts` | Better Auth provider registry for the 16 providers in `.env.example`. |
| `template/src/server/auth/authorisation.ts`, `permissions.ts`, `organisation-access.ts` | Named permissions, guards and tenant-scoped access checks. |
| `template/src/server/auth/session.ts`, `client.ts` | Request-scoped session helpers and the browser auth client. |
| `template/src/server/actions/projects.ts` | Server actions with Zod validation and revalidation. |
| `template/src/server/billing/webhook.ts`, `stripe.ts`, `plans.ts` | Subscription state machine, Stripe adapter and plan catalogue. |
| `template/src/db/schema/index.ts` | Schema barrel re-exported by `drizzle.config.ts` (`auth`, `organisations`, `projects`, `billing`). |
| `template/src/db/migrations/0000_init.sql` | Baseline migration: auth tables, organisations, memberships, projects, billing. |
| `template/src/db/index.ts`, `relations.ts`, `seed.ts`, `test-client.ts` | Connection, Drizzle relations, demo data and a test-database client. |
| `template/src/components/ui`, `shared`, `auth`, `layout`, `projects` | shadcn/ui primitives and the composed component groups. |
| `template/src/test/msw/handlers.ts`, `server.ts` | MSW handlers and server used by component and integration tests. |
| `template/src/types/index.ts`, `template/src/styles/globals.css` | Shared type declarations and global styles. |
| `template/src/instrumentation.ts`, `instrumentation-client.ts` | OpenTelemetry/Sentry hooks for the server and client runtimes. |

The skill itself adds `webapp-project/SKILL.md` (the workflow) and `references/`:
`architecture.md`, `tooling.md`, `database.md`, `testing.md`, `security.md`,
`deployment.md`, `monorepo.md`, `state-management.md`, `auth.md` and
`auth-oauth-providers.md`.


## 6. Capabilities

- **Scaffolding** — copy the template into an empty repository and get a project that
  builds, lints, type-checks and tests on the first commit.
- **Data modelling** — Drizzle schemas, generated migrations, seeds and indexes, with a
  review step on the emitted SQL.
- **Authentication and tenancy** — Better Auth with database sessions, 16 OAuth providers,
  organisation membership, named permissions and guards that fail closed.
- **Application surface** — Server Components by default, server actions and route
  handlers for mutations, Zod validation, shadcn/ui primitives, centralised query keys.
- **Integrations** — signature-verified, idempotent webhook handling, with billing as the
  worked example.
- **Quality** — Vitest unit and integration tests, Playwright journeys, coverage
  thresholds, ESLint with zero-warning policy, Prettier, knip, commitlint and Husky.
- **Delivery** — Docker Compose for local data, GitHub Actions for CI, deployment and
  dependency review.

## 7. Configuration

- **Environment variables** live in `template/.env.example` and are validated in
  `template/src/lib/env.ts`. Adding one variable means editing both files plus the
  `runtimeEnv` map; the README of the generated project records the same rule.
- **OAuth providers** are enabled per provider in
  `template/src/server/auth/providers.ts`; the credentials block in `.env.example`
  (`GOOGLE_*` through `ATLASSIAN_*`) is the checklist of what each one needs.
- **Local database** — `docker compose up -d db` starts PostgreSQL on port 5432 with the
  credentials baked into `DATABASE_URL`.
- **Agent behaviour** — `SKILL.md` holds the operating rules (pnpm only, no invented
  scripts or variables, migrations before manual SQL). Edit that file if your team wants
  different gates; everything else in the skill is template content.

## 8. Limitations

- The template targets Next.js 15 with the App Router. Pages Router and other frameworks
  are out of scope.
- The bundled examples assume a single PostgreSQL database. Multi-region, sharded or
  serverless-per-tenant database designs need work that this skill does not describe.
- OAuth credentials, hosting accounts and domain names cannot be provisioned by the agent;
  it wires configuration and tells you which values to supply.
- The template establishes structure and guardrails, not product features: dashboards,
  billing plans and email templates are examples to extend, not finished surfaces.
- Automated accessibility, load and penetration testing are not part of the gates.
- The migration baseline (`0000_init.sql`) is an example schema. Changing it before a
  production release is normal; changing it after one requires a new migration.

## 9. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Invalid environment variables` at boot | `src/lib/env.ts` rejected a value: a missing required variable or a malformed URL. Compare `.env.local` with `.env.example`. |
| `ECONNREFUSED 127.0.0.1:5432` | The database container is not running: `docker compose up -d db`, then `pnpm db:migrate`. |
| `relation "users" does not exist` | The baseline migration was never applied in this database: `pnpm db:migrate`. |
| `drizzle-kit: command not found` | Dependencies were installed with npm or yarn: remove `node_modules`, `pnpm install`. |
| Hooks do not run | Husky was not installed (`pnpm prepare`) or the repository was cloned without `.git`. |
| `pnpm test:e2e` cannot reach the app | Playwright starts the app through `webServer`; a busy port or a failing build leaves it unreachable. Run `pnpm build` first and read the Playwright report. |
| Coverage gate fails on unrelated files | The thresholds are global. Add tests for the changed area rather than lowering thresholds in `vitest.config.ts`. |
| OAuth callback error / `redirect_uri_mismatch` | The provider console must list exactly `${NEXT_PUBLIC_APP_URL}/api/auth/callback/<provider>`. |

## 10. Development and validation

The skill is entirely static content: Markdown documentation, configuration files and the
template project. There is no runtime code, so it works offline and needs no build step.

Validation of this revision was **structural, not runtime**. What was actually checked:

- Every file listed in section 5 exists in the repository and is non-empty.
- Every command named in `SKILL.md` and this README exists in
  `template/package.json` under `scripts`.
- Every environment variable named here appears in `template/.env.example`.
- Hook and CI descriptions match the content of `.husky/*` and
  `.github/workflows/*.yml`.

What was **not** executed in the authoring environment: `pnpm install`, `pnpm build`,
`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:coverage`, `pnpm test:e2e`, and the
GitHub Actions workflows. Those gates must be run on a machine with Node 22 and pnpm 11
before the template is trusted as a dependency baseline. Structural tests for this skill
live in `tests/test_skill_assets.py` and can be run with:

```bash
python -m pytest tests/ -q      # or: python -m unittest discover -s tests
```
