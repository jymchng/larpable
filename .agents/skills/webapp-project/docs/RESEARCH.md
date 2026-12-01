# webapp-project — stack research for the pinned config layer

**Generated:** 2026-11-28
**Scope:** the configuration layer under `webapp-project/template/` — `package.json`, `.npmrc`, `.env.example`,
`docker-compose.yml`, and the Next/Tailwind/ESLint/Prettier/Vitest/Playwright/Storybook/knip/Renovate config files.
**Companion data:** [`RESEARCH-SOURCES.json`](./RESEARCH-SOURCES.json) holds one machine-readable record per declared
dependency (name, declared range, role, docs URL, registry URL, notes).

This document answers the question: *what exactly is in this toolchain, which version interactions are already proven
by the registry, and which upgrades would break the build today?*

---

## 1. How this research was done (and how to re-run it)

Nothing here is copied from blog posts; every version claim comes from the registry, and every URL was fetched.

| Question | Command used |
| --- | --- |
| What is the latest published version? | `npm view <pkg> version` |
| What actually resolves from the **declared range**? | `npm view "<pkg>@<declared-range>" version` |
| Which versions does a package accept around it? | `npm view <pkg> peerDependencies` / `peerDependenciesMeta` |
| Which Node version does a package demand? | `npm view <pkg> engines` |
| Is the documentation URL real? | `curl -s -o /dev/null -L -w '%{http_code}' -A 'Mozilla/5.0' <url>` |

Findings are marked **[verified]** (registry or HTTP response) or **[inferred]** (reasoning from the committed config
files). No `pnpm install` was run for this research, so there is no lockfile evidence in this repository yet; the
resolution column below is the registry resolution of each declared range, which is what a fresh install would pick
today from an empty store.

---

## 2. Snapshot at a glance

| Layer | Choice | Declared | Registry latest (2026-11-28) |
| --- | --- | --- | --- |
| Framework | Next.js App Router | `15.5.29` (exact) | 16.4.6 |
| UI runtime | React / React DOM | `^19.3.1` → 19.3.1 | 19.3.1 |
| Language | TypeScript | `5.9.3` (exact) | 7.0.2 |
| Styling | Tailwind CSS + PostCSS | `^3.4.19` → 3.4.19 | 4.3.5 |
| Validation | zod + `@t3-oss/env-nextjs` | `^4.6.7` / `^0.13.11` | 4.6.7 |
| Data | drizzle-orm + drizzle-kit + postgres.js | `^0.45.4` / `^0.31.11` / `^4.1.1` | same |
| Server state | TanStack Query | `^5.108.4` | same |
| Auth | better-auth | `^1.7.28` | same |
| Payments | Stripe Node SDK | `^23.2.0` | same |
| Observability | `@sentry/nextjs` | `^11.20.0` | same |
| Unit tests | Vitest + jsdom + Testing Library + MSW | `^3.2.7` | 5.1.2 |
| E2E tests | Playwright | `^1.65.1` | same |
| Components | Storybook | `^10.6.9` | same |
| Lint | ESLint flat config + typescript-eslint + jsx-a11y | `^9.39.5` | 10.16.0 |
| Format | Prettier (+ Tailwind class sorting) | `^3.10.1` | same |
| Hygiene | knip, husky, lint-staged, commitlint, Renovate | see §5 | same |
| Runtime floor | Node + pnpm | `node >=22.12.0`, `pnpm >=11.0.0`, `packageManager: pnpm@11.15.0` **[verified]** | — |
| Local DB | PostgreSQL container | `postgres:16-alpine` **[verified]** (`docker-compose.yml`) | — |

Totals: **27 `dependencies` + 43 `devDependencies` = 70 declared packages**, each with an entry in
`RESEARCH-SOURCES.json`. For every one of the 70, the declared range currently resolves to exactly the version written
in `package.json` (the ranges are effectively "floor == head" because those are the newest matching releases); the
range therefore only protects against *lower* drift, not against a newer minor arriving later.

---

## 3. Runtime layer — the 27 `dependencies`

