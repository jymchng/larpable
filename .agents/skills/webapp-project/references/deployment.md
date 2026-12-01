# Deployment

Shipping the standalone Next.js build to a platform, running migrations safely, and knowing what to check when a release goes wrong.

`next.config.ts` sets `output: "standalone"`, so the build emits a self-contained server bundle in `.next/standalone`. That single decision makes the app portable across a container platform, a VM, or a managed Next.js host.

## Build artefact

| Output | Contains | Use |
| --- | --- | --- |
| `.next/standalone/` | Minimal `server.js` + traced `node_modules` | Copy into a runtime image. |
| `.next/static/` | Hashed client assets | Serve from CDN or copy into `standalone/.next/static`. |
| `public/` | Static files | Copy alongside `standalone/public`. |
| `src/db/migrations/` | SQL + journal | Run as a release step (not baked into the image if you prefer). |

A container image therefore needs three copies: `standalone`, `static`, `public`. Forgetting `static` yields a page with no CSS — the most common standalone mistake.

## Environment matrix

| Variable | Required | Scope | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | yes | server | `production` in prod. |
| `NEXT_PUBLIC_APP_URL` | yes | client+server | Absolute URL, https in prod. |
| `DATABASE_URL` | yes | server | Pooled connection string; `?sslmode=require` for managed Postgres. |
| `TEST_DATABASE_URL` | CI only | server | Never set in production. |
| `BETTER_AUTH_SECRET` | yes | server | 32+ random bytes; rotation signs everyone out. |
| `BETTER_AUTH_URL` | yes | server | Must equal the public origin so cookies and callbacks match. |
| `STRIPE_*` | if billing | server | Secret key, webhook secret, price ids. |
| `SENTRY_*` | recommended | server (+DSN) | `SENTRY_AUTH_TOKEN` is build-time only. |
| `GOOGLE_CLIENT_*` … | optional | server | Each provider pair enables its button. |

Every value is validated by `src/lib/env.ts` at boot: a missing required variable makes the container exit immediately instead of serving 500s. Optional providers simply stay disabled.

Two rules that break production most often:

1. `BETTER_AUTH_URL` must match the browser's origin **exactly** (scheme, host, no trailing slash), or OAuth callbacks and cookies land on the wrong host.
2. Build-time and runtime environments must agree on `NEXT_PUBLIC_*`; those values are inlined at build time and cannot be changed by restarting the container.

## Platform options

| Platform | Deploy model | Migrations | Watch out for |
| --- | --- | --- | --- |
| Vercel | Git push, zero config | Build step or release job | Serverless connection limits (use a pooler), function duration limits. |
| Docker + Fly.io / Railway / Render | Image from the standalone output | `release_command` / pre-deploy job | Region must be near the database. |
| Kubernetes | Deployment + Service + Ingress | Init container or Job | Readiness must not run migrations per replica. |
| Plain VM + systemd | `node server.js` under a supervisor | `pnpm db:migrate` in the deploy script | Reverse proxy must forward `X-Forwarded-*`. |
| Static export | Not supported | — | App has Server Components, auth, and a database. |

### Minimal Dockerfile

```dockerfile
FROM node:22-alpine AS base
RUN corepack enable

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml .npmrc ./
RUN pnpm install --frozen-lockfile

FROM base AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

FROM base AS run
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
EXPOSE 3000
CMD ["node", "server.js"]
```

Notes: `corepack enable` pins pnpm to the `packageManager` field; do not copy `.env` into the image; run as a non-root user in production.

## Release sequence

1. **Build** the artifact from a clean checkout (`pnpm install --frozen-lockfile && pnpm build`).
2. **Run migrations** (`pnpm db:migrate`) as a separate, single-instance job. Migrations are additive and backwards compatible with the previous build.
3. **Deploy** the new build. Health check: `GET /api/health` returns 200 only when the process serves and the database answers.
4. **Smoke test**: sign-in page renders, authenticated route redirects correctly, one API call succeeds.
5. **Observe** error rate and latency for 15 minutes before declaring success.

Order matters: build → migrate → deploy → verify. Deploying before migrating produces "column does not exist"; migrating and rolling back the app is safe only because migrations are backwards compatible.

## Rollback

| Scenario | Action |
| --- | --- |
| New build is broken | Redeploy the previous image/tag. Migrations already applied stay. |
| Data corruption from a bad migration | Restore from the pre-deploy snapshot; do not "fix forward" under pressure. |
| Secret leak | Rotate the secret, redeploy, revoke sessions. |
| Bad config only | Change the env var and restart — no rebuild needed unless it is `NEXT_PUBLIC_*`. |

Keep the last two image digests deployable at all times.

## Performance and caching

| Concern | Action |
| --- | --- |
| Static assets | Immutable, hashed by Next; serve from CDN with long `max-age`. |
| HTML | Depends on segment: static marketing pages cacheable, authenticated pages `no-store` via cookie access. |
| Images | `next/image` with explicit `remotePatterns`; do not disable optimisation without measuring. |
| Database | Pool size sized to instance count (total connections < Postgres max). |
| Bundle | `pnpm analyze` for regressions; keep client boundaries small. |
| Streaming | Long pages use `<Suspense>` so TTFB stays flat. |

Because headers (including CSP and HSTS) come from `next.config.ts`, they also apply to static assets — confirm after the first deploy with `curl -I`.

## Observability

| Signal | Source | Alert on |
| --- | --- | --- |
| Exceptions | Sentry (`@sentry/nextjs`) | New issue, or error rate > 1% |
| Web vitals | Sentry performance / Vercel analytics | LCP regression |
| Auth failures | Structured logs | Spike in `callback` or `state` errors |
| Webhook failures | Logs + Stripe dashboard | Non-2xx responses |
| Database | Provider metrics | Connection saturation, slow queries |
| Health | `/api/health` | Two consecutive failures |

Log JSON with request id, route, tenant id, outcome. Never log cookies, tokens, or request bodies.

## Pre-deploy checklist

- [ ] `pnpm check` green locally and in CI.
- [ ] `pnpm build` succeeds with production env values.
- [ ] All required variables present in the target environment; optional providers either complete or absent.
- [ ] `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` match the public origin exactly.
- [ ] OAuth redirect URIs registered for the production host (see `auth-oauth-providers.md`).
- [ ] Database backups enabled and a restore has been tested.
- [ ] Migrations reviewed and run as their own step.
- [ ] Stripe webhook endpoint points at production with the live secret.
- [ ] Sentry environment/release tagged; source maps uploaded.
- [ ] `/api/health` exists and is wired to the platform probe.
- [ ] Rollback target (previous image/tag) recorded in the release notes.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Container exits at start | `env.ts` validation failed | Read the log line naming the variable. |
| Unstyled pages | `.next/static` not copied | Add the copy step. |
| `Module not found: 'postgres'` at runtime | Driver bundled | Keep `serverExternalPackages: ["postgres", "stripe"]`. |
| OAuth callback 404 in prod | Wrong redirect URI or `BETTER_AUTH_URL` | Register the exact production URL. |
| Cookies not set | Mixed http/https or wrong domain | HTTPS everywhere, `Secure` cookies, matching host. |
| `too many connections` | Per-replica pools × replicas | Use a pooler, reduce pool size. |
| Stale `NEXT_PUBLIC_*` | Inlined at build | Rebuild, do not restart. |
