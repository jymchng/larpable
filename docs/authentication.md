# Authentication

Larpable has a real account service: a small Express app on Wasmer Edge that runs Google
sign-in, stores who signed in, and holds a per-user object store. This document says what
exists, what is deployed, how the flow works, and — most importantly — **what an operator still
has to do before anyone can actually sign in**, which today is everything to do with Google.

The app itself does not need an account to run: projects, settings and keys stay in the
browser. An account is what will gate a workspace and what will let work follow a person
instead of a tab.

- Service source: `services/auth/` (`server.js`, `src/`, `schema.sql`, `app.yaml`)
- Deployed at: <https://larpable-auth-larpable.wasmer.app>
- Wasmer dashboard: <https://wasmer.io/apps/larpable/larpable-auth>

## 1. What exists

One process with three jobs, because Edge gives an app one database and one volume, and
splitting them across apps would mean sharing a database password across app boundaries
(`services/auth/server.js` states the same reason at the top of the file):

| Job | Routes | Where the code is |
| --- | --- | --- |
| Sign-in and sessions | `GET /auth/providers`, `GET /auth/google/start`, `GET /auth/google/callback`, `POST /auth/session`, `GET /auth/me`, `POST /auth/logout` | `server.js`, `src/oauth.js`, `src/sessions.js` |
| Object storage | `GET /objects`, `GET`/`PUT`/`DELETE /objects/*` | `src/objects.js` |
| Readiness | `GET /`, `GET /health` | `server.js` |

`GET /` answers the same body as `/health` on purpose: the Edge rollout probes `/` after a
deploy and reported "deployed correctly, but fails with a non-success status code of 404"
while `/health` answered 200, so the platform's own check and ours had to be made to agree.

What the live service answers right now (measured 2026-12-05):

```bash
$ curl -s https://larpable-auth-larpable.wasmer.app/health
{"ok":true,"database":"ok","storage":"ok","google":"not configured",
 "allowedOrigins":["https://larpable.netlify.app"]}

$ curl -s https://larpable-auth-larpable.wasmer.app/auth/providers
{"providers":[{"id":"google","label":"Google","available":false},
              {"id":"github","label":"GitHub","available":false}],"configured":false}

$ curl -s -o /dev/null -w '%{http_code}\n' \
    'https://larpable-auth-larpable.wasmer.app/auth/google/start?redirect=https://larpable.netlify.app'
503
```

That is a healthy deployment with no OAuth client: database and volume both work, and
`/auth/google/start` refuses with `google_not_configured` instead of sending anyone to a
Google error page. Section 4 is how to fix that.

## 2. The three Wasmer resources

All three are declared in `services/auth/app.yaml`, so they are re-created by a deploy rather
than by hand. Below is what each is and how it was made, in the order the app needs them.

### 2.1 The managed Postgres database

```yaml
capabilities:
  database:
    engine: postgres
enableDatabase: true
```

Creating the app with the `database` capability is what provisions the database; Edge then
injects `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USERNAME` and `DB_PASSWORD` and deliberately does
**not** inject `DATABASE_URL`. `src/config.js`'s `databaseUrlFrom()` composes the URL from those
five, percent-encoding the generated password (it may contain `@`, `:`, `/` — an unencoded `@`
turns the rest of the password into a hostname and the failure looks like a network error) and
using `sslmode=require&uselibpqcompat=true`. `verify-full` cannot work here: Edge terminates
TLS with a certificate the container has no authority for, and node-postgres ≥ 8.16 reads
`sslmode=require` as verify-full unless `uselibpqcompat` opts it back into libpq semantics.

Observed with the CLI in this repo's environment:

```bash
$ wasmer app database list larpable-auth
+-------------+-----------------------------------+-------+-----+----------+
| Name        | Host                              | Port  | UI  | Password |
+-------------+-----------------------------------+-------+-----+----------+
| db_8bea1774 | psql.fr-roub1.bengt.wasmernet.com | 20184 | …   | n/a      |
+-------------+-----------------------------------+-------+-----+----------+
```

The schema is applied on every boot, by the process that serves traffic, before it listens:
`server.js` awaits `migrate(pool)` and exits if it fails. `schema.sql` is therefore all
`create … if not exists` and nothing destructive. A pre-deployment `jobs:` block cannot run
Node on Edge (`node@24` maps to `wasmer/edgejs-quickjs`, which has no npm), and a migration an
operator must remember to run is a migration that will be forgotten.

### 2.2 The object-storage volume

