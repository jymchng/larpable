# Security

Trust boundaries, the headers the app sends, how secrets are handled, and the checklist every feature must satisfy before it ships.

The default posture: **deny by default, validate on the server, and never let a browser decide who the user is.**

## Threat model

| Asset | Exposure | Primary control |
| --- | --- | --- |
| Session cookie | Browser, XSS, CSRF | httpOnly + Secure + SameSite, CSRF tokens on mutations |
| Tenant data | Cross-tenant queries, IDOR | `organisationId` scoping, membership checks, 404 on mismatch |
| Secrets (`DATABASE_URL`, provider secrets, Stripe key) | Bundle leakage, logs | Server-only modules, validated `env`, never logged |
| Webhooks | Forged events | Signature verification with raw body |
| Dependencies | Supply chain | Lockfile, Renovate, `pnpm audit`, Knip |
| User input | SQLi, XSS, SSRF | Parameterised Drizzle queries, React escaping, `zod` allow-lists |

## Response headers

Set in `next.config.ts` for **every** route (including static assets, which a proxy-only configuration would miss):

| Header | Value | Purpose |
| --- | --- | --- |
| `Content-Security-Policy` | see below | Blocks injected script and exfiltration. |
| `X-Content-Type-Options` | `nosniff` | No MIME sniffing. |
| `X-Frame-Options` | `DENY` | No framing (clickjacking). |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | No path leakage to third parties. |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Features off unless explicitly needed. |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` | HTTPS only, two years. |

### Content Security Policy

| Directive | Value | Note |
| --- | --- | --- |
| `default-src` | `'self'` | Everything is denied unless listed. |
| `script-src` | `'self' 'unsafe-inline'` (+ `'unsafe-eval'` in dev) | Next's inline bootstrap needs it until nonces are wired. |
| `style-src` | `'self' 'unsafe-inline'` | Tailwind runtime style injection. |
| `img-src` | `'self' blob: data: https:` | Avatars, uploads, provider photos. |
| `font-src` | `'self' data:` | No third-party font CDNs. |
| `connect-src` | `'self' https://api.stripe.com` (+ `ws: wss:` in dev) | Any new API must be added here explicitly. |
| `frame-ancestors` | `'none'` | Defence in depth with `X-Frame-Options`. |
| `form-action` | `'self'` | Forms cannot post off-site. |
| `base-uri` | `'self'` | No `<base>` hijacking. |
| `object-src` | `'none'` | No plugins. |
| `upgrade-insecure-requests` | production only | Force HTTPS for subresources. |

Keep CSP in **one** place. `'unsafe-inline'` for scripts is the known weakness; migrating to a nonce generated per request in `src/proxy.ts` and threaded through the app is the documented upgrade path. Until then, never add `'unsafe-inline'` to a second directive without stating why.

Adding a third-party script requires three coordinated edits: CSP `script-src`, CSP `connect-src` for its API calls, and `images.remotePatterns` in `next.config.ts` if it serves images. Reviewers should treat a bare CSP relaxation as a red flag.

## Environment and secrets

| Rule | Detail |
| --- | --- |
| One validated module | `src/lib/env.ts` (t3-env + `zod`) parses every variable at import. Missing → boot fails with a readable message. |
| Server/client split | `server:` keys are never exposed; only `NEXT_PUBLIC_*` is sent to the browser. |
| Optional providers | OAuth pairs are `optionalSecret`; a provider is enabled only when both of its values exist. |
| No fallbacks | No `process.env.X ?? "changeme"`. A default secret is a skipped check. |
| `SKIP_ENV_VALIDATION` | Test-only escape hatch (`skipValidation`). It must never be set in a deployed environment — a production build that skips validation is a production outage waiting for a typo. |
| No `process.env` elsewhere | Import `env` from `@/lib/env` so typos become type errors. |
| `.env` never committed | `.gitignore` covers `.env*`; `.env.example` documents names only. |
| Rotation | Rotating `BETTER_AUTH_SECRET` invalidates sessions — plan it as a maintenance window. |
| Logs | Never log tokens, cookies, full request bodies, or provider payloads. Log ids and outcomes. |

`NEXT_PUBLIC_*` is public by definition. A publishable Stripe key is fine; a secret key is a breach.

