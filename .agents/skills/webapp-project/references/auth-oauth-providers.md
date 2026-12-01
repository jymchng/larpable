# Auth: OAuth providers

The sixteen providers the template can enable, the env pair each one needs, the redirect URI that must be registered, and how to diagnose the failures you will actually hit.

A provider is **optional by construction**. `src/auth/providers.ts` registers a provider only when both of its variables are present; otherwise the button is not rendered and no route is registered. Adding a provider is an env change, not a code change.

## Redirect URI

Every provider uses the same pattern:

```
${BETTER_AUTH_URL}/api/auth/callback/<provider>
```

| Environment | Example |
| --- | --- |
| Local | `http://localhost:3000/api/auth/callback/google` |
| Preview | `https://pr-123.example.dev/api/auth/callback/google` |
| Production | `https://app.example.com/api/auth/callback/google` |

Register **every** origin you sign in from, or run separate OAuth apps per environment. `BETTER_AUTH_URL` must match the browser origin exactly — scheme, host, no trailing slash — or the callback binds to the wrong host and the cookie is rejected.

`<provider>` is Better Auth's provider id, lowercase: `google`, `github`, `gitlab`, `microsoft`, `apple`, `facebook`, `twitter`, `linkedin`, `discord`, `slack`, `twitch`, `reddit`, `spotify`, `notion`, `dropbox`, `atlassian`.

## Provider matrix

| Provider | Env variables | Console | Scopes requested | Notes |
| --- | --- | --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | console.cloud.google.com → APIs & Services → Credentials | `openid email profile` | Web application client; add authorised JavaScript origins too. |
| GitHub | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | github.com/settings/developers → OAuth Apps | `read:user user:email` | Private emails require the `/user/emails` scope; one callback URL per app. |
| GitLab | `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | gitlab.com/-/user_settings/applications | `read_user` | Self-hosted GitLab needs an explicit base URL in `providers.ts`. |
| Microsoft | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID` | portal.azure.com → Entra ID → App registrations | `openid email profile User.Read` | `MICROSOFT_TENANT_ID` is `common`, `organizations`, `consumers`, or a tenant id. |
| Apple | `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | developer.apple.com → Identifiers → Services ID | `name email` | Secret is an ES256 JWT you generate from the `.p8` key; it expires (max 6 months). |
| Facebook | `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET` | developers.facebook.com → My Apps | `email public_profile` | App must be in Live mode for non-testers; email can be absent. |
| Twitter / X | `TWITTER_CLIENT_ID`, `TWITTER_CLIENT_SECRET` | developer.x.com → Projects & Apps | `tweet.read users.read offline.access` | OAuth 2.0 with PKCE; must be a **confidential** client. |
| LinkedIn | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | linkedin.com/developers → Apps | `openid profile email` | "Sign In with LinkedIn using OpenID Connect" product must be added. |
| Discord | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | discord.com/developers → Applications → OAuth2 | `identify email` | Email scope must be enabled in the app's OAuth2 tab. |
| Slack | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | api.slack.com/apps → OAuth & Permissions | `openid profile email` | Requires the OpenID Connect scopes; classic bot scopes return no user email. |
| Twitch | `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | dev.twitch.tv/console/apps | `user:read:email` | Email is only returned with that scope; redirect URI must be exact. |
| Reddit | `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` | reddit.com/prefs/apps → "web app" | `identity` | Descriptive `User-Agent` required by Reddit's API rules. |
| Spotify | `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | developer.spotify.com/dashboard | `user-read-email user-read-private` | Redirect URI must be registered exactly; no wildcards. |
| Notion | `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | notion.so/my-integrations | `read_user_info` (default) | **No email** in the profile — plan for account linking by provider id. |
| Dropbox | `DROPBOX_CLIENT_ID`, `DROPBOX_CLIENT_SECRET` | dropbox.com/developers/apps | `account_info.read` | Scoped-access apps are fine; permissions are per-app. |
| Atlassian | `ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET` | developer.atlassian.com → My apps | `read:me offline_access` | `offline_access` is required to receive a refresh token. |

Scopes listed are the minimum for identity + verified email. Anything beyond that (calendar, repositories, drive) is a product decision with a privacy-policy consequence.

## Enabling a provider

1. Create the OAuth application in the provider console.
2. Register `${BETTER_AUTH_URL}/api/auth/callback/<provider>` as the redirect URI (plus preview origins).
3. Copy the client id and secret into `.env` (never `.env.example`).
4. Confirm the pair matches the variable names in `src/lib/env.ts`; an unknown name is simply ignored, a half-filled pair disables the provider.
5. Restart `pnpm dev` — env is read at boot, not per request.
6. Sign in once and verify the `account` row was created with the expected `providerId`.
7. Check that the sign-in page now shows the button and that `NEXT_PUBLIC_*` did not need to change (it does not — provider config is server-side).

Removing a provider: delete both variables, restart, and the button and route disappear. Existing `account` rows remain; users who signed in only that way can no longer authenticate, so decide about migration before removal.

## Provider-specific gotchas

| Provider | Gotcha | Mitigation |
| --- | --- | --- |
| Apple | `clientSecret` is a generated JWT, not a static string | Generate from `APPLE_PRIVATE_KEY` + `APPLE_TEAM_ID` + `APPLE_KEY_ID`, store with a refresh reminder (rotates at most every 6 months). |
| Apple | Email/name are returned **only on first consent** | Store profile data on first sign-in; request `name email` scopes explicitly. |
| Apple | Requires a verified domain and a Services ID | Configure "Sign In with Apple" on the Services ID, not the App ID. |
| Microsoft | Wrong tenant id yields `AADSTS` errors | Use `common` for multi-tenant, a tenant id for single-tenant. |
| Facebook | App in Development mode blocks non-testers | Move the app to Live or add testers. |
| Twitter / X | Public clients cannot exchange the code | Configure as confidential with a client secret. |
| LinkedIn | Missing product → `unauthorized_scope_error` | Add the OpenID Connect product to the app. |
| Slack | Minimal scopes return no email | Use `openid profile email`, and enable Sign in with Slack. |
| Reddit | Missing/misleading `User-Agent` gets throttled | Set a descriptive UA in the provider config. |
| Notion | No email in the profile | Link accounts by provider account id; do not require email match. |
| GitLab (self-hosted) | Default base URL points at gitlab.com | Set `baseUrl` explicitly. |
| Atlassian | No refresh token without `offline_access` | Include the scope from the start. |
| Google | Consent screen in "Testing" limits to test users | Publish the consent screen before launch. |
| GitHub | Stale callback URL after a domain change | Update the OAuth app, not just `BETTER_AUTH_URL`. |

## Error reference

| Symptom | Where it appears | Cause | Fix |
| --- | --- | --- | --- |
| `state_mismatch` / "state verification failed" | Callback redirect with `?error=` | Callback opened in a different browser/tab than the one that started the flow, a stale cookie, a mismatched domain, or more than one tab signing in at once | Retry in one tab; ensure `BETTER_AUTH_URL` matches the origin; check that cookies are not blocked (Safari ITP, privacy extensions) |
| `state_not_found` / missing `state` | Callback | The state cookie was dropped (third-party cookie blocking, wrong `SameSite`, http/https mismatch) | Same-origin callback, HTTPS in production, `sameSite=lax` |
| Callback **404** | Browser on `/api/auth/callback/<provider>` | Route handler missing, wrong provider id, or provider file not mounted | Confirm `src/app/api/auth/[...all]/route.ts` exports `GET`/`POST`; check the id spelling; restart the dev server |
| `redirect_uri_mismatch` | Provider's error page | Registered URI ≠ `BETTER_AUTH_URL + /api/auth/callback/<provider>` (trailing slash, http vs https, port, `www`) | Copy the URI from the error and register it verbatim |
| `invalid_client` / `invalid_client_id` | Provider's error page | Wrong or placeholder credentials, or an env var name typo | Compare with the console; restart after editing `.env` |
| `401 Unauthorized` on token exchange | Server logs | Secret mismatch, expired Apple JWT, or a rotated secret in one environment only | Regenerate the secret; redeploy |
| `access_denied` | Callback with `?error=access_denied` | User cancelled, or the app is not approved for that account (org policy, tester allow-list) | Expected for cancel; otherwise approve the app or add the tester |
| `unauthorized_scope_error` | Provider's error page | Scope not enabled for the application | Add the product/scope in the console |
| Button missing on the sign-in page | UI | Provider pair incomplete, env not loaded, or a client-side conditional | Check both variables exist; restart; confirm the page reads the server-derived enabled-provider list |
| `invalid_state` after a deploy | Callback | Secret or cookie name changed mid-flow | Retry after deploy; rotate secrets only during a maintenance window |
| `email_not_verified` / no email on the user | App validation | Provider returned no verified email (Notion, private GitHub email, Apple later sign-ins) | Request the email scope, or support account linking without email |
| Duplicate accounts for one human | Database | Two providers, or email change at the provider | Enable account linking by verified email, and document it |
| `OAuthCallback` timeout | Server logs | Outbound network restriction to the provider token endpoint | Allow egress to the provider's domains |

### Diagnosing a state mismatch

1. Reproduce in a clean browser profile with extensions disabled.
2. Confirm the start URL and the callback are on the **same origin** (no `www` mix, no http→https hop after the redirect).
3. Inspect cookies: the short-lived state cookie must be present on the callback request and `SameSite=Lax`.
4. Confirm only one auth flow is in flight (close duplicated tabs).
5. In production behind a proxy, forward `X-Forwarded-Proto` so the app knows the request is HTTPS.
6. If `BETTER_AUTH_SECRET` changed between start and callback, the state cannot be decrypted — expected; retry.

### Diagnosing a callback 404

1. `curl -i https://<host>/api/auth/callback/google` — a 404 means routing, a 400/500 means the handler ran and the provider config is the problem.
2. Verify `src/app/api/auth/[...all]/route.ts` exists and re-exports the Better Auth handler.
3. Verify the provider id in the URI matches the registered key in `providers.ts` (`twitter`, not `x`).
4. Check the deployed build actually contains the latest env (a missing pair disables the route).
5. Clear the `.next` cache and rebuild if a new route segment was added.

## Security checklist

- [ ] Redirect URIs are exact and environment-specific; no wildcards, no localhost in production.
- [ ] Client secrets live only in server env; nothing provider-related is prefixed `NEXT_PUBLIC_`.
- [ ] `state` and PKCE are enabled (Better Auth default) and never bypassed.
- [ ] `BETTER_AUTH_URL` equals the public origin, HTTPS in production.
- [ ] `trustedOrigins` lists exact origins; preview deployments are explicit, not `*`.
- [ ] Sessions are `httpOnly`, `Secure`, `SameSite=Lax`.
- [ ] Only verified emails are trusted for account linking; unverified provider emails never auto-link.
- [ ] Token refresh is handled server-side; refresh tokens are never exposed to the client.
- [ ] Apple's generated JWT has an owner and a rotation date.
- [ ] Provider scopes are the minimum needed, and the privacy policy matches them.
- [ ] A user without a verified email from a provider is guided to a safe path, not silently merged.
- [ ] Failed sign-ins are rate limited and logged without tokens or codes.
- [ ] Removing a provider is a planned migration for affected users.
- [ ] Each enabled provider has a smoke test in staging after deploy.
