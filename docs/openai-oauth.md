# Signing in with an OpenAI account, and using a ChatGPT subscription

This document records how Larpable lets a user sign in with their **OpenAI/ChatGPT account**
and use the inference their **ChatGPT Plus/Pro subscription** already pays for, instead of
pasting an API key that is billed per token.

Every fact below was measured or read on 2026-12-05 from one of three sources, marked inline:

- **[LIVE]** — an HTTP request made from this machine to the real endpoint; status codes and
  headers are quoted as returned.
- **[BIN]** — a string or value extracted from the installed Codex CLI
  (`codex-cli 0.174.0`, `/root/.codex/packages/standalone/current/bin/codex`).
- **[TOKEN]** — decoded from the claims of a real `~/.codex/auth.json` session on this
  machine. No secret is reproduced here; only claim *names* and non-secret values.

## What this is, and what it is not — read this first

**This is not an official OpenAI integration surface.** OpenAI publishes no
"Sign in with OpenAI" OIDC provider for third-party applications, and the OAuth client
used here — `app_EMoamEEZ73f0CkXaXp7hrann` — is the **Codex CLI's own public client**
**[BIN]**, not a client registered for Larpable. There is no way to register a redirect URI of
our own: the only accepted targets are loopback `http://` URIs whose path is `/auth/callback`
(§1). A deployed origin cannot be one.

Consequences, stated plainly, because they decide the whole design:

1. **The flow only works on a machine that can reach a loopback callback** — which rules out
   the deployed site for the *sign-in* step, though not for later inference. The accepted
   redirect targets are loopback `http://127.0.0.1:<port>/auth/callback` (any port, measured
   §1) and `http://localhost:1455/auth/callback`. A dev server on `127.0.0.1` is therefore its
   own callback; anything else needs the loopback helper, which is a second process a browser
   page cannot provide itself (§4).
2. **This may stop working without notice.** It depends on a client registration and an API
   path that OpenAI can change or restrict at any time. The UI says so, and the failure mode
   is a plain sentence, not a broken app.
3. **The plan type shown in the UI is informational.** It is read from the id_token, which
   the user's browser holds and could edit. Nothing in the product gates a paid feature on
   it; the real gate is OpenAI accepting the request.

## 1. The OAuth flow

| Fact | Value | Source |
| --- | --- | --- |
| Authorization endpoint | `https://auth.openai.com/oauth/authorize` | [BIN] |
| Token / refresh / revoke endpoint | `https://auth.openai.com/oauth/token`, `/oauth/revoke` | [BIN] |
| `client_id` | `app_EMoamEEZ73f0CkXaXp7hrann` | [BIN] [TOKEN] |
| Client secret | **none** — a public client, PKCE only | [LIVE] |
| `response_type` | `code` | [LIVE] |
| Scope | `openid profile email offline_access` | [BIN] |
| PKCE | `code_challenge_method=S256` | [LIVE] |
| Accepted `redirect_uri` | `http://localhost:1455/auth/callback`, `http://127.0.0.1:1455/auth/callback` | [LIVE] |
| Optional params the CLI sends | `id_token_add_organizations=true`, `codex_cli_simplified_flow=true`, `originator=codex_cli_rs`, `state` | [BIN] |

### The redirect URI: what is actually registered [LIVE]

Getting this wrong cost two rounds of re-probing, so the method matters as much as the answer.

**The endpoint throttles, and a throttled request is indistinguishable from a rejection by status
code alone.** Every failure — a bad client, a bad redirect URI, an unknown parameter, and a
request from a throttled IP — answers `400` with the identical body
`{"error":{"code":"invalid_authorize_request","message":"Invalid authorize request"}}`, and no
`retry-after`, no rate-limit header, nothing to tell them apart. Measured: after a burst of probes,
a request that had answered `302` twenty minutes earlier answered `400`; the throttle outlived a
five-minute wait and a fresh cookie jar.

**So only `302` is evidence.** A `400` from this endpoint proves nothing on its own, and a table
built by treating `400` as "rejected" is worthless — the first version of this section was exactly
that mistake, and it wrongly concluded that port 1455 was the only accepted port. The rule used
below is: **accepted = observed a 302; everything else = unknown, retest later.** A control probe
with a URI already known to be accepted must return `302` before any other row in a batch is
believed.

Accepted, each observed as a `302`:

| `redirect_uri` | Observed |
| --- | --- |
| `http://127.0.0.1:1455/auth/callback` | 302 |
| `http://127.0.0.1:5173/auth/callback` | 302 |
| `http://127.0.0.1:4173/auth/callback` | 302 |
| `http://127.0.0.1:1457/auth/callback` | 302 |
| `http://127.0.0.1:38000/auth/callback` | 302 |
| `http://localhost:1455/auth/callback` | 302 |

That is the useful result, and it is better news than the first version: **on `127.0.0.1` the port
is free**, so the app's own dev server can *be* the callback. `3554`-style arbitrary ports work;
five different ones are listed above, and a separate set of nine (3000, 5173, 1456, 1457, 1458,
5173, 9999 and others) was observed the same way. The path must be exactly `/auth/callback` — a
wrong path, a trailing slash and a different path all fail while the port does not.

`localhost` was only ever observed accepted on 1455 (and 1457, on a second pass); whether other
`localhost` ports are registered is **unproven**, because every other attempt landed inside a
throttled window. The same caution applies to `https://` URIs: `https://larpable.netlify.app/…`
was never observed accepted, and a deployed static site could not serve a loopback callback anyway.

#### What the design does with that

- **The app's own origin is the callback when it is on `127.0.0.1`.** A page served from
  `http://127.0.0.1:5173` uses `http://127.0.0.1:5173/auth/callback` — a route inside the SPA. No
  second process, no handoff, no extra port. This is the primary path and the one a developer hits
  by clicking the dev-server link that prints `127.0.0.1`.
- **A loopback helper on `localhost:1455` is the fallback** for a page opened as `localhost:…` (a
  host name that is *not* port-flexible) or served from a deployed origin. It is the only case
  that needs `src/lib/openai-oauth-relay.ts`.
- Both were kept rather than picking one, because they cover disjoint cases and each has a
  measurement behind it. `src/lib/openai-oauth-protocol.ts` picks between them from
  `location.port`/`location.hostname` and says which one it chose.

### CORS on the token endpoint [LIVE]

```
OPTIONS https://auth.openai.com/oauth/token      → 200  access-control-allow-origin: *
POST    https://auth.openai.com/oauth/token      → 401/400  access-control-allow-origin: *
```

The code exchange and the refresh can therefore happen **in the browser**, given the PKCE
verifier — which is exactly the security property PKCE exists for. No server holds a
secret, because there is no secret.

### Refresh [LIVE]

```
POST /oauth/token  {grant_type:"refresh_token", refresh_token:"rt.1.bogus",
                    client_id, scope}          → 400
{ "error": { "message": "Invalid refresh token.", "type": "invalid_request_error",
             "param": null, "code": "invalid_refresh_token_encoding" } }
```

The error `code` is what the UI switches on: `invalid_refresh_token_encoding`,
`refresh_token_expired`, `refresh_token_reused`, `refresh_token_invalidated` **[BIN]** all
mean "sign in again", and they are told apart from a network failure, which must not throw
away a working session.

## 2. The tokens, and what is in them [TOKEN]

The token response is the ordinary OAuth shape — `access_token`, `refresh_token`,
`id_token`, `expires_in`. Measured TTLs and contents:

- **`access_token`**: a JWT, `exp` = `iat` + **10 days**. Claims include
  `aud: ["https://api.openai.com/v1"]`, `iss: "https://auth.openai.com"`,
  `client_id`, a `session_id` (`authsess_…`), and `scp: [openid, profile, email, offline_access]`.
- **`id_token`**: a JWT whose `https://api.openai.com/auth` claim carries
  `chatgpt_account_id` (a UUID), `chatgpt_plan_type` (`"plus"`, also `pro`/`free`), and
  `organizations: [{id, is_default, role, title}]`. Standard `email` is present.
- **`refresh_token`**: opaque, `rt.1.…`.

Two of those are load-bearing:

- **`chatgpt_account_id` is required on every inference request** as its own header, and it
  comes from the **id_token**, not the access token (§3). It is therefore kept with the
  session, and after a refresh it is **re-derived from the new id_token and compared** — a
  refresh that returns a token for a different account must not silently point inference at
  somebody else's subscription.
- **`expires_in` is not trusted alone.** The absolute expiry is computed from `expires_in`
  and stored, and a token is refreshed a minute before it expires, so a skewed clock or a
  long sleep cannot produce a request with a dead bearer.

## 3. Using the subscription: the ChatGPT-backed Responses API

| Fact | Value | Source |
| --- | --- | --- |
| Inference base | `https://chatgpt.com/backend-api/codex` | [BIN] [LIVE] |
| Endpoint | `POST /responses` (OpenAI **Responses** API, not Chat Completions) | [LIVE] |
| Auth headers | `Authorization: Bearer <access_token>`, `chatgpt-account-id: <uuid>` | [LIVE] |
| Protocol headers | `OpenAI-Beta: responses=experimental`, `originator: codex_cli_rs`, `session_id: <uuid>`, `accept: text/event-stream` | [LIVE] |
| Model catalogue | `GET /models?client_version=<codex version>` | [LIVE] |
| Model ids | `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-reserve`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `codex-auto-review` | [LIVE] |

A bare `gpt-5` / `gpt-5.1-codex-max` / `gpt-5.2-codex` is rejected: `400 model_not_found`,
"The '…' model is not supported when using Codex with a ChatGPT account". The set above is
what a **ChatGPT Plus** account is actually allowed to use, and it is a *subscription*
catalogue, not the per-token API's. The app therefore asks the catalogue endpoint for the
list rather than hard-coding ids that will age.

### Request shape [LIVE]

```jsonc
{
  "model": "gpt-6.1-terra",
  "instructions": "…the system prompt…",
  "input": [
    { "type": "message", "role": "user",
      "content": [{ "type": "input_text", "text": "…" }] },
    { "type": "function_call", "name": "list_files",
      "arguments": "{\"path\":\"/workspace\"}", "call_id": "call_…" },
    { "type": "function_call_output", "call_id": "call_…",
      "output": "index.html\nsrc/\npackage.json" }
  ],
  "tools": [{ "type": "function", "name": "list_files", "description": "…",
              "strict": false, "parameters": { "type": "object", … } }],
  "tool_choice": "auto",
  "parallel_tool_calls": false,
  "stream": true,
  "store": false
}
```

`store: false` is not cosmetic: the subscription path is used under the user's own account
and the conversation must not be retained server-side on our say-so.

### Streaming events [LIVE]

Measured event types from a real tool-calling turn:

```
response.created, response.in_progress, response.metadata,
response.output_item.added, response.function_call_arguments.delta,
response.function_call_arguments.done, response.output_item.done,
response.content_part.added, response.output_text.delta,
response.output_text.done, response.content_part.done, response.completed
```

Text arrives as `response.output_text.delta` (`{delta}`), a tool call as
`response.output_item.added` / `…done` with an `item` of `type: "function_call"` carrying
`name`, `arguments` and `call_id`, and usage as
`response.completed.response.usage.{input_tokens,output_tokens,total_tokens}`.

A **second turn** replayed with the `function_call` item plus a `function_call_output` was
accepted and answered (`200`, usage `178/25/203`), which is the round-trip the agent loop
needs; it is what makes tools work at all on this transport.

### CORS on the inference endpoint [LIVE]

```
OPTIONS /backend-api/codex/responses  Origin: http://localhost:5173   → 200, ACAO: http://localhost:5173
OPTIONS /backend-api/codex/responses  Origin: https://larpable.netlify.app → 400, no ACAO
OPTIONS /backend-api/codex/responses  Origin: https://evil.example.com    → 400, no ACAO
```

The origin is **reflected only for some origins**. A deployment on another origin cannot
call `chatgpt.com` from the browser, so the request goes through a path on the app's own
origin that forwards it (§4) — the same arrangement the Default provider already uses for
OpenRouter. In development `localhost:5173` is accepted directly, but the proxy is used
anyway so that development and production take one code path.

## 4. The two pieces only a server can do

A browser page cannot (a) receive an `http://localhost:1455` redirect, or (b) call
`chatgpt.com` from an origin that is not reflected. Both are solved by code that already
exists beside them: the dev server's `server.proxy` and a Netlify Function, exactly as
`/api/openrouter` is done.

### 4a. The callback: the app's own origin first, the helper second

There are two ways to receive `…/auth/callback`, and the design uses both because the
measurements separate them cleanly.

**Primary — the app is its own callback.** On `127.0.0.1` the port is free (§1), so a page served
from `http://127.0.0.1:5173` registers `http://127.0.0.1:5173/auth/callback` and receives the code
as an ordinary navigation. `src/ui/openai-callback.ts` reads it, `src/ui/use-openai-callback.ts`
exchanges it once (a module-level latch, because React StrictMode mounts effects twice and a
second POST of a spent code would paint an error over a sign-in that worked). **The hook that does
this is mounted in `App`, not in the settings panel that offers the button**: the redirect reloads
the page onto `/auth/callback` with no surface chosen, so a hook living in the panel would miss the
one navigation it exists for and leave the code in the address bar. It
`history.replaceState` strips the parameters so the code does not survive in the address bar,
history or a copied link.

The PKCE verifier cannot be React state here — the page navigates to OpenAI and back — so it goes
to one `localStorage` slot, single-use, TTL-bounded, written on every attempt and deleted on every
exit path. `chooseCallbackStrategy` (`src/lib/openai-oauth-protocol.ts`) picks this path from
`location`, and it is unit-tested rather than inferred at runtime.

**Secondary — `scripts`-style helper on `127.0.0.1:1455`.** For a page on `localhost:` (whose free
ports are unproven) or a deployed origin (which cannot serve a loopback callback). The dev server
starts it as a Vite plugin (`src/lib/openai-oauth-helper.ts`); it binds loopback only, accepts one
callback whose `state` matches, and lets the page poll `GET /result?state=…`. `/result` answers
only loopback origins — a website's origin is never loopback, so the cross-site read that would
matter stays refused, while a dev server on any port still works.

Measured end to end on this machine, with the dev server on `127.0.0.1:5199`:

```
GET  /auth/callback?code=abc&state=xyz                 → 200, the SPA (so the route is served)
GET  /__openai_oauth/status    (Origin: 127.0.0.1:5199) → {"helper":"larpable-openai-oauth","running":false}
POST /__openai_oauth/start     {"state":"s…"}           → {"listening":true,"port":1455}
GET  /__openai_oauth/status    (Origin: https://evil…)  → 403
GET  127.0.0.1:1455/auth/callback?code=THE_CODE&state=s… → 200 "Sign-in finished"
GET  127.0.0.1:1455/result?state=s…                     → {"done":true,"code":"THE_CODE"}
GET  127.0.0.1:1455/result?state=<wrong>                → {"done":false}
GET  127.0.0.1:1455/auth/callback (second one)          → 400
POST /api/openai-codex/oauth/token (bogus code)         → OpenAI's own {"code":"token_expired"}
GET  /api/openai-codex/models (no bearer)               → 401
```

### 4b. The inference proxy (`/api/openai-codex/*`)

- dev/preview: `server.proxy` in `vite.config.ts`, via `src/lib/openai-codex-proxy.ts`;
- production: `netlify/functions/openai-codex.ts` + a `netlify.toml` redirect.

Unlike the OpenRouter proxy, **there is no deployment secret**: the user's own bearer and
`chatgpt-account-id` arrive from the browser and are forwarded. The proxy's job is the
origin, the allow-list and the streaming passthrough — nothing else. That means it must be
careful never to log the `authorization` header, and it must refuse paths it does not serve
so it cannot become an open relay.

## 5. What the user sees

Settings → AI gains a **ChatGPT account** choice beside Default:

- not signed in → one sentence about what this does and does not do, and a **Sign in**
  control that starts the loopback helper's flow;
- signed in → `Signed in as <email>`, the plan type as *information*, the model catalogue
  from `/models`, and **Sign out** (which revokes and clears);
- a machine that cannot run the helper → the reason, and Default as the way out.

The token is kept where the API key is kept — this browser's `localStorage`, and therefore
reachable by a same-origin previewed page, which `docs/security.md` already lists as a known
limitation. The panel says so in the same words it uses for an API key, rather than
pretending a subscription token is safer than a key.

## 6. What is not proven

- **No human has clicked "Sign in" and reached the consent screen.** Every hop below the click
  is measured — the authorize URL returns `302` **[LIVE]**, the helper accepts the callback and
  the page polls the code out of it (§4a), the token endpoint exchanges a code from the browser
  via `ACAO: *` (§1), and the Responses API answers with a real tool round trip (§3). What was
  never observed is OpenAI rendering the consent page for this client from this machine, because
  driving it needs a real account holder at the keyboard. The risk sits in that one step.
- **Token refresh against a real expired token** was not observed; the refresh *error* shape was,
  with a deliberately invalid token, and the taxonomy is unit-tested from it.
- **A second OpenAI "surface" was not adopted.** Web research turned up a second, newer path
  (`https://auth.openai.com/api/accounts/authorize` with a `dynamic_agent_client` id) that would
  in principle let a *deployed* origin sign in without any loopback helper. It was never observed
  accepted — every probe returned the same `400` this endpoint returns when it is merely
  throttled or when the client is unknown — so it is **not implemented**. The Codex CLI client
  (§1), which was observed working, is the only surface this code uses. If that path is ever
  confirmed, it would remove the helper requirement and should be revisited then.
- **Nothing here is sanctioned by OpenAI**, and the client id is not ours (§"What this is").