### 3.1 Application shell
- **next 15.5.29 [verified]** — the only *exact* runtime pin. `eslint-config-next` and `@next/bundle-analyzer` are
  pinned to the same literal version, because those packages reach into framework internals and must match. Next
  15.5.29 declares peers `react`/`react-dom` `^18.2 || ^19` and optional `@playwright/test ^1.51.1` — both satisfied
  by what the template declares. The registry's current latest is 16.4.6; nothing in the peer graph *forces* 15.x
  (better-auth, Storybook and Sentry all accept `^16`), so the pin is a deliberate stability decision that Renovate
  is expected to move, not a compatibility workaround.
- **react / react-dom 19.3.1 [verified]** — React 19 is the current latest, which is convenient: Radix, TanStack,
  react-hook-form, `lucide-react`, `sonner`, `next-themes` and Testing Library all accept `^19`, so there is no
  legacy-peer residue in the runtime graph.
- **server-only 0.0.1** — import-time tripwire that fails the build if a server module is pulled into a client bundle.
  It publishes no docs site; the npm page is the reference.

### 3.2 Data & persistence
- **drizzle-orm 0.45.4** — typed SQL builder; peer `postgres >=3` is satisfied by **postgres 4.1.1** (Postgres.js is
  the single driver in the stack).
- **drizzle-kit 0.31.11** — the migration/studio CLI behind `db:generate|migrate|push|drop` scripts. **[verified]** both
  drizzle versions fall inside better-auth's peer ranges (`drizzle-orm ^0.45.2 || >=1.0.0-rc.1 <2.0.0`,
  `drizzle-kit >=0.31.4 || >=1.0.0-beta.1`), which is the constraint that actually couples auth and ORM upgrades.
- **@tanstack/react-query 5.108.4** + `@tanstack/react-query-devtools` (dev) — server-state cache; defaults live in
  `src/lib/query-client.ts`, key factory in `src/lib/query-keys.ts`. Devtools must track the core version exactly.

### 3.3 Auth, billing, observability
- **better-auth 1.7.28 [verified]** — the web's most peer-sensitive runtime package here. Verified peers: `next`
  `^14 || ^15 || ^16`, `react`/`react-dom` `^18 || ^19`, `drizzle-orm` / `drizzle-kit` as above, `vitest`
  `^2 || ^3 || ^4 || ^5`. The whole declared set is in range — including vitest 3.2.7, which is why the test runner
  cannot be casually bumped *or* downgraded outside 2–5.
- **stripe 23.2.0** — server SDK; optional peer `@types/node >=20`, satisfied by 26.6.11.
- **@sentry/nextjs 11.20.0** — peer `next ^14 || ^15 || ^16`. **[verified]** `next.config.ts` does *not* wrap the config
  with `withSentryConfig`; the only conditional wrapper there is `@next/bundle-analyzer` under `ANALYZE=true`. Sentry
  is therefore wired through `src/instrumentation*.ts` (the glob listed in `knip.json`), with `SENTRY_DSN`,
  `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` in `.env.example`.

### 3.4 Validation & forms
- **zod 4.6.7** — one schema language for env (`src/lib/env.ts`), forms and API payloads.
  `@t3-oss/env-nextjs 0.13.11` peers `zod ^3.24.0 || ^4.0.0` **[verified]**, so zod 4 is the supported path.
- **react-hook-form 7.92.0** + **@hookform/resolvers 7.0.9** — resolvers peer `react-hook-form ^7.55.0` **[verified]**,
  so the pair can be upgraded independently within 7.x.

### 3.5 UI kit
Radix primitives (avatar 1.3.1, dialog 1.3.1, dropdown-menu 2.2.1, label 2.1.17, select 2.4.1, separator 1.2.0,
slot 1.5.0) + **class-variance-authority 0.7.1** + **clsx 2.1.1** + **tailwind-merge 3.7.1** + **lucide-react 1.83.0**
+ **sonner 2.0.8** + **next-themes 0.4.6**. These are the runtime half of the shadcn/ui pattern; `components.json`
declares `style: new-york`, `rsc: true`, `tailwind.config: tailwind.config.ts`, `baseColor: slate`,
`cssVariables: true` **[verified]**. `cn()` in `src/lib/utils.ts` is `clsx` + `tailwind-merge`; `@radix-ui/react-slot`
is what makes `asChild` composition possible without extra DOM nodes.

---

## 4. Toolchain layer — the 43 `devDependencies`

