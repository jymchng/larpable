# Authentication

Sessions, route protection, tenant membership and role checks with **Better Auth** — where each piece lives and what must never be trusted.

Better Auth owns credential storage, session cookies, OAuth handshakes and email verification. The application owns authorisation: who may do what, inside which organisation.

## Pieces

| File | Responsibility |
| --- | --- |
| `src/auth/server.ts` | `betterAuth({...})` — database adapter, providers, session config, plugins. Server-only. |
| `src/auth/client.ts` | `createAuthClient()` — browser helpers (`signIn`, `signUp`, `signOut`, `useSession`). |
| `src/auth/providers.ts` | Builds the provider map from validated env; a provider exists only if both its values exist. |
| `src/app/api/auth/[...all]/route.ts` | Mounts the auth handler (`GET`/`POST`) at `/api/auth/*`. |
| `src/server/auth/session.ts` | `getSession()`, `requireSession()`, `requireMembership()`, `requireRole()`. |
| `src/proxy.ts` | Cheap cookie/route gate before rendering; refreshes the session. |

Rules: `server.ts` and the session helpers import `server-only`. The client module never imports `server.ts`.

## Data model

| Table | Purpose | Notes |
| --- | --- | --- |
| `user` | Identity | Email unique; `emailVerified` gates sensitive actions. |
| `session` | Active sessions | Token hashed, `expiresAt`, `ipAddress`, `userAgent`. |
| `account` | Credentials + OAuth links | One row per provider per user; provider secrets never stored here. |
| `verification` | Tokens for verify/reset | Single use, short TTL. |
| `organisation` | Tenant | Created during onboarding. |
| `member` | `(userId, organisationId, role)` | The authorisation table. |
| `invitation` | Pending invites | Tokenised, expiring, role-bound. |

Roles: `owner` > `admin` > `member`. A user may belong to many organisations with different roles; the role is resolved per request from the `member` row, never cached in the cookie.

## Configuration

| Setting | Value | Why |
| --- | --- | --- |
| `secret` | `env.BETTER_AUTH_SECRET` | 32+ random bytes; signs cookies and tokens. |
| `baseURL` | `env.BETTER_AUTH_URL` | Must equal the public origin exactly. |
| `trustedOrigins` | app origin (+ preview origins explicitly) | CSRF protection for server actions and callbacks. |
| `session.expiresIn` | 7 days | Balance between safety and re-login friction. |
| `session.updateAge` | 1 day | Sliding refresh without a write per request. |
| `advanced.useSecureCookies` | `true` in production | `Secure` + `SameSite=Lax` by default. |
| `emailAndPassword` | enabled, `minPasswordLength: 12`, verification required | Verification before creating a tenant. |
| `socialProviders` | from `providers.ts` | Only complete provider pairs are registered. |
| `plugins` | `organization()` (and others as needed) | Membership, invitations, active-org switching. |

Cookie flags that must not change: `httpOnly`, `secure` (prod), `sameSite=lax`, `path=/`. Changing the cookie name without a migration signs everyone out — sometimes acceptable, never accidental.

## Flows

### Email + password

1. `POST /api/auth/sign-up/email` → user row created, verification email sent.
2. User clicks the verification link (`/verify?token=...`) → `emailVerified` set.
3. First sign-in with no organisation → onboarding at `/onboarding`, which creates `organisation` + `member(role: "owner")`.
4. Redirect to `/[orgSlug]`.

### OAuth

1. `signIn.social({ provider })` → Better Auth stores `state` + PKCE verifier, redirects to the provider.
2. Provider returns to `/api/auth/callback/<provider>` with `code` + `state`.
3. Better Auth verifies `state`, exchanges the code, upserts `user` + `account`.
4. New user → onboarding; existing user → last active organisation.

Provider-specific setup, scopes and error diagnosis live in `auth-oauth-providers.md`.

### Sign-out

`signOut()` clears the cookie and deletes the `session` row server-side, so a stolen cookie stops working immediately. Sign-out must also invalidate the client session query (`queryKeys.session.current()`); otherwise the header keeps a stale avatar.

## Route protection

Three layers, each cheap-first:

| Layer | Check | Purpose |
| --- | --- | --- |
| `src/proxy.ts` | Session cookie present for protected prefixes | Avoid rendering a protected tree for anonymous traffic. |
| Layout (`(app)/layout.tsx`) | `requireSession()` | Real validation; redirect to `/sign-in?next=<path>`. |
| Action / route handler | `requireSession()` + `requireMembership()` + `requireRole()` | The only layer that may authorise a mutation. |

A proxy-only guard is not authorisation: the matcher can miss a path, and Server Actions can be invoked directly. Every mutation re-checks server-side.

Redirect targets must be validated as relative paths — an attacker-supplied `next=https://evil.example` is an open redirect.

## Authorisation helpers

```ts
export async function requireMembership(orgSlug: string) {
  const session = await requireSession();          // throws AuthError → redirect
  const membership = await findMembership(session.user.id, orgSlug);
  if (!membership) notFound();                     // 404, not 403
  return { session, membership };
}

export async function requireRole(orgSlug: string, role: Role) { /* capability check */ }
```

| Situation | Response | Reason |
| --- | --- | --- |
| No session | 302 → `/sign-in?next=…` | Recoverable |
| Session, not a member | 404 | Do not confirm the tenant exists |
| Member, insufficient role | 403 | The resource is known, the action is not allowed |
| Member, wrong tenant id in payload | 404 | Mismatch is indistinguishable from absence |

Capabilities map roles to permissions in one table (`canManageBilling`, `canInviteMembers`, `canDeleteProject`). UI visibility uses the same table, but the server check is authoritative.

## Session access

| Context | How to read the session |
| --- | --- |
| Server Component | `await getSession()` from `src/server/auth/session.ts` |
| Server Action / route handler | Same helper; never trust a user id from the request body |
| Client Component | `useSession()` from the auth client — display only, never authorisation |
| Outside a request (scripts, workers) | Call the auth API with an explicit context; do not fabricate a session |

Do not cache a session in a module-level variable; it will leak between users.

## Multi-tenancy and auth

- The active organisation comes from the URL (`/[orgSlug]/…`), and membership is checked on every request — never from a cookie alone.
- Switching organisations changes the URL; it does not mutate a shared server value.
- Invitations carry `organisationId`, `role` and `email`; accepting binds the invited email only.
- Removing a member deletes the `member` row and revokes their sessions for that organisation's scope.

## Security notes

- Passwords: hashed by Better Auth (scrypt), minimum 12 characters, breached-password check optional but recommended.
- Rate limit sign-in, sign-up, reset and invite endpoints by IP + identifier.
- Do not reveal whether an email exists ("If that address is registered, a link is on the way").
- Reset tokens are single-use and short-lived; they are hashed at rest.
- Rotate `BETTER_AUTH_SECRET` only as a maintenance action — it invalidates every session.
- Keep `trustedOrigins` tight: no wildcard previews in production.

## Testing auth

| Test | Level |
| --- | --- |
| `requireMembership` returns 404 for an outsider | Integration (real DB) |
| `requireRole` rejects `member` for `admin` action | Integration |
| Sign-in form shows the invalid-credentials message | Component (mocked client) |
| Sign-up → verify → onboarding → dashboard | e2e |
| OAuth round-trip | e2e against a mock provider, or a manual checklist per provider |

Never disable auth checks in test builds; stub the session resolver instead.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Infinite redirect loop | Layout redirects to a path inside the protected matcher | Exclude `/sign-in`, `/sign-up`, `/verify` from the proxy matcher. |
| Cookie not set behind a proxy | `BETTER_AUTH_URL` ≠ public origin | Align the value; ensure `X-Forwarded-Proto`. |
| 401 immediately after sign-in | Mismatched cookie domain or `Secure` on http | Use `http://localhost:3000` locally, https in prod. |
| Session lost on deploy | Secret changed | Rotate deliberately and accept re-login. |
| `Untrusted origin` | Missing entry in `trustedOrigins` | Add the exact origin. |
| Header shows stale user | Session query not invalidated | Invalidate `queryKeys.session.current()` on sign-in/out. |