```yaml
volumes:
- name: data
  mount: /data
env:
  AUTH_STORAGE_DIR: /data/objects
```

The volume is created with the app. It is made into *object storage* — addressable by any S3
client — by enabling the S3 endpoint:

```bash
$ wasmer app volume enable-s3 larpable-auth
$ wasmer app volume list larpable-auth
| Name | Mount path | Used size | S3      |
| data | /data      | 4.0 KiB   | enabled |

$ wasmer app volume credentials larpable-auth --format=json
[
  {
    "app_name": "larpable-auth",
    "volume": "/data",
    "access_key": "s3ak_…",
    "secret_key": "s3sk_…",
    "endpoint": "https://ogh5i7vf7mkp.s3.wasmer.app"
  }
]
```

The bucket is the volume `data`, at that endpoint; `--format=json` is what makes the four
fields readable to a script (the default `--format=rclone` prints an rclone snippet). Rotate the
pair with `wasmer app volume rotate-secrets`. No credential from that output belongs in the
browser or in this repository: the app never uses S3 credentials at all — `src/objects.js` is
the authenticated door onto the volume, so bytes belong to the *user* and not to the volume.

S3 is what makes the store an object store rather than a directory, and it is also the way to
take a backup or move the bytes elsewhere. The volume is a single region (see limitations).

### 2.3 The app

```yaml
kind: wasmer.io/App.v0
name: larpable-auth
owner: larpable
package: .
env:
  NODE_ENV: production
  AUTH_STORAGE_DIR: /data/objects
  AUTH_PUBLIC_URL: https://larpable-auth-larpable.wasmer.app
  AUTH_ALLOWED_ORIGINS: https://larpable.netlify.app
```

Deploy, from the service directory (the `app.yaml` above is the whole configuration; `package:
.` is the directory that gets built):

```bash
cd services/auth
wasmer app deploy                      # alias: wasmer deploy
```

The deploy used for the live app names the owner and app explicitly and builds on Wasmer's
side rather than locally, which is what `scripts/enable-google-signin.sh` runs too:

```bash
cd services/auth
wasmer deploy --owner larpable --app-name larpable-auth --non-interactive --build-remote
```

Creating the app the first time:

```bash
cd services/auth
wasmer app create --name larpable-auth --owner larpable --use-local-manifest
```

`AUTH_PUBLIC_URL` must be the bare origin Google redirects back to, and the service refuses to
start if it is missing or not an origin. `AUTH_ALLOWED_ORIGINS` is a comma-separated allowlist
of the *app's* origins — the deployment(s) of this front end — and the service refuses to start
on an empty list: without it any site could ask for a sign-in and receive the token.

## 3. The flow, step by step

```
 [ app tab ]                                    [ larpable-auth ]                    [ google ]
     │                                                  │                                │
 1. press Login ──▶ location = <auth>/auth/google/start?redirect=<app origin>             │
     │                                                  │ 2. mint state, INSERT login_states
     │                                                  │    (state, app_redirect, 10 min)
     │◀──────────── 302 ────────────────────────────────┤                                │
 3.  │────────────────────────────── Google consent ────────────────────────────────────▶ │
     │◀───────────────── 302 <auth>/auth/google/callback?code=…&state=… ─────────────────┤
     │                                                  │ 4. UPDATE login_states … RETURNING
     │                                                  │    (single use, same statement)
     │                                                  │ 5. code → token, server to server
     │                                                  │ 6. userinfo: sub, email, email_verified
     │                                                  │ 7. upsert users, INSERT login_codes (60 s)
     │◀──── 302 <app>/?auth_code=<one-time code> ───────┤                                │
 8.  │ POST <auth>/auth/session { code } ──────────────▶│ UPDATE login_codes … RETURNING
     │◀──── { token, expiresAt, user } ─────────────────┤ INSERT sessions (sha256(token))
 9.  │ token → localStorage; GET <auth>/auth/me with `Authorization: Bearer …`
```

1. **Press Login.** The sidebar's account row calls `onSignIn`, which navigates the top-level
   window to `https://larpable-auth-larpable.wasmer.app/auth/google/start?redirect=<the app's origin>`.
2. **Start.** The service rejects a `redirect` that is not on its origin allowlist (`400
   redirect_not_allowed` — the check is on the parsed origin, not a string prefix, so
   `https://larpable.netlify.app.evil.test` fails), then writes a single-use `state` row good
   for 10 minutes and redirects to Google.
