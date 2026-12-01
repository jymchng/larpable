/**
 * Client-safe catalogue of the social identity providers this template
 * supports.
 *
 * This module is deliberately PLAIN DATA:
 *
 * - no `import "server-only"`, so a `"use client"` component may import it;
 * - no `@/lib/env` import, so no secrets are pulled into a client bundle;
 * - no Node APIs, so it runs in the browser and in edge runtimes.
 *
 * Anything that needs to know *whether* a provider is configured lives in the
 * server-only sibling module `./providers.ts`, which reads this catalogue.
 */

/** Provider identifiers, matching both Better Auth and our env schema. */
export type SocialProviderId =
  | "google"
  | "github"
  | "gitlab"
  | "microsoft"
  | "apple"
  | "facebook"
  | "twitter"
  | "linkedin"
  | "discord"
  | "slack"
  | "twitch"
  | "reddit"
  | "spotify"
  | "notion"
  | "dropbox"
  | "atlassian";

/** Presentation data for one provider: no configuration, no secrets. */
export interface SocialProviderMeta {
  readonly id: SocialProviderId;
  readonly label: string;
  readonly scopes: readonly string[];
}

/**
 * The catalogue, in the order sign-in buttons should render.
 *
 * `scopes` is the set requested from the operator's OAuth app; it is also the
 * single source of truth for the auth config, so it is never empty — a provider
 * that needs no scopes gets the minimum its API exposes.
 */
export const SOCIAL_PROVIDERS: readonly SocialProviderMeta[] = [
  { id: "google", label: "Google", scopes: ["openid", "email", "profile"] },
  { id: "github", label: "GitHub", scopes: ["read:user", "user:email"] },
  { id: "gitlab", label: "GitLab", scopes: ["read_user"] },
  {
    id: "microsoft",
    label: "Microsoft",
    scopes: ["openid", "email", "profile", "User.Read"],
  },
  { id: "apple", label: "Apple", scopes: ["name", "email"] },
  { id: "facebook", label: "Facebook", scopes: ["email", "public_profile"] },
  { id: "twitter", label: "X", scopes: ["users.read", "tweet.read"] },
  {
    id: "linkedin",
    label: "LinkedIn",
    scopes: ["openid", "profile", "email"],
  },
  { id: "discord", label: "Discord", scopes: ["identify", "email"] },
  { id: "slack", label: "Slack", scopes: ["openid", "profile", "email"] },
  { id: "twitch", label: "Twitch", scopes: ["user:read:email"] },
  { id: "reddit", label: "Reddit", scopes: ["identity"] },
  {
    id: "spotify",
    label: "Spotify",
    scopes: ["user-read-email", "user-read-private"],
  },
  // Notion scopes capabilities rather than named scopes; this is the minimum
  // read access Better Auth's provider needs.
  { id: "notion", label: "Notion", scopes: ["read"] },
  {
    id: "dropbox",
    label: "Dropbox",
    scopes: ["account_info.read", "files.metadata.read"],
  },
  { id: "atlassian", label: "Atlassian", scopes: ["read:me", "read:account"] },
];

/** Every supported id, in catalogue order. */
export const SOCIAL_PROVIDER_IDS: readonly SocialProviderId[] =
  SOCIAL_PROVIDERS.map((provider) => provider.id);

/** Type guard for untrusted input (route params, form values, cookies). */
export function isSocialProviderId(value: unknown): value is SocialProviderId {
  return (
    typeof value === "string" &&
    SOCIAL_PROVIDER_IDS.includes(value as SocialProviderId)
  );
}

/** Look up one provider's presentation data. */
export function getSocialProvider(
  id: SocialProviderId,
): SocialProviderMeta | undefined {
  return SOCIAL_PROVIDERS.find((provider) => provider.id === id);
}

/**
 * The callback URL every OAuth app must be registered with. Exactly one
 * implementation, so the UI, the docs and Better Auth cannot disagree.
 */
export function oauthCallbackPath(id: SocialProviderId): string {
  return `/api/auth/callback/${id}`;
}
