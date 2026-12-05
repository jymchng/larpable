/**
 * Larpable's account service.
 *
 * One process, three jobs, because Edge gives an app one database and one volume and splitting
 * them across apps would mean sharing a database password across app boundaries:
 *
 * 1. **Sign-in** — the Google OAuth round trip, sessions, and the user rows the rest of the app
 *    identifies people by.
 * 2. **Object storage** — an authenticated door onto the app's volume (also reachable over S3),
 *    so object bytes are the user's and never the volume's credentials'.
 * 3. **Health** — a readiness probe that says which of those two is actually working.
 *
 * WHY THE TOKEN ARRIVES BY A CODE, NOT IN THE CALLBACK URL
 * -------------------------------------------------------
 * The OAuth callback is a top-level browser navigation, so anything it carries is in the URL:
 * history, `Referer`, the address bar. Putting a session token there would put a credential in
 * all three. Instead the callback stores the token server-side in a one-time `login_codes` row
 * and redirects with a 60-second code; the app swaps the code for the token over a POST whose
 * response the browser never navigates to. The window in which the URL holds anything usable is
 * one minute and one use, and what it holds is not the credential.
 *
 * WHY CORS IS NOT `*`
 * -------------------
 * A browser sends this service a token it stores itself. With `Access-Control-Allow-Origin: *`
 * any page on the internet could call `/auth/session` with a code it stole and read the token
 * out of the response. The allowlist is the six origins in `AUTH_ALLOWED_ORIGINS`, and the
 * login redirect target is checked against the *same* list — one list, so they cannot drift.
 */

import express from "express";

import {
  ConfigError,
  databaseUrlFrom,
  isAllowedRedirect,
  readConfig,
} from "./src/config.js";
import { createPool, migrate, sweep } from "./src/db.js";
import {
  GOOGLE_ISSUER,
  PROVIDERS,
  authorizeUrl,
  decodeJwtPayload,
  exchangeCode,
  fetchProfile,
  idTokenProblem,
  mintCode,
  mintState,
} from "./src/oauth.js";
import {
  deleteObject,
  getObject,
  listObjects,
  putObject,
  storageWritable,
  usage,
} from "./src/objects.js";
import {
  createSession,
  hashToken,
  mintUserId,
  resolveSession,
  revokeSession,
} from "./src/sessions.js";

/** A user's total object storage. 256 MiB: generous for a workspace, small enough to notice. */
const STORAGE_QUOTA_BYTES = 256 * 1024 * 1024;

/** A single object. 32 MiB, and the reason is in `/objects` below (it is buffered). */
const MAX_OBJECT_BYTES = 32 * 1024 * 1024;

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
function resolveDatabaseUrl(env) {
  return env.DATABASE_URL ?? env.DB_URL ?? databaseUrlFrom(env) ?? "";
}

/**
 * Build the app around an injected pool so a test can hand it a transaction or a fake, and so
 * `server.js` owns the one connection pool rather than each route minting its own.
 *
 * @param {{
 *   config: ReturnType<typeof readConfig>,
 *   pool: import("pg").Pool,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 * }} options
 */
