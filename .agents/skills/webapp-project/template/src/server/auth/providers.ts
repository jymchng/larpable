/**
 * Server-side social provider configuration.
 *
 * The catalogue itself (ids, labels, scopes) lives in the client-safe
 * `./providers.meta` module and is re-exported from here for server callers.
 * This module adds the parts that must never reach a browser bundle:
 *
 * - `import "server-only"`, so importing it from a `"use client"` component is
 *   a build error rather than a leaked secret;
 * - the `@/lib/env` dependency, which is the only place credentials come from.
 *
 * Two entry points matter:
 *
 * - `socialProviders` — the object handed to Better Auth's `socialProviders`
 *   option, containing only providers whose credentials are present;
 * - `enabledSocialProviders()` — the same information as an id list, read at
 *   call time so the value always reflects the current environment.
 */
import "server-only";

import { createSign, createPrivateKey } from "node:crypto";

import { env } from "@/lib/env";

import {
  SOCIAL_PROVIDERS as SOCIAL_PROVIDER_META,
  isSocialProviderId,
  oauthCallbackPath,
  type SocialProviderId,
  type SocialProviderMeta,
} from "./providers.meta";

export type { SocialProviderId, SocialProviderMeta } from "./providers.meta";
export { SOCIAL_PROVIDERS, oauthCallbackPath } from "./providers.meta";
export { SOCIAL_PROVIDER_IDS, isSocialProviderId } from "./providers.meta";

/** A normalised map of raw environment strings. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

/**
 * Normalise anything env-shaped (the validated `env` object, `process.env`, an
 * object literal in a test) into plain strings.
 *
 * Accepting `object` rather than one concrete shape keeps callers free to pass
 * the typed env object, whose non-string entries never matter here.
 */
export function asEnvSource(source: object | undefined): EnvSource {
  if (!source) return {};
  const normalised: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string") normalised[key] = value;
    else if (typeof value === "number" || typeof value === "boolean") {
      normalised[key] = String(value);
    }
  }
  return normalised;
}

/** Registration notes, surfaced by `/api/auth/providers` and the docs. */
type CredentialStyle = "client-secret" | "apple-key";

interface ProviderEnvSpec {
  /** Variables that must all be non-empty for the provider to switch on. */
  readonly required: readonly string[];
  /** Variables used when present; never gate the provider on their own. */
  readonly optional: readonly string[];
  readonly credentialStyle: CredentialStyle;
  readonly docsUrl: string;
}

