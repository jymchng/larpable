# Monorepo

When a single app is enough, how to split into a pnpm workspace when it is not, and the rules that keep a workspace from turning into a tangle.

The template ships as **one application**. A monorepo is an answer to a specific problem — a second deployable, or genuinely shared code between web and mobile — not a default. Adopt it when the constraint appears, not preemptively.

## Decide first

| Signal | Single app (template as-is) | Monorepo |
| --- | --- | --- |
| One deployable, one team | Stay | Overhead with no benefit |
| A marketing site plus the app on different release cadences | Separate repos are fine | Or one workspace with two apps |
| Shared UI/domain types between web and a mobile/desktop client | Duplication drifts | Yes — a `packages/` workspace |
| A background worker writing the same tables | Copy-pasted schema drifts | Yes — shared `packages/db` |
| Only to "look organised" | No | No |

Cost of a monorepo: slower cold CI, more config surface, dependency-hoisting surprises, and a build graph you must maintain. It pays back only when code is genuinely shared.

## Target layout

```
.
  pnpm-workspace.yaml
  turbo.json                (optional task runner)
  package.json              root scripts only, no dependencies of its own
  apps/
    web/                    the template, unchanged in structure
      src/
      next.config.ts
      package.json
    worker/                 optional: jobs, webhooks replay, cron
  packages/
    db/                     schema, client factory, migrations, seed
    auth/                   Better Auth config shared by web and worker
    ui/                     design-system components + Tailwind preset
    config/                 eslint, prettier, tsconfig, tailwind base
```

`pnpm-workspace.yaml`:

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

`apps/web` keeps the exact layout described in `architecture.md`; only the import specifiers change (`@/db` → `@acme/db`).

## Package responsibilities

| Package | May depend on | Must not contain |
| --- | --- | --- |
| `apps/web` | any package | SQL, shared design primitives |
| `apps/worker` | `db`, `auth`, `config` | React, browser APIs |
| `packages/db` | `config` | React, `next/*` |
| `packages/auth` | `db`, `config` | UI components |
| `packages/ui` | `config` | Data access, `server-only` modules |
| `packages/config` | nothing | Application logic |

The dependency graph is a DAG with no cycles. A cycle means a boundary is wrong: extract the shared piece into a lower package.

## Shared database package

`packages/db` owns the schema and the migrations journal. Everything that needs data imports from it; nothing else defines tables.

```
packages/db/
  src/index.ts       createDb(connectionString) → drizzle instance
  src/schema.ts      table definitions
  src/migrations/
  drizzle.config.ts
  package.json       "exports": { ".": "./src/index.ts" }
```

Two rules:

1. The connection is **created by the caller** (`createDb(url)`), not at module scope — otherwise the worker and the web server share one pool in tests.
2. Migrations are generated from this package only. `pnpm --filter @acme/db db:generate`.

## Shared UI package

- Components take data as props; they never fetch.
- Tailwind is shared through a preset exported by `packages/config`, and `apps/web/tailwind.config.ts` merges it. Content globs include `../../packages/ui/src/**/*.tsx`, otherwise classes are purged.
- `"use client"` boundaries are declared inside the package where needed; consumers must not assume.
- Version the package by commit, not by publish, while it is internal.

## Task runner

Turborepo (or Nx) turns "run everything" into "run what changed":

```json
{
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": [".next/**", "!.next/cache/**", "dist/**"] },
    "typecheck": { "dependsOn": ["^build"] },
    "lint": {},
    "test": { "dependsOn": ["^build"] },
    "db:migrate": { "cache": false }
  }
}
```

| Rule | Reason |
| --- | --- |
| `build` depends on `^build` | Packages must be built before dependants. |
| Migrations are never cached | Side effects must run. |
| `dev` is persistent and uncached | Long-running server. |
| Outputs declared per task | Cache hits require knowing what to store. |
| Root has no `dependencies` | Root deps leak into every package resolution. |

CI becomes `pnpm turbo run lint typecheck test build --filter='...[origin/main]'`.

## Dependency management

| Concern | Practice |
| --- | --- |
| Single versions | One entry per dependency in the workspace; use `pnpm.overrides` if a transitive pin is needed. |
| Peer dependencies | `strict-peer-dependencies=false` in `.npmrc` keeps installs working while pnpm still reports conflicts. |
| Workspace protocol | Internal deps declared as `"@acme/db": "workspace:*"`. |
| Lockfile | One lockfile at the root; never per-package. |
| Renovate | Scoped to the root; grouped upgrades apply across packages at once. |
| Node version | Root `engines` + `.nvmrc`; `engine-strict=true`. |

## Migrating the template into a monorepo

1. Create `pnpm-workspace.yaml`, move the app to `apps/web` with `git mv`, keep history.
2. Add `packages/config` first (tsconfig, eslint, prettier, tailwind preset) and make `apps/web` extend it. Verify `pnpm check` still passes — do not continue until it does.
3. Extract `packages/db`: move `src/db`, `drizzle.config.ts`, and the `db:*` scripts; replace imports with `@acme/db`.
4. Extract `packages/auth` only if a second app needs sessions.
5. Extract `packages/ui` last — component extraction is the churn-heavy part.
6. Add the task runner and wire CI filters.
7. Update `.env.example`: per-app env files, shared secrets documented once.

Do this in separate commits with green CI between each step. A big-bang restructure makes a bisect impossible.

## Pitfalls

| Symptom | Cause | Fix |
| --- | --- | --- |
| Tailwind classes missing in shared UI | Content globs exclude the package | Add the package path to `content`. |
| Two React copies | A package pins its own React | `peerDependencies` + root resolution. |
| `"use client"` errors from `packages/ui` | Server-only import leaking | Split the component; keep data fetching out. |
| Extremely slow CI | Everything rebuilt | Declare `outputs`, use `--filter`. |
| Env validation fails in worker | `env.ts` assumed a Next runtime | Pass config explicitly; validate per app. |
| Migrations run twice | Task not marked uncached | `cache: false` on `db:migrate`. |
| Type errors only in CI | Stale project references | `turbo run typecheck` with `dependsOn: ["^build"]`. |

## When not to split

Stay on the template if the second app is speculative, the shared code is three utility functions (copy them), or the team is one person. Two clean copies beat one premature workspace.