export function createApp({ config, pool, fetchImpl = fetch }) {
  const app = express();
  app.disable("x-powered-by");
  // Edge terminates TLS in front of the app; without this `req.protocol` is `http` and the
  // redirect URIs built from it would be wrong.
  app.set("trust proxy", true);

  /**
   * CORS, decided per request from the allowlist. `Vary: Origin` is set unconditionally,
   * otherwise a CDN caches the response for one origin and serves it to another.
   */
  app.use((req, res, next) => {
    const origin = req.get("origin");
    if (typeof origin === "string" && config.allowedOrigins.includes(origin.toLowerCase())) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      // A preflight from an origin that is not on the list gets no CORS headers at all, which
      // is the browser-level refusal — 204 with them absent, not a 403 the page cannot read
      // the reason for.
      res.status(204).end();
      return;
    }
    next();
  });

  // 64 KiB is enough for the only JSON body a client sends (`{ code }`) and small enough that a
  // request cannot be used to make the service hold a large buffer. Object uploads take the
  // raw body path below, with their own bound.
  app.use(express.json({ limit: "64kb" }));

  /**
   * Bearer tokens only. No cookies: the app is served from a different origin than this
   * service, so a cookie would be a third-party cookie — blocked by default in current
   * browsers — and would need `SameSite=None`, which is a weaker setting than a header the
   * page has to attach deliberately.
   *
   * @param {import("express").Request} req
   * @returns {Promise<null | { id: string, email: string, name: string | null, picture: string | null, provider: string, token: string }>}
   */
  async function authenticate(req) {
    const header = req.get("authorization");
    if (typeof header !== "string" || !header.toLowerCase().startsWith("bearer ")) return null;
    const token = header.slice(7).trim();
    if (token === "") return null;
    const user = await resolveSession(pool, token);
    return user === null ? null : { ...user, token };
  }

  /** @returns {import("express").RequestHandler} */
  const requireUser = (handler) => async (req, res) => {
    const user = await authenticate(req);
    if (user === null) {
      res.status(401).json({ error: "not_signed_in" });
      return;
    }
    await handler(req, res, user);
  };

  // ---------------------------------------------------------------------------------------
  // Health
  // ---------------------------------------------------------------------------------------

  /**
   * `/` answers the same readiness body as `/health`.
   *
   * Measured, not assumed: the Edge rollout probes **`/`** after a deploy and reported
   * "deployed correctly, but fails with a non-success status code of 404" while `/health`
   * answered 200 — the deployment was fine and the platform could not see it. Serving both
   * costs one route and makes the platform's own check agree with ours.
   */
  const health = async (_req, res) => {
    const [database, storage] = await Promise.all([
      pool.query("select 1 as ok").then(() => "ok").catch((error) => `error: ${error.message}`),
      storageWritable(config),
    ]);
    const ok = database === "ok" && storage === true;
    res.status(ok ? 200 : 503).json({
      ok,
      database,
      storage: storage === true ? "ok" : "unwritable",
      google: config.google === null ? "not configured" : "configured",
      allowedOrigins: config.allowedOrigins,
    });
  };

  app.get("/", health);
  app.get("/health", health);

  // ---------------------------------------------------------------------------------------
  // What the client needs to draw the login button
  // ---------------------------------------------------------------------------------------

  /**
   * Which providers can actually sign someone in right now. The app asks this instead of
   * offering a button that leads to Google's error page: "not configured" is a state the UI
   * shows, not a failure the user discovers after leaving the app.
   */
  app.get("/auth/providers", (_req, res) => {
    const configured = config.google !== null;
    res.json({
      providers: [
        { id: "google", label: "Google", available: configured },
        // Listed with `available: false` rather than omitted: the UI can then show the plan
        // ("GitHub — coming soon") instead of the feature appearing from nowhere one day.
        { id: "github", label: "GitHub", available: false },
      ],
      // Kept in the response so a misconfigured deploy is diagnosable from the browser without
      // shell access. It is not a secret: it is the reason a button is disabled.
      configured,
    });
  });

  // ---------------------------------------------------------------------------------------
  // Google OAuth
  // ---------------------------------------------------------------------------------------

  app.get("/auth/google/start", async (req, res) => {
    if (config.google === null) {
      res.status(503).json({
        error: "google_not_configured",
        message:
          "Google sign-in is not configured on this deployment yet. An operator sets GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET with `wasmer app secret create`.",
      });
      return;
    }
    const target = typeof req.query.redirect === "string" ? req.query.redirect : config.allowedOrigins[0];
    if (target === undefined || !isAllowedRedirect(target, config.allowedOrigins)) {
      res.status(400).json({ error: "redirect_not_allowed", message: "That address is not one this service signs people in to." });
      return;
    }

    const state = mintState();
    await pool.query(
      `insert into login_states (state, app_redirect, provider, expires_at)
       values ($1, $2, 'google', now() + interval '10 minutes')`,
      [state, target],
    );
    res.redirect(
      302,
      authorizeUrl(
        { clientId: config.google.clientId, redirectUri: `${config.publicUrl}/auth/google/callback` },
        "google",
        state,
      ),
    );
  });

  app.get("/auth/google/callback", async (req, res) => {
    const fail = (status, reason) => {
      // The reason is shown to the person at the browser because they can act on some of
      // them ("cancelled"); the operator-facing detail is only in the log.
      console.error(`[auth] google callback refused: ${reason}`);
      const target = new URL(config.allowedOrigins[0] ?? config.publicUrl);
      target.searchParams.set("auth_error", reason);
      res.redirect(302, target.toString());
    };

    if (config.google === null) return fail(503, "not_configured");
    if (typeof req.query.error === "string") return fail(400, "cancelled");
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    if (code === "" || state === "") return fail(400, "incomplete_callback");

    // Consume the state in the same statement that reads it: `update ... returning` cannot
    // hand the same row to two concurrent callbacks, which a select-then-update can.
    const consumed = await pool.query(
      `update login_states set consumed_at = now()
       where state = $1 and consumed_at is null and expires_at > now()
       returning app_redirect`,
      [state],
    );
    const loginState = consumed.rows[0];
    if (loginState === undefined) return fail(400, "unknown_or_expired_state");
    // Re-checked even though it was checked before it was stored: a row from an older
    // deployment must not be a way to skip the current allowlist.
    if (!isAllowedRedirect(loginState.app_redirect, config.allowedOrigins)) {
      return fail(400, "redirect_not_allowed");
    }

    let identity;
    try {
      const tokens = await exchangeCode(
        PROVIDERS.google,
        {
          clientId: config.google.clientId,
          clientSecret: config.google.clientSecret,
          redirectUri: `${config.publicUrl}/auth/google/callback`,
          code,
        },
        fetchImpl,
      );
      const problem = idTokenProblem(decodeJwtPayload(tokens.idToken ?? ""), {
        clientId: config.google.clientId,
        issuer: GOOGLE_ISSUER,
      });
      if (problem !== null) return fail(400, "bad_id_token");
      const profile = await fetchProfile(PROVIDERS.google, tokens.accessToken, fetchImpl);
      identity = PROVIDERS.google.identity(profile);
    } catch (error) {
      return fail(502, `provider_${String(error instanceof Error ? error.message : error).slice(0, 80)}`);
    }

    if (identity.subject === "" || identity.email === "") return fail(400, "no_identity");
    if (!identity.emailVerified) return fail(403, "email_unverified");

    const { rows } = await pool.query(
      `insert into users (id, email, email_verified, name, picture, provider, provider_sub)
       values ($1, $2, true, $3, $4, 'google', $5)
       on conflict (provider, provider_sub) do update
         set email = excluded.email, name = excluded.name, picture = excluded.picture,
             email_verified = true, last_seen_at = now()
       returning id`,
      [mintUserId(), identity.email.toLowerCase(), identity.name, identity.picture, identity.subject],
    );
    const userId = rows[0].id;

    // The hand-off. 60 seconds, single use, and the token never leaves the server until the
    // app has proved it can read an HTTP response body.
    const exchange = mintCode();
    await pool.query(
      `insert into login_codes (code, user_id, expires_at) values ($1, $2, now() + interval '60 seconds')`,
      [exchange, userId],
    );

    const destination = new URL(loginState.app_redirect);
    destination.searchParams.set("auth_code", exchange);
    res.redirect(302, destination.toString());
  });

  /**
   * Swap a login code for a session token. POST so the code cannot be turned into a token by a
   * `<img src>` or a link preview fetching the URL.
   */
  app.post("/auth/session", async (req, res) => {
    const code = typeof req.body?.code === "string" ? req.body.code : "";
    if (code === "") {
      res.status(400).json({ error: "code_required" });
      return;
    }
    const consumed = await pool.query(
      `update login_codes set consumed_at = now()
       where code = $1 and consumed_at is null and expires_at > now()
       returning user_id`,
      [code],
    );
    const row = consumed.rows[0];
    if (row === undefined) {
      res.status(400).json({ error: "code_invalid", message: "This sign-in link has expired or was already used." });
      return;
    }
    const session = await createSession(pool, {
      userId: row.user_id,
      ttlMs: config.sessionTtlMs,
      userAgent: req.get("user-agent") ?? null,
    });
    const { rows } = await pool.query("select id, email, name, picture, provider from users where id = $1", [
      row.user_id,
    ]);
    res.json({ token: session.token, expiresAt: session.expiresAt, user: rows[0] });
  });

  /** The signed-in user, or 401. Called on every turn start, so it is one query. */
  app.get(
    "/auth/me",
    requireUser(async (_req, res, user) => {
      res.json({ user: { id: user.id, email: user.email, name: user.name, picture: user.picture, provider: user.provider } });
    }),
  );

  /**
   * Sign out. Idempotent, and answers 204 even for an unknown token: telling a caller that a
   * token was not valid is a way to test tokens.
   */
  app.post("/auth/logout", async (req, res) => {
    const header = req.get("authorization");
    const token = typeof header === "string" && header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
    if (token !== "") await revokeSession(pool, token);
    res.status(204).end();
  });

  // ---------------------------------------------------------------------------------------
  // Object storage
  // ---------------------------------------------------------------------------------------

  app.get(
    "/objects",
    requireUser(async (_req, res, user) => {
      const [objects, used] = await Promise.all([listObjects(pool, { userId: user.id }), usage(pool, { userId: user.id })]);
      res.json({ objects, usage: used, quota: STORAGE_QUOTA_BYTES });
    }),
  );

  app.get(
    "/objects/*",
    requireUser(async (req, res, user) => {
      // `req.params[0]` is the wildcard: express decodes `%2F` here, so a key with a slash in
      // it is expressible. `getObject` re-validates it — decoding is not validation.
      const key = req.params[0] ?? "";
      const object = await getObject(pool, config, { userId: user.id, key }).catch(() => null);
      if (object === null) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      res.setHeader("content-type", object.contentType);
      res.setHeader("etag", object.etag);
      res.setHeader("cache-control", "private, no-store");
      res.send(object.bytes);
    }),
  );

  app.put(
    "/objects/*",
    // Buffered rather than streamed: the quota check needs the size before the bytes are
    // committed, and a stream whose size is only known at the end is a stream that declares a
    // quota and discovers it was exceeded after writing. 32 MiB in memory for one request is
    // the trade; `MAX_OBJECT_BYTES` is what keeps it bounded.
    express.raw({ type: "*/*", limit: MAX_OBJECT_BYTES }),
    requireUser(async (req, res, user) => {
      const key = req.params[0] ?? "";
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (bytes.byteLength === 0) {
        res.status(400).json({ error: "empty_body" });
        return;
      }
      const used = await usage(pool, { userId: user.id });
      if (used.bytes + bytes.byteLength > STORAGE_QUOTA_BYTES) {
        res.status(413).json({ error: "quota_exceeded", used: used.bytes, quota: STORAGE_QUOTA_BYTES });
        return;
      }
      try {
        const stored = await putObject(pool, config, {
          userId: user.id,
          key,
          bytes,
          contentType: req.get("content-type") ?? "application/octet-stream",
        });
        res.status(201).json(stored);
      } catch (error) {
        // 400 for a bad key, 500 for a bad disk: the key problem is the caller's to fix, and
        // its message is safe to echo because it describes the *rule*, not the value.
        const message = error instanceof Error ? error.message : "could not store the object";
        const clientFault = message.includes("key") || message.includes("escapes");
        res.status(clientFault ? 400 : 500).json({ error: clientFault ? "bad_key" : "storage_error", message });
      }
    }),
  );

  app.delete(
    "/objects/*",
    requireUser(async (req, res, user) => {
      const removed = await deleteObject(pool, config, { userId: user.id, key: req.params[0] ?? "" }).catch(() => false);
      res.status(removed ? 204 : 404).end();
    }),
  );

  // An unhandled route on this service is a client bug, and answering JSON keeps the app's
  // error handling from trying to parse an HTML page.
  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  // Express 4 needs the four-argument signature to see this as error middleware.
  // eslint-disable-next-line no-unused-vars
  app.use((error, _req, res, _next) => {
    console.error(`[auth] unhandled: ${error?.stack ?? error}`);
    const status = typeof error?.status === "number" ? error.status : 500;
    res.status(status).json({ error: "internal", message: status === 413 ? "The request body is too large." : undefined });
  });

  return app;
}