## Authentication and session

- Sessions are httpOnly cookies issued by Better Auth; JavaScript never reads the token.
- Session refresh happens in `src/proxy.ts`; protected segments resolve the session there and again in the layout (defence in depth, because proxy matchers drift).
- Every Server Action and route handler re-checks the session server-side. A hidden button is not authorisation.
- CSRF: mutations go through Server Actions (origin-checked) or handlers that verify the request origin; cookie-authenticated `GET` handlers never mutate.
- Session expiry and revoked sessions must fail closed: no "assume owner" fallback.
- See `auth.md` and `auth-oauth-providers.md`.

## Authorisation

| Level | Check | Where |
| --- | --- | --- |
| Authenticated | Session exists | Proxy + layout + action |
| Tenant member | Membership row for `(userId, organisationId)` | `requireMembership()` helper |
| Role | `owner` / `admin` / `member` capability check | `requireRole()` helper |
| Resource | Row belongs to the tenant | Repository `where` clause |
| Plan entitlement | Billing plan allows the action | Service layer, before the write |

Ordering matters: resolve **identity → tenant → role → resource**. Checking the resource first leaks existence, and checking the role before the tenant allows a user to probe another org's roles.

## Input validation

| Input | Control |
| --- | --- |
| Route params (`orgSlug`, ids) | `zod` schema, UUID parse, then existence check scoped to tenant. |
| Search params / filters | Whitelisted enums; unknown values fall back to a default, never to raw SQL. |
| Form payloads | Shared `zod` schema used by `react-hook-form` on the client and by the action on the server. |
| Webhook bodies | Raw body read **before** JSON parsing, signature verified, then schema-parsed. |
| File uploads | Size limit, MIME allow-list, random object key, served from a separate origin where possible. |
| Redirect targets | Relative paths only, or an allow-listed origin (open-redirect guard). |
| Outbound URLs (SSRF) | Allow-list of hosts; never fetch a user-supplied URL from the server. |

Render user content as text by default. `dangerouslySetInnerHTML` requires sanitisation (DOMPurify) and a comment naming the trusted producer.

## Database safety

- Drizzle parameterises everything; string-concatenated SQL is a review-blocking defect.
- The app role is not a superuser and owns no schema privileges it does not need.
- Row-level security is recommended for the most sensitive tables; see `database.md`.
- Error messages from Postgres are converted to domain codes before reaching a client.

## Third parties

| Integration | Control |
| --- | --- |
| Stripe | Webhook signature verified with the raw body and `STRIPE_WEBHOOK_SECRET`; idempotency keyed on the event id; secret key server-only. |
| OAuth providers | `state` and PKCE handled by Better Auth; redirect URIs exact-matched. |
| Sentry | DSN is the only client-visible value; scrub cookies and tokens in `beforeSend`. |
| Email | Links are tokenised and single-use; tokens are hashed at rest. |

## Dependency and supply chain

| Control | Implementation |
| --- | --- |
| Deterministic installs | `pnpm-lock.yaml` committed, `--frozen-lockfile` in CI. |
| Update visibility | Renovate groups + dependency dashboard; majors need approval. |
| Audit | `pnpm audit --prod` in CI; high/critical fails. |
| Unused code | `pnpm knip` — every unused dependency is attack surface. |
| Install scripts | `pnpm` blocks unapproved build scripts; approve deliberately. |
| Node/pnpm floor | `engine-strict=true` prevents untested runtimes. |

## Checklist before shipping a feature

- [ ] Every new input is parsed with `zod` on the server.
- [ ] Every query filters by tenant and the tenant came from the session, not the request.
- [ ] Every action checks the required role and returns a typed error.
- [ ] The response never returns row ids or fields the caller is not entitled to.
- [ ] New external origins are added to CSP (`connect-src` / `script-src` / `img-src`) deliberately.
- [ ] No secret in a `NEXT_PUBLIC_*` variable, a log line, or a client component.
- [ ] Webhooks verify signatures on the raw body and are idempotent.
- [ ] Errors shown to users are generic; details go to logs/Sentry.
- [ ] Rate limiting considered for auth, invite and write endpoints.
- [ ] `pnpm check` green, dependencies reviewed, `.env.example` updated for any new variable.