3. **Google.** The user picks an account and consents.
4. **Callback.** The `state` row is consumed by
   `update login_states set consumed_at = now() where … returning app_redirect` — one
   statement, so two concurrent callbacks cannot both read it. The stored redirect is
   re-checked against the allowlist, because a row written by an older deployment must not be a
   way to skip today's list.
5. **Exchange.** The authorization code is swapped for tokens server to server with the client
   secret; the id_token's `iss` and `aud` are checked (unsigned decode — it is only used for
   that cross-check, never as identity).
6. **Profile.** The profile comes from the userinfo endpoint with the access token. Anything
   other than `email_verified === true` fails closed with `403 email_unverified`.
7. **Hand-off.** The `users` row is upserted on `(provider, provider_sub)`, a one-time
   `auth_code` (60 s) is stored in `login_codes`, and the browser is redirected to the app with
   `?auth_code=…`.
8. **Swap.** The app reads the code out of its own URL, `POST`s `{ code }` to `/auth/session`,
   gets `{ token, expiresAt, user }` back, and stores the token.
9. **Verify.** `GET /auth/me` with `Authorization: Bearer <token>` returns the person; the app
   calls it on load (and on turn start) so a revoked session stops working immediately.

### Why the token arrives by a code, not in the callback URL

`/auth/google/callback` is a **top-level browser navigation**. Everything it carries lands in
the address bar, the tab's history, and the `Referer` of every request the destination page
makes — three places a session token must never be. So the callback puts a *code* there
instead: opaque, single use, valid 60 seconds, and worth nothing after one POST. The token
itself is only ever delivered in an HTTP response body the page reads with `fetch`, and the
swap is a POST so that neither an `<img src>` nor a link preview can turn the code into a token.

The code is not a session either: it is consumed by a conditional `update … returning`, so a
replayed `auth_code` (a reload, a shared URL, a history entry) finds nothing and answers
`400 code_invalid`.

### Why bearer tokens and not cookies

The app is served from its own origin (Netlify), the account service from another
(`larpable-auth-larpable.wasmer.app`). A cookie from the service would therefore be a **third-party
cookie**, blocked by default in current browsers — and the workaround, `SameSite=None`, is a
weaker setting than a header the page has to attach deliberately. So:

- `Authorization: Bearer <token>` on every authenticated request; `Access-Control-Allow-Headers:
  authorization, content-type`.
- CORS is decided per request from the same origin allowlist that gates redirects (one list,
  so the two cannot drift), with `Vary: Origin` set unconditionally so a CDN cannot serve one
  origin's response to another. `Access-Control-Allow-Origin: *` is never sent: with a wildcard,
  any page could POST a stolen code to `/auth/session` and read the token out of the response.
- No credentials mode and no cookies means CSRF is not a class of bug here — a cross-site form
  cannot attach the header.

## 4. Turning Google sign-in on