// -----------------------------------------------------------------------------------------
// Boot
// -----------------------------------------------------------------------------------------

/** Only boot when run as the entry point, so a test can import `createApp` without listening. */
if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  const env = process.env;
  const databaseUrl = resolveDatabaseUrl(env);

  let config;
  try {
    config = readConfig({ ...env, DATABASE_URL: databaseUrl });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`[auth] refusing to start: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  const pool = createPool(config.databaseUrl);

  // Migrate before listening. A request that arrives first would be answered by a server whose
  // tables may not exist; the platform's health check retries, so waiting is free.
  try {
    await migrate(pool);
  } catch (error) {
    console.error(`[auth] migration failed: ${error.message}`);
    process.exit(1);
  }

  const app = createApp({ config, pool });
  const server = app.listen(config.port, "0.0.0.0", () => {
    console.log(
      `[auth] listening on :${config.port} — public ${config.publicUrl}, google ${
        config.google === null ? "NOT configured" : "configured"
      }, origins ${config.allowedOrigins.join(", ")}, storage ${config.storageDir}`,
    );
  });

  // Hourly housekeeping. `unref` so it never holds the process open on shutdown; a failed sweep
  // is logged and retried next hour rather than taking the service down.
  const timer = setInterval(() => {
    sweep(pool)
      .then((counts) => console.log(`[auth] swept ${counts.sessions} sessions, ${counts.states} states, ${counts.codes} codes`))
      .catch((error) => console.error(`[auth] sweep failed: ${error.message}`));
  }, 60 * 60 * 1000);
  timer.unref();

  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      console.log(`[auth] ${signal}: closing`);
      server.close(() => {
        pool.end().finally(() => process.exit(0));
      });
      // Edge gives a short grace period; do not hang the rollout on a stuck connection.
      setTimeout(() => process.exit(0), 8_000).unref();
    });
  }
}

export { hashToken };