const PROVIDER_ENV: Record<SocialProviderId, ProviderEnvSpec> = {
  google: {
    required: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://console.cloud.google.com/apis/credentials",
  },
  github: {
    required: ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://github.com/settings/developers",
  },
  gitlab: {
    required: ["GITLAB_CLIENT_ID", "GITLAB_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://gitlab.com/-/user_settings/applications",
  },
  microsoft: {
    required: ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"],
    optional: ["MICROSOFT_TENANT_ID"],
    credentialStyle: "client-secret",
    docsUrl: "https://entra.microsoft.com/",
  },
  apple: {
    required: ["APPLE_CLIENT_ID"],
    optional: [
      "APPLE_CLIENT_SECRET",
      "APPLE_TEAM_ID",
      "APPLE_KEY_ID",
      "APPLE_PRIVATE_KEY",
      "APPLE_APP_BUNDLE_IDENTIFIER",
    ],
    credentialStyle: "apple-key",
    docsUrl: "https://developer.apple.com/account/resources/identifiers/",
  },
  facebook: {
    required: ["FACEBOOK_CLIENT_ID", "FACEBOOK_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://developers.facebook.com/apps/",
  },
  twitter: {
    required: ["TWITTER_CLIENT_ID", "TWITTER_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://developer.x.com/en/portal/dashboard",
  },
  linkedin: {
    required: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://www.linkedin.com/developers/apps",
  },
  discord: {
    required: ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://discord.com/developers/applications",
  },
  slack: {
    required: ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://api.slack.com/apps",
  },
  twitch: {
    required: ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://dev.twitch.tv/console/apps",
  },
  reddit: {
    required: ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://www.reddit.com/prefs/apps",
  },
  spotify: {
    required: ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://developer.spotify.com/dashboard",
  },
  notion: {
    required: ["NOTION_CLIENT_ID", "NOTION_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://www.notion.so/my-integrations",
  },
  dropbox: {
    required: ["DROPBOX_CLIENT_ID", "DROPBOX_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://www.dropbox.com/developers/apps",
  },
  atlassian: {
    required: ["ATLASSIAN_CLIENT_ID", "ATLASSIAN_CLIENT_SECRET"],
    optional: [],
    credentialStyle: "client-secret",
    docsUrl: "https://developer.atlassian.com/console/myapps/",
  },
};

/** Credentials handed to Better Auth; optional keys are provider-specific. */
export interface ProviderCredentials {
  clientId: string;
  clientSecret: string;
  /** Provider-specific extra shown in the settings UI. */
  tenantId?: string;
  /** Apple only: the bundle id the service id is paired with. */
  appBundleIdentifier?: string;
}

/* -------------------------------------------------------------------------- */
/* Environment access                                                          */
/* -------------------------------------------------------------------------- */

const CAMEL_CASE_KEYS = new Map<string, string>();

/** `GOOGLE_CLIENT_ID` -> `googleClientId`, so either env style resolves. */
function camelCaseKey(key: string): string {
  const cached = CAMEL_CASE_KEYS.get(key);
  if (cached !== undefined) return cached;
  const camel = key
    .toLowerCase()
    .replace(/_([a-z0-9])/g, (_match, character: string) =>
      character.toUpperCase(),
    );
  CAMEL_CASE_KEYS.set(key, camel);
  return camel;
}

/**
 * The validated env object, plus `process.env` layered on top.
 *
 * `process.env` wins deliberately: it is the value the running process actually
 * has, and it is what tests stub. The typed object supplies defaults/coercions
 * declared in `@/lib/env`.
 */
function currentEnvSource(): EnvSource {
  let typedEnv: EnvSource = {};
  try {
    typedEnv = asEnvSource(env as unknown as object);
  } catch {
    // A throwing env getter must not take the provider catalogue down with it.
    typedEnv = {};
  }
  // `process.env` wins deliberately: it is the value the running process
  // actually has, and it is what tests stub.
  return { ...typedEnv, ...asEnvSource(process.env) };
}

/** Read one variable, tolerating either key style and blank strings. */
function readVar(source: EnvSource, key: string): string | undefined {
  for (const candidate of [key, camelCaseKey(key)]) {
    const value = source[candidate];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Apple: derive the client secret from the .p8 key                            */
/* -------------------------------------------------------------------------- */

function normalisePem(raw: string): string {
  const unescaped = raw.replace(/\\n/g, "\n").trim();
  if (unescaped.includes("BEGIN PRIVATE KEY")) return unescaped;
  // Operators usually paste the base64 body only; wrap it ourselves.
  const body = unescaped.replace(/\s+/g, "");
  const wrapped = body.match(/.{1,64}/g)?.join("\n") ?? body;
  return `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----\n`;
}

function base64url(value: Buffer | string): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Apple has no static client secret: it is a short-lived ES256 JWT signed with
 * the `.p8` key. When `APPLE_CLIENT_SECRET` is not supplied we mint one.
 */
export function createAppleClientSecret(
  options: {
    clientId: string;
    teamId: string;
    keyId: string;
    privateKey: string;
  },
  now: Date = new Date(),
): string {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const header = { alg: "ES256", kid: options.keyId };
  const payload = {
    iss: options.teamId,
    iat: issuedAt,
    // Apple rejects anything above six months; stay well inside that.
    exp: issuedAt + 60 * 60 * 24 * 180,
    aud: "https://appleid.apple.com",
    sub: options.clientId,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(
    JSON.stringify(payload),
  )}`;
  const signature = createSign("sha256")
    .update(signingInput)
    .sign(createPrivateKey(normalisePem(options.privateKey)));
  return `${signingInput}.${base64url(signature)}`;
}

/* -------------------------------------------------------------------------- */
/* Credential resolution                                                       */
/* -------------------------------------------------------------------------- */

function appleClientSecret(
  source: EnvSource,
  clientId: string,
): string | undefined {
  const explicit = readVar(source, "APPLE_CLIENT_SECRET");
  if (explicit) return explicit;

  const teamId = readVar(source, "APPLE_TEAM_ID");
  const keyId = readVar(source, "APPLE_KEY_ID");
  const privateKey = readVar(source, "APPLE_PRIVATE_KEY");
  if (!teamId || !keyId || !privateKey) return undefined;

  try {
    return createAppleClientSecret({ clientId, teamId, keyId, privateKey });
  } catch {
    // A malformed key must degrade to "provider disabled", not crash boot.
    return undefined;
  }
}

/** `null` means "this provider is not configured". */
function credentialsFor(
  id: SocialProviderId,
  source: EnvSource,
): ProviderCredentials | null {
  const spec = PROVIDER_ENV[id];
  const prefix = id.toUpperCase();

  const clientId = readVar(source, `${prefix}_CLIENT_ID`);
  if (!clientId) return null;

  const clientSecret =
    spec.credentialStyle === "apple-key"
      ? appleClientSecret(source, clientId)
      : readVar(source, `${prefix}_CLIENT_SECRET`);
  if (!clientSecret) return null;

  const credentials: ProviderCredentials = { clientId, clientSecret };

  if (id === "microsoft") {
    credentials.tenantId = readVar(source, "MICROSOFT_TENANT_ID") ?? "common";
  }
  if (id === "apple") {
    const bundleId = readVar(source, "APPLE_APP_BUNDLE_IDENTIFIER");
    if (bundleId) credentials.appBundleIdentifier = bundleId;
  }

  return credentials;
}

/**
 * The `socialProviders` object for Better Auth.
 *
 * A provider appears here only when its credentials are present, so an
 * unconfigured provider can never be offered on a sign-in page. Read at call
 * time — call it while building the auth config.
 */
export function buildSocialProviders(
  source: object = currentEnvSource(),
): Record<string, ProviderCredentials> {
  const envSource = asEnvSource(source);
  const configured: Record<string, ProviderCredentials> = {};
  for (const provider of SOCIAL_PROVIDER_META) {
    const credentials = credentialsFor(provider.id, envSource);
    if (credentials) configured[provider.id] = credentials;
  }
  return configured;
}

/** Convenience snapshot evaluated at import; `enabled*` helpers read live. */
export const socialProviders: Record<
  string,
  { clientId: string; clientSecret: string } | undefined
> = buildSocialProviders();

/** Ids of the providers that are configured right now, in catalogue order. */
export function enabledSocialProviders(
  source: object = currentEnvSource(),
): SocialProviderId[] {
  const envSource = asEnvSource(source);
  return SOCIAL_PROVIDER_META.filter(
    (provider) => credentialsFor(provider.id, envSource) !== null,
  ).map((provider) => provider.id);
}

/* -------------------------------------------------------------------------- */
/* Presentation helpers used by the settings UI and the docs                   */
/* -------------------------------------------------------------------------- */

/** Client-safe shape of one provider for the sign-in buttons. */
export interface SocialProviderSummary {
  readonly id: SocialProviderId;
  readonly label: string;
}

/** Presentation data plus configuration status, for server rendering. */
export interface SocialProviderStatus extends SocialProviderSummary {
  readonly enabled: boolean;
  readonly scopes: readonly string[];
  readonly callbackPath: string;
}

/** Catalogue entry plus everything an operator needs to register the app. */
export interface SocialProviderDefinition extends SocialProviderMeta {
  readonly callbackPath: string;
  readonly docsUrl: string;
  readonly requiredEnv: readonly string[];
  readonly optionalEnv: readonly string[];
  readonly credentialStyle: CredentialStyle;
  readonly enabled: boolean;
}

/** Ids that are configured, resolved lazily (same result as the function). */
export function listEnabledProviders(
  source: object = currentEnvSource(),
): SocialProviderSummary[] {
  const enabled = new Set(enabledSocialProviders(source));
  return SOCIAL_PROVIDER_META.filter((provider) => enabled.has(provider.id)).map(
    (provider) => ({ id: provider.id, label: provider.label }),
  );
}

/** Every provider with its configuration status — never leaks secrets. */
export function listProviderStatuses(
  source: object = currentEnvSource(),
): SocialProviderStatus[] {
  const envSource = asEnvSource(source);
  return SOCIAL_PROVIDER_META.map((provider) => ({
    id: provider.id,
    label: provider.label,
    scopes: provider.scopes,
    callbackPath: oauthCallbackPath(provider.id),
    enabled: credentialsFor(provider.id, envSource) !== null,
  }));
}

/** Full setup instructions for one provider. */
export function getProviderDefinition(
  id: SocialProviderId,
  source: object = currentEnvSource(),
): SocialProviderDefinition | undefined {
  if (!isSocialProviderId(id)) return undefined;
  const provider = SOCIAL_PROVIDER_META.find((entry) => entry.id === id);
  if (!provider) return undefined;
  const spec = PROVIDER_ENV[id];
  return {
    ...provider,
    callbackPath: oauthCallbackPath(id),
    docsUrl: spec.docsUrl,
    requiredEnv: spec.required,
    optionalEnv: spec.optional,
    credentialStyle: spec.credentialStyle,
    enabled: credentialsFor(id, asEnvSource(source)) !== null,
  };
}
