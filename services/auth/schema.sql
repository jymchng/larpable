-- Larpable account service — schema.
--
-- Applied on every boot (server.js calls `migrate()` before it listens), so it must be
-- idempotent: `create ... if not exists` everywhere, no destructive statements. That is
-- deliberate. A pre-deployment `jobs:` block cannot run a Node process on Wasmer Edge
-- (measured in the sibling deployment: `node@24` maps to `wasmer/edgejs-quickjs`, which has
-- no npm and no prisma), and a migration that must be run by hand before the app starts is a
-- migration that will be forgotten. Running it in the same process that serves traffic, before
-- the first request, is the one ordering that cannot be skipped.

create table if not exists users (
  -- `u_` + 16 random hex chars. Opaque on purpose: the row's identity is not the email
  -- (people change those) and not Google's subject id (that leaks which Google account it is
  -- to anything that logs a URL path).
  id            text primary key,
  email         text not null,
  email_verified boolean not null default false,
  name          text,
  picture       text,
  -- Which provider vouched for this user. Only 'google' today; 'github' and 'password' are
  -- the planned values, and the pair below is what makes adding them a data change rather than
  -- a schema change.
  provider      text not null,
  -- The provider's stable subject id. Google's `sub` — never the email, which can be reassigned.
  provider_sub  text not null,
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  unique (provider, provider_sub)
);

create table if not exists sessions (
  -- sha256(token), hex. The token itself is never stored: a database dump (or a log that
  -- prints a row) must not be a set of usable credentials.
  id          text primary key,
  user_id     text not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  user_agent  text
);
create index if not exists sessions_user_id_idx on sessions (user_id);

-- An in-flight OAuth attempt. One row per press of "Continue with Google", keyed by the
-- `state` value sent to Google and returned unmodified. The row is what makes the callback
-- safe against a cross-site login-CSRF and replay: the state must exist, be unconsumed, be
-- unexpired, and is consumed in the same statement that reads it.
create table if not exists login_states (
  state         text primary key,
  -- Where to send the browser afterwards. Validated against the origin allowlist before it is
  -- written here, and again before it is used.
  app_redirect  text not null,
  provider      text not null default 'google',
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  consumed_at   timestamptz
);

-- The hand-off from the callback (a top-level navigation, so it can only carry secrets in the
-- URL) to the app (which can then hold a token in storage). Single use, 60 seconds.
create table if not exists login_codes (
  code        text primary key,
  user_id     text not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  consumed_at timestamptz
);

-- The object store's index. The bytes themselves live on the volume mounted at /data, which
-- is also reachable over the S3 API; this table is what makes them *the user's* objects, so a
-- list is a query and not a directory walk with a naming convention in it.
create table if not exists objects (
  user_id      text not null references users(id) on delete cascade,
  key          text not null,
  size         bigint not null,
  content_type text not null,
  etag         text not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (user_id, key)
);