### 4.1 Lint & format
`eslint 9.39.5`, `@eslint/js 9.39.5`, `@eslint/eslintrc 3.3.7` (FlatCompat bridge for the still-eslintrc-style Next
preset), `eslint-config-next 15.5.29` (exact), `typescript-eslint 8.74.0`, `eslint-plugin-jsx-a11y 6.10.2`,
`eslint-config-prettier 10.1.9`, `globals 17.14.0`; formatting via `prettier 3.10.1` +
`prettier-plugin-tailwindcss 0.8.1` (peer `prettier ^3.0` **[verified]**).

### 4.2 Tests
- **vitest 3.2.7** with `environment: "jsdom"`, `globals: true`, `setupFiles: ["./tests/setup.ts"]` **[verified]**.
- **@vitest/coverage-v8 3.2.7 [verified]** — peers `vitest` **exactly 3.2.7**; this package is what really pins the
  runner (vitest's own range is `^3.2.7`).
- Coverage gate **[verified]** in `vitest.config.ts`: `lines: 81, functions: 81, branches: 81, statements: 81`.
- **jsdom 31.0.1**, **@testing-library/react 16.3.3** (peer `@testing-library/dom ^10`), **@testing-library/dom 10.4.2**
  (declared directly precisely because RTL 16 made it a peer), **@testing-library/jest-dom 8.0.0**,
  **@testing-library/user-event 14.6.13**, **msw 3.0.8** (peer `typescript >=5.9.x` **[verified]**).
- **@playwright/test 1.65.1** — `testDir: "./e2e"`, `chromium` + `mobile` (Pixel 7) projects,
  `baseURL` from `PLAYWRIGHT_BASE_URL` defaulting to `http://127.0.0.1:3000` **[verified]**.
- **vite-tsconfig-paths 6.1.1** (peer `vite *`) and **@vitejs/plugin-react 6.3.0** are the Vite-side glue — see the
  deviation in §5.3.

### 4.3 Components
`storybook`, `@storybook/nextjs`, `@storybook/addon-a11y`, `@storybook/addon-themes` — all `10.6.9` (registry latest).
`.storybook/main.ts` registers exactly those two addons and `framework: { name: "@storybook/nextjs" }` **[verified]**.
`@storybook/nextjs` peers `next ^14.1 || ^15 || ^16` **[verified]**, so the Storybook major is not the limiting factor
for a Next 16 upgrade.

### 4.4 Release & dependency hygiene
`husky 9.1.7` (hooks: `pre-commit` → `pnpm exec lint-staged`; `pre-push` → `pnpm typecheck && pnpm test`;
`commit-msg` → `pnpm exec commitlint --edit "$1"` **[verified]**), `lint-staged 17.6.3`
(`.lintstagedrc.json`: `*.{ts,tsx}` → `eslint --fix --max-warnings=0` + `prettier --write`; other text files →
`prettier --write` **[verified]**), `@commitlint/cli` + `@commitlint/config-conventional` `21.3.0`, `knip 6.49.0`
(peer-free, entry/project globs in `knip.json`, schema `https://unpkg.com/knip@6/schema.json`) and `renovate.json`
(config-as-data; Renovate itself is not a dependency).

### 4.5 Styling & build tooling
`tailwindcss 3.4.19`, `tailwindcss-animate 1.0.7` (peer `tailwindcss >=3.0.0 || insiders` **[verified]**),
`postcss 8.5.34`, `autoprefixer 10.7.1` (peer `postcss ^8.1`; ordered last in `postcss.config.mjs`),
`@next/bundle-analyzer 15.5.29` (dynamic import behind `ANALYZE === "true"` **[verified]**), `tsx 4.23.15`
(`db:seed`), `dotenv 18.0.10` (env for CLIs that run outside Next), `typescript 5.9.3` (exact), `@types/node 26.6.11`,
`@types/react 19.3.3`, `@types/react-dom 19.3.0`.

---

## 5. Verified peer-dependency constraints (the part that actually bites)

### 5.1 Constraints that hold today
| Package | Verified peer requirement | Satisfied by |
| --- | --- | --- |
| `eslint-config-next@15.5.29` | `eslint ^7.23 \|\| ^8 \|\| ^9` | eslint 9.39.5 |
| `@storybook/nextjs@10.6.9` | `next ^14.1 \|\| ^15 \|\| ^16` | next 15.5.29 |
| `@sentry/nextjs@11.20.0` | `next ^14 \|\| ^15 \|\| ^16` | next 15.5.29 |
| `better-auth@1.7.28` | `next ^14\|\|^15\|\|^16`, `drizzle-orm ^0.45.2 \|\| >=1.0.0-rc.1 <2`, `drizzle-kit >=0.31.4 \|\| >=1.0.0-beta.1`, `vitest ^2\|\|^3\|\|^4\|\|^5` | 15.5.29 / 0.45.4 / 0.31.11 / 3.2.7 |
| `@t3-oss/env-nextjs@0.13.11` | `zod ^3.24.0 \|\| ^4.0.0`, `typescript >=5.0.0` | zod 4.6.7, TS 5.9.3 |
| `typescript-eslint@8.74.0` | `eslint ^8.57 \|\| ^9 \|\| ^10`, **`typescript >=4.8.4 <6.1.0`** | eslint 9.39.5, TS 5.9.3 |
| `eslint-plugin-jsx-a11y@6.10.2` | `eslint ^3 … ^9` | eslint 9.39.5 |
| `@vitest/coverage-v8@3.2.7` | `vitest` **exactly `3.2.7`** | vitest 3.2.7 |
| `@testing-library/react@16.3.3` | `@testing-library/dom ^10` | 10.4.2 |
| `msw@3.0.8` | `typescript >=5.9.x` | TS 5.9.3 |
| `next@15.5.29` | `react`/`react-dom ^18.2 \|\| ^19`, `@playwright/test ^1.51.1` (optional) | 19.3.1, 1.65.1 |
| `@hookform/resolvers@7.0.9` | `react-hook-form ^7.55.0` | 7.92.0 |
| `prettier-plugin-tailwindcss@0.8.1` | `prettier ^3.0` | 3.10.1 |
| `tailwindcss-animate@1.0.7` | `tailwindcss >=3.0.0 \|\| insiders` | 3.4.19 |
| `stripe@23.2.0` | `@types/node >=20` (optional) | 26.6.11 |

### 5.2 Two upgrades the registry currently forbids
1. **ESLint 10.16.0 is off the table [verified].** `eslint-config-next@15.5.29` stops at `^9`, and
   `eslint-plugin-jsx-a11y@6.10.2` stops at `^9`. (Note the asymmetry: `typescript-eslint@8.74.0` *does* accept `^10`,
   so the blocker is the Next preset, not the type-aware stack.)
2. **TypeScript 7.0.2 is off the table [verified].** `typescript-eslint@8.74.0` requires `>=4.8.4 <6.1.0`, so the
   type-aware lint rules cannot parse TS 7 output today; `typescript` is therefore pinned exactly to `5.9.3`.
   A second, softer reason to stay on 5.x: `@t3-oss/env-nextjs` only asks for `>=5.0.0`, so it will not warn you.

Tailwind 4.3.5 and Vitest 5.1.2 are also *not* reachable from the declared set, though not through a hard peer error:
`tailwindcss-animate@1.0.7` accepts only the v3 line (`>=3.0.0 || insiders`) **[verified]**, and `@vitest/coverage-v8`
pins vitest by exact version. Moving to Tailwind 4 means replacing `tailwindcss-animate` (the v4 ecosystem uses
CSS-first `@theme` config, and `components.json` currently points at `tailwind.config.ts`).

### 5.3 Two peer mismatches that exist **now** (and why installs still succeed)
`.npmrc` **[verified]** deliberately sets:

```
save-exact=false
save-prefix=^
strict-peer-dependencies=false
auto-install-peers=true
engine-strict=true
node-linker=isolated
public-hoist-pattern[]=*eslint*
public-hoist-pattern[]=*prettier*
```

Because `strict-peer-dependencies=false`, the following two unsatisfied edges are warnings, not failures:

| Edge | Verified requirement | Declared | Consequence |
| --- | --- | --- | --- |
| `@vitejs/plugin-react@6.3.0` → `vite` | `^8.0.0` | vitest 3.2.7 **depends** on `vite ^5.0.0 \|\| ^6.0.0 \|\| ^7.0.0-0` | Vitest runs on its own Vite 7-line instance while the React plugin was built for Vite 8. Works today (the plugin only transforms JSX/React), but it is the first place to look if Vitest fails after a Vite/vitest bump. |
| `@testing-library/jest-dom@8.0.0` → `vitest` (optional peer) | `>=5 <6` | vitest 3.2.7 | The matcher *types* target a vitest 5 API surface; the runtime matchers still register from `tests/setup.ts`. Re-check typings/`expect.extend` behaviour when vitest moves. |

If a future change enables strict peers, `@vitejs/plugin-react` must drop to the 5.x line
(`npm view @vitejs/plugin-react@5.1.0 peerDependencies.vite` → `^4.2.0 || ^5.0.0 || ^6.0.0 || ^7.0.0` **[verified]**), or
`@testing-library/jest-dom` must be aligned with a vitest release its optional peer accepts.

### 5.4 Correction to an assumption worth recording
It is often said that "vitest 3.2.7 peers vite ^5/^6/^7". **[verified]** that is not what the registry says: those
ranges are a **regular dependency** of vitest (`dependencies.vite`), not a peer declaration. Vitest 3.2.7's actual
peers are `jsdom *`, `happy-dom *`, `@vitest/ui 3.2.7`, `@types/node ^18 || ^20 || >=22`, `@types/debug ^4.1.12`,
`@vitest/browser 3.2.7`, `@edge-runtime/vm *`. This matters when writing upgrade notes: bumping Vite is a vitest
*internal*, while bumping jsdom/happy-dom/@types/node is a peer negotiation with the project.

---

## 6. Environment contract (`src/lib/env.ts` + `.env.example`)

- One module validates **every** variable at import time via `createEnv` (`@t3-oss/env-nextjs`) with `server`,
  `client` and `runtimeEnv` blocks and `skipValidation: Boolean(process.env.SKIP_ENV_VALIDATION)` **[verified]**.
- `.env.example` groups (107 lines) **[verified]**: core (`NODE_ENV`, `NEXT_PUBLIC_APP_URL`, `DATABASE_URL`,
  `TEST_DATABASE_URL`), auth (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`), billing (`STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_ENTERPRISE`), observability (`SENTRY_DSN`,
  `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`), then a social-OAuth block that is opt-in per provider:
  Google, GitHub, GitLab, Microsoft (`*_TENANT_ID` too), Apple (`*_TEAM_ID`, `*_KEY_ID`, `*_PRIVATE_KEY`), Facebook,
  Twitter, LinkedIn, Discord, Slack, Twitch, Reddit, Spotify, Notion, Dropbox, Atlassian — each as
  `<NAME>_CLIENT_ID` / `<NAME>_CLIENT_SECRET`, ending with `SKIP_ENV_VALIDATION`.
- Practical rule for the implementation phase: a provider is only enabled when its pair is present, so
  `env.ts` must treat each OAuth pair as `.optional()` and must not require the whole block.

---

## 7. Local services

`docker-compose.yml` **[verified]** runs *only* PostgreSQL: `image: postgres:16-alpine`, `POSTGRES_DB: webapp`,
`POSTGRES_MULTIPLE_DATABASES: webapp,webapp_test`, port `5432:5432`, named volume `db-data`, a healthcheck, and
`./docker/init-test-db.sql` mounted read-only into `/docker-entrypoint-initdb.d/`. The Next.js app is intentionally
not containerised (host dev server keeps HMR/debugging simple). Consequence for tests: `TEST_DATABASE_URL` points at
`webapp_test`, so unit/route tests can hit a real Postgres instead of mocks, and `msw` covers everything HTTP.

---

## 8. Gates and hooks

`package.json` scripts **[verified]** form a single chain: `check` = `format:check` → `lint` → `typecheck` →
`test:coverage`; `check:fix` mirrors it with writers; `db:generate|migrate|push|studio|seed|drop` wraps drizzle-kit and
`tsx src/db/seed.ts`; `test:e2e` / `test:e2e:ui` run Playwright; `storybook` / `build-storybook` for the component
layer; `knip` for unused-code/dependency detection; `analyze` for the bundle treemap; `deps:check` =
`pnpm outdated --recursive`, `deps:update` = `pnpm update --recursive --latest --interactive`.

Effective gate stack:
1. `pre-commit` → `lint-staged` (`eslint --fix --max-warnings=0`, `prettier --write` on staged files only).
2. `commit-msg` → commitlint (Conventional Commits).
3. `pre-push` → `pnpm typecheck && pnpm test`.
4. CI-equivalent → `pnpm check` with the **81%** coverage floor.

Because `engine-strict=true` and `engines` requires `node >=22.12.0`, `pnpm >=11.0.0`, a contributor on an older Node
cannot even install — this is the single most common onboarding failure mode to document in the generated app.

---

## 9. Known deviations and follow-ups

1. **`@vitejs/plugin-react@^6.3.0` vs vitest's Vite 7** — unsatisfied peer edge, tolerated by `.npmrc` (§5.3).
   Either pin the plugin to 5.x (Vite ^7-compatible) or wait for a vitest line that carries Vite 8.
2. **`@testing-library/jest-dom@^8.0.0` optional peer `vitest >=5 <6`** — types/behaviour drift risk (§5.3).
3. **Next 15.5.29 despite 16.4.6 being latest** — peer graph allows 16 (Storybook 10.6.9, Sentry 11.20.0,
   better-auth 1.7.28 all accept `^16`); decide explicitly whether the generated app targets the 15.5 LTS line or
   gets upgraded by Renovate to 16.
4. **`eslint-config-next` blocks ESLint 10** and the Next preset is still eslintrc-shaped (hence `@eslint/eslintrc`
   FlatCompat). Revisit both together.
5. **TypeScript capped at 5.9 by `typescript-eslint <6.1.0`** — the TS 7 upgrade must wait for typescript-eslint.
6. **Tailwind 3 + `tailwindcss-animate`** — the Tailwind 4 migration requires swapping the animate plugin and
   converting `components.json`/`tailwind.config.ts` to the CSS-first v4 setup.
7. **`server-only`** has no docs site; keep its npm page as the reference and do not expect a version bump beyond
   `0.0.x`.

## 10. Not verified here (deliberately)

- No `pnpm install` was executed, so there is **no lockfile** and no proof that the full graph installs cleanly under
  `node-linker=isolated`; `node_modules` layout behaviour (hoisted `*eslint*` / `*prettier*`) is read from `.npmrc`,
  not observed.
- No `next build`, `vitest run`, `playwright test` or `storybook build` was run; every "works" statement above is a
  registry/peer claim, not an execution result.
- Docs reachability was probed with a browser user agent; `https://www.npmjs.com/package/<name>` pages answer `403`
  to plain `curl` (bot protection) even though they are valid for humans, which is the only non-200 in the URL set.
- 64 of 65 distinct `docs_url` values answered HTTP 200 at generation time.

---

## 11. Sources

Documentation hosts used for the per-package `docs_url` values in `RESEARCH-SOURCES.json` (all fetched 2026-11-28):

- Next.js — <https://nextjs.org/docs> (also `/docs/app/api-reference/config/eslint`, `/docs/app/guides/package-bundling`)
- React — <https://react.dev>
- Tailwind CSS — <https://tailwindcss.com/docs>
- zod — <https://zod.dev>
- Drizzle ORM / Kit — <https://orm.drizzle.team/docs/overview>, <https://orm.drizzle.team/docs/kit-overview>
- TanStack Query — <https://tanstack.com/query/latest/docs/framework/react/overview>
- Radix Primitives — <https://www.radix-ui.com/primitives/docs/overview/introduction>
- shadcn/ui (registry + `components.json` schema) — <https://ui.shadcn.com/docs>, <https://ui.shadcn.com/docs/components-json>
- Storybook — <https://storybook.js.org/docs>
- Vitest — <https://vitest.dev/guide/>
- Playwright — <https://playwright.dev/docs/intro>
- ESLint — <https://eslint.org/docs/latest/>
- Prettier — <https://prettier.io/docs/>
- knip — <https://knip.dev>
- Renovate — <https://docs.renovatebot.com>
- husky — <https://typicode.github.io/husky>
- commitlint — <https://commitlint.js.org>
- typescript-eslint — <https://typescript-eslint.io>
- TypeScript — <https://www.typescriptlang.org/docs>
- better-auth — <https://www.better-auth.com/docs>
- Sentry for Next.js — <https://docs.sentry.io/platforms/javascript/guides/nextjs/>
- T3 Env — <https://env.t3.gg/docs/nextjs>
- Testing Library — <https://testing-library.com/docs/react-testing-library/intro/>
- MSW — <https://mswjs.io/docs/>
- Stripe API — <https://docs.stripe.com/api>

Machine-readable registry resolution, peer ranges and per-package notes: **`docs/RESEARCH-SOURCES.json`**
(70 entries, one per declared dependency, `generated: 2026-11-28T15:50:22Z`).