The client credentials are set as app secrets on `larpable/larpable-auth`, so `/auth/providers`
reports `"available": true` for Google. **One step is still outstanding**: the callback URI below
must be registered on the Google client. Until it is, Google answers the authorize URL with
`redirect_uri_mismatch` (measured) and no consent screen appears. Without the credentials at all,
`/auth/providers` reports `"available": false`, `/auth/google/start` answers
`503 google_not_configured`, and the app must show the row disabled with the reason rather than
sending people to an error page. The sidebar does exactly that: `AppSidebar`'s
`signInUnavailable` prop is the sentence to give it (see
[the sidebar contract](#5-the-sidebar-contract) below), and without `onSignIn` at all it falls
back to its own "not wired into this build" hint.

1. **Google Cloud Console** → *APIs & Services* → *Credentials* → **Create credentials** →
   **OAuth client ID** → application type **Web application**.
2. **Authorised redirect URIs** — add exactly:

   ```
   https://larpable-auth-larpable.wasmer.app/auth/google/callback
   ```

   No trailing slash, `https`, and no other host: the service builds this URI from
   `AUTH_PUBLIC_URL` and Google compares it as a string. An authorised *JavaScript* origin is
   not needed — the redirect is server-side.

3. **Store the pair as app secrets** (they are read at boot; a redeploy or a restart picks them
   up):

   ```bash
   wasmer app secret create --app larpable-auth GOOGLE_CLIENT_ID "<the client id>"
   wasmer app secret create --app larpable-auth GOOGLE_CLIENT_SECRET "<the client secret>"
   ```

   Both must be set together. Half a client is a typo, not a configuration: `readConfig()` in
   `src/config.js` refuses to start rather than calling it "not configured" and hiding the
   mistake behind a polite message.

   A secret is **inert until the app is redeployed** — the process reads it at boot. And a
   `GOOGLE_CLIENT_*` entry under `env:` in `app.yaml` *shadows* a secret of the same name, so
   never "fix" a missing client by putting the literal there. `scripts/enable-google-signin.sh`
   is the one command that does all of it correctly:

   ```bash
   ./scripts/enable-google-signin.sh <client-id> <client-secret>
   ```

   It refuses an `app.yaml` that shadows the secret, refuses what looks like a secret pasted
   into the id argument, re-deploys, and then verifies the running service rather than trusting
   the CLI's exit code. The steps below are what it does, for doing by hand.

4. **Verify** — the first command must now say `"available":true`, and the second must be
   `ok:true` with `"google":"configured"`:

   ```bash
   curl -s https://larpable-auth-larpable.wasmer.app/auth/providers
   # {"providers":[{"id":"google","label":"Google","available":true},…],"configured":true}

   curl -s https://larpable-auth-larpable.wasmer.app/health
   # {"ok":true,"database":"ok","storage":"ok","google":"configured",…}
   ```

5. **Smoke test the round trip** without the app: open
   `https://larpable-auth-larpable.wasmer.app/auth/google/start?redirect=https://larpable.netlify.app`
   in a browser. Consent should end at
   `https://larpable.netlify.app/?auth_code=…` — and that code should be worth a token exactly
   once. Running it twice with the same code must fail with `code_invalid`.

`AUTH_ALLOWED_ORIGINS` is what decides which app deployment may receive a sign-in. Adding a
preview deployment (a Netlify deploy preview, `localhost:5173`) means adding its origin there
and redeploying the service — a redirect to an origin that is not on the list is refused with
`400 redirect_not_allowed`, which is the correct failure and not a bug.

## 5. The sidebar contract

The sidebar is where a person starts signing in and where they see who they are, so the
component's props are the integration point (`src/ui/app-sidebar.tsx`):

| Prop | Type | What the shell passes |
| --- | --- | --- |
| `onSignIn` | `() => void` (optional) | `auth.signIn` — a full-page navigation to the service. The row is enabled only when this is present. |
| `signInUnavailable` | `string \| null` (optional) | Why sign-in cannot start right now, in the user's words — derived from `/auth/providers` and the request's outcome. A non-empty string disables the row and becomes its hint. |
| `account` | `{ name: string \| null; email: string; picture: string \| null } \| null` (optional) | `auth.user` while signed in, else `null`. This is the whole signed-in state as the row renders it: the short name (`Priya`, or the email's local part), the photo with fallback initials, `data-signed-in="true"`. |
| `onSignOut` | `() => void` (optional) | `auth.signOut`. It draws the `sidebar-sign-out` control — the row's trailing slot expanded, its own row in the collapsed rail — so signing out is one press on a desktop and on a phone. |

Both the signed-in and signed-out states keep the same `data-testid="sidebar-login"`, so a
click-through does not have to know which state it is looking at; `data-signed-in="true"` is the
distinguishing attribute. With none of these supplied the row is a disabled control that says
sign-in is not wired into this build — never a dead-looking button, and never a lie about
accounts not existing.

## 6. Planned providers

`services/auth/src/oauth.js` has a `PROVIDERS` descriptor table. Google is the only entry
today; GitHub and a password ("basic") flow are planned. Everything provider-specific lives in
that one descriptor:

| Field | What it is |
| --- | --- |
| `label` | What `/auth/providers` and the UI call it |
| `authorizeUrl`, `tokenUrl`, `userinfoUrl` | The provider's three endpoints |
| `scope` | What to ask for |
| `authorizeParams` | Extra query parameters (Google needs `access_type=online`, `prompt=select_account`) |
| `identity(profile)` | Turn the userinfo response into `{ subject, email, emailVerified, name, picture }` |

Adding an OAuth provider is therefore: one descriptor (with a strict `identity()` — a missing
`email_verified` must be *false*, not "probably fine"), one `/auth/<provider>/start` +
`/auth/<provider>/callback` pair modelled on the Google ones, a `provider` value in the
`users.provider` column (the schema already allows it; `(provider, provider_sub)` is the unique
key, so one person can hold several), and `available: true` in the `/auth/providers` list once
it is really usable. The hard parts — `state`, the code exchange, the session mint, the
one-time hand-off — are shared and already tested (`services/auth/test/flow.test.js`,
`rules.test.js`).

A password flow is a different shape (no redirect, no `state`; it needs its own rate limiting,
a password hash, and a reset path) and is not started.

## 7. Security decisions worth knowing

- **Only verified email counts.** `PROVIDERS.google.identity()` returns
  `profile.email_verified === true` and nothing else; `"true"`, `1`, absent or null all fail
  closed with `403 email_unverified`. An unverified address is not evidence of anything, and
  treating it as identity is how "sign in as someone else" bugs happen.
- **`state` is a single-use database row, consumed by a conditional UPDATE.** Not a signed
  cookie or a JWT: a cookie can be planted by the attacker's own browser, and the point of
  `state` is to prove the callback belongs to a login *this* browser started. The row is
  consumed inside the reading statement, so a replay finds nothing.
- **The session token is never stored.** `sessions.id` is `sha256(token)` in hex; the token is
  handed to the browser once and exists nowhere server-side. A database dump is a list of
  expired rows, not a set of live credentials. It also means a token cannot be recovered, only
  replaced.
- **Object keys are validated, not sanitised.** `keyProblem()`/`normaliseKey()` refuse leading
  or trailing slashes, `//`, backslashes, control characters, `.`/`..` segments and over-long
  keys, and `resolveInside()` re-checks the resolved path — the check that actually holds if the
  string rules ever drift. `../../etc/passwd` is a legal S3 key and an illegal filesystem path.
- **The origin allowlist gates both CORS and redirect targets.** One list
  (`AUTH_ALLOWED_ORIGINS`), two users of it, so a login can only come back to an app origin and
  only an app origin may read the response.
- **Provider errors do not reach the browser.** A failed token exchange is logged and reduced
  to a short reason, because a provider's error body can echo the redirect URI and, on some
  providers, part of the client secret.
- **Sign-out is idempotent** and answers `204` even for an unknown token: telling a caller that
  a token was not valid is a way to test tokens.

## 8. Known limitations

Honest list, as of 2026-12-05:

- **Google sign-in is not configured** on the live deployment (section 4). The service is
  healthy; nobody can sign in.
- **The volume is single-region.** Object bytes live on one Wasmer volume in one region, so a
  region outage takes them with it; there is no replication and no cross-region backup beyond
  what S3 access can copy by hand.
- **No token rotation on use.** A session token is fixed for its 30-day lifetime
  (`AUTH_SESSION_TTL_MS`); `sessions.js` rotates `expires_at` nowhere, so a stolen token is
  usable until it expires or is revoked. Revocation is exact (a lookup per request), but "sign
  out everywhere" is a database write someone has to trigger.
- **No email verification of its own.** The service trusts the provider's `email_verified`
  claim and never sends mail. There is no way to invite a person by email, and no way to prove
  an address without a provider that vouches for it.
- **No rate limiting on the auth endpoints yet.** `/auth/session`, `/auth/google/start` and
  `/auth/logout` accept unlimited requests. The one-time codes and 24-byte random values make
  guessing impractical, but nothing stops a flood, and `/auth/session` does one database
  lookup per request.
- **Object storage is a small, buffered door.** 256 MiB per user, 32 MiB per object, and an
  upload is buffered in memory so the quota can be checked before bytes are committed. It is
  not a general-purpose file service.
- **A *connected* MCP connector still needs its own handshake.** Signing in to Larpable proves
  who you are to Larpable; it does not authenticate you to a third-party MCP server. Those
  connections are the user's own, kept in the browser, and each one runs its own OAuth flow
  (see [`connectors.md`](connectors.md)). The account service is not an OAuth proxy for them.
- **The preview shares the app's origin**, so a previewed page can read `localStorage` —
  including the session token, exactly as it can read a provider key today. That is
  [`security.md`](security.md)'s first known limitation and the reason a preview origin is
  planned.

## 9. Running it locally

```bash
cd services/auth
bun install
DATABASE_URL=postgres://… \
AUTH_PUBLIC_URL=http://localhost:8080 \
AUTH_ALLOWED_ORIGINS=http://localhost:5173 \
GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… \
  bun run start        # node server.js
```

Without the two Google variables the service starts and reports `google: "not configured"` —
which is the state to develop the UI against.

Tests: `bun run test` (`node --test test/`). `rules.test.js` needs neither a database nor a
network. `flow.test.js` drives the whole round trip over real HTTP with only the two calls to
Google faked, and **requires `TEST_DATABASE_URL`** — it skips itself when that is unset rather
than failing on a laptop:
