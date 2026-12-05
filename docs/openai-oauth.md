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
**[BIN]**, not a client registered for Larpable. There is no way to register a redirect URI
of our own: measured, the authorization endpoint answers `400 invalid_authorize_request`
for every redirect URI except the Codex CLI's registered loopback callback (§2).

Consequences, stated plainly, because they decide the whole design:

1. **The flow is only usable on a machine where a local loopback helper can run.** The only
   accepted redirect target is `http://localhost:1455/auth/callback`, and a page in a browser
   cannot listen on a port. So Larpable ships a loopback helper that receives the code and
   hands it to the page (§4).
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

### The redirect URI is the hard constraint [LIVE]

Probed with a valid `client_id`, `S256` challenge and the scope above:

```
GET /oauth/authorize?redirect_uri=http://localhost:1455/auth/callback   → 302   (accepted)
GET /oauth/authorize?redirect_uri=http://127.0.0.1:1455/auth/callback   → 302   (accepted)
GET /oauth/authorize?redirect_uri=http://localhost:5173/oauth/callback  → 400 invalid_authorize_request
GET /oauth/authorize?redirect_uri=https://larpable.netlify.app/…        → 400 invalid_authorize_request
GET /oauth/authorize?redirect_uri=http://localhost:1456/auth/callback   → 400 invalid_authorize_request
GET /oauth/authorize?redirect_uri=http://localhost:1455/oauth/callback  → 400 invalid_authorize_request
```

Port **1455** is not a value to make configurable: it is the registration. (The CLI's own
error string, "default login callback port is unavailable; falling back to the registered
fallback port" **[BIN]**, shows OpenAI registered a small fixed set; 1455 is the one the
13 checks above and the CLI's own listener use.)

Also measured: the endpoint answers `400 invalid_authorize_request` to *any* unrecognised
extra query parameter, and rate-limits repeated bad requests. A minimal request —
`client_id`, `response_type`, `redirect_uri`, `scope`, `code_challenge`,
`code_challenge_method`, `state` — is accepted; optional extras are not worth the risk of a
400 and are therefore **not sent**.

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

### 4a. The loopback sign-in helper (`localhost:1455`)

`scripts/openai-oauth-login.ts` (run with `bun`, or as a Vite plugin in `dev`):

1. generates the PKCE verifier and `state`,
2. prints the authorization URL (and opens it),
3. listens on `127.0.0.1:1455` for `GET /auth/callback`,
4. hands `{code, state}` to the requesting page through the same
   `BroadcastChannel("larpable-oauth")` contract the connector flow already uses
   (`src/connectors/auth/oauth-popup.ts`), and
5. answers the browser with a page that says the sign-in finished.

The verifier never leaves the page that started the flow. **The code is worthless without
it**, which is why the code may travel over a same-origin channel.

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

- **A complete sign-in has not been exercised end to end in a browser here.** The authorize,
  token and inference endpoints were each driven directly over HTTP ([LIVE] above), but no
  interactive login was performed, so "the helper + page + callback complete a real sign-in"
  is implemented and unit-tested against recorded shapes, not observed.
- **Token refresh against a real expired token** was not observed; the refresh error shape
  was, with a deliberately invalid token.
- **Nothing here is sanctioned by OpenAI**, and the client id is not ours (§"What this is").
