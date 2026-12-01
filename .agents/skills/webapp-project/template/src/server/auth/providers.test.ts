/**
 * Tests for the social provider catalogue and its env gating.
 *
 * The important guarantees:
 *
 * - `providers.meta` stays client-safe (no `server-only`, no env, no Node);
 * - a provider is enabled only when its credentials are actually present;
 * - the id list and the Better Auth credential object never disagree.
 *
 * The server module is imported dynamically because it reads `@/lib/env` at
 * import time; stubbing `process.env` first and resetting the module registry
 * keeps every test independent of the ambient environment.
 */
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SOCIAL_PROVIDERS,
  SOCIAL_PROVIDER_IDS,
  isSocialProviderId,
  oauthCallbackPath,
} from "./providers.meta";

/** Every env variable the provider module may consult. */
const PROVIDER_ENV_KEYS = [
  ...SOCIAL_PROVIDER_IDS.flatMap((id) => [
    `${id.toUpperCase()}_CLIENT_ID`,
    `${id.toUpperCase()}_CLIENT_SECRET`,
  ]),
  "APPLE_TEAM_ID",
  "APPLE_KEY_ID",
  "APPLE_PRIVATE_KEY",
  "APPLE_APP_BUNDLE_IDENTIFIER",
  "MICROSOFT_TENANT_ID",
] as const;

type ProvidersModule = typeof import("./providers");

function stubEnv(values: Readonly<Record<string, string>> = {}): void {
  for (const key of PROVIDER_ENV_KEYS) {
    vi.stubEnv(key, values[key] ?? "");
  }
}

async function loadProviders(): Promise<ProvidersModule> {
  vi.resetModules();
  return import("./providers");
}

function testPrivateKeyPem(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

beforeEach(() => {
  stubEnv();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("provider catalogue", () => {
  it("is client-safe: no server-only, env or Node imports", () => {
    const source = readFileSync(
      new URL("./providers.meta.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/server-only/);
    expect(source).not.toMatch(/@\/lib\/env/);
    expect(source).not.toMatch(/node:/);
  });

  it("covers every supported provider exactly once", () => {
    expect(SOCIAL_PROVIDERS.length).toBeGreaterThanOrEqual(16);
    expect(SOCIAL_PROVIDER_IDS.length).toBe(SOCIAL_PROVIDERS.length);
    expect(new Set(SOCIAL_PROVIDER_IDS).size).toBe(SOCIAL_PROVIDERS.length);
    expect(SOCIAL_PROVIDER_IDS).toEqual([
      "google",
      "github",
      "gitlab",
      "microsoft",
      "apple",
      "facebook",
      "twitter",
      "linkedin",
      "discord",
      "slack",
      "twitch",
      "reddit",
      "spotify",
      "notion",
      "dropbox",
      "atlassian",
    ]);
  });

  it("gives every provider a label and the scopes it needs", () => {
    for (const provider of SOCIAL_PROVIDERS) {
      expect(provider.label.trim()).not.toBe("");
      expect(provider.scopes.length).toBeGreaterThan(0);
      for (const scope of provider.scopes) {
        expect(typeof scope).toBe("string");
        expect(scope.trim()).not.toBe("");
      }
    }
  });

  it("derives one callback path per provider", () => {
    for (const id of SOCIAL_PROVIDER_IDS) {
      expect(oauthCallbackPath(id)).toBe(`/api/auth/callback/${id}`);
    }
  });

  it("guards untrusted provider ids", () => {
    expect(isSocialProviderId("github")).toBe(true);
    expect(isSocialProviderId("myspace")).toBe(false);
    expect(isSocialProviderId(undefined)).toBe(false);
    expect(isSocialProviderId(42)).toBe(false);
  });
});

describe("enabledSocialProviders", () => {
  it("returns nothing when no credentials are configured", async () => {
    const { enabledSocialProviders, socialProviders } = await loadProviders();
    expect(enabledSocialProviders()).toEqual([]);
    expect(Object.keys(socialProviders)).toEqual([]);
  });

  it("returns exactly the configured providers in catalogue order", async () => {
    stubEnv({
      GITHUB_CLIENT_ID: "id",
      GITHUB_CLIENT_SECRET: "secret",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
    });
    const { enabledSocialProviders } = await loadProviders();
    expect(enabledSocialProviders()).toEqual(["google", "github"]);
  });

  it("ignores a client id without a client secret", async () => {
    stubEnv({ LINKEDIN_CLIENT_ID: "id" });
    const { enabledSocialProviders } = await loadProviders();
    expect(enabledSocialProviders()).toEqual([]);
  });

  it("ignores a client secret without a client id", async () => {
    stubEnv({ DROPBOX_CLIENT_SECRET: "secret" });
    const { enabledSocialProviders } = await loadProviders();
    expect(enabledSocialProviders()).toEqual([]);
  });

  it("treats blank values as unconfigured", async () => {
    stubEnv({ SLACK_CLIENT_ID: "   ", SLACK_CLIENT_SECRET: "   " });
    const { enabledSocialProviders } = await loadProviders();
    expect(enabledSocialProviders()).toEqual([]);
  });

  it("reads the environment at call time", async () => {
    const { enabledSocialProviders } = await loadProviders();
    expect(enabledSocialProviders()).toEqual([]);

    stubEnv({ REDDIT_CLIENT_ID: "id", REDDIT_CLIENT_SECRET: "secret" });
    expect(enabledSocialProviders()).toEqual(["reddit"]);

    stubEnv();
    expect(enabledSocialProviders()).toEqual([]);
  });
});

describe("socialProviders", () => {
  it("matches the enabled id list and carries the credentials", async () => {
    stubEnv({
      SPOTIFY_CLIENT_ID: "spotify-id",
      SPOTIFY_CLIENT_SECRET: "spotify-secret",
      TWITCH_CLIENT_ID: "twitch-id",
      TWITCH_CLIENT_SECRET: "twitch-secret",
      GITLAB_CLIENT_ID: "gitlab-id",
      // no secret: must not appear in either view
    });
    const { enabledSocialProviders, socialProviders } = await loadProviders();

    expect(enabledSocialProviders()).toEqual(["twitch", "spotify"]);
    expect(Object.keys(socialProviders).sort()).toEqual(["spotify", "twitch"]);
    expect(socialProviders.spotify).toEqual({
      clientId: "spotify-id",
      clientSecret: "spotify-secret",
    });
  });

  it("passes Microsoft's tenant id, defaulting to common", async () => {
    stubEnv({
      MICROSOFT_CLIENT_ID: "id",
      MICROSOFT_CLIENT_SECRET: "secret",
    });
    const { buildSocialProviders } = await loadProviders();
    expect(buildSocialProviders().microsoft).toMatchObject({
      clientId: "id",
      clientSecret: "secret",
      tenantId: "common",
    });

    stubEnv({
      MICROSOFT_CLIENT_ID: "id",
      MICROSOFT_CLIENT_SECRET: "secret",
      MICROSOFT_TENANT_ID: "contoso.onmicrosoft.com",
    });
    const reloaded = await loadProviders();
    expect(reloaded.buildSocialProviders().microsoft).toMatchObject({
      tenantId: "contoso.onmicrosoft.com",
    });
  });

  it("derives Apple's client secret from the .p8 key", async () => {
    stubEnv({
      APPLE_CLIENT_ID: "com.example.web",
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_KEY_ID: "KEY123456",
      APPLE_PRIVATE_KEY: testPrivateKeyPem().replace(/\n/g, "\\n"),
    });
    const { enabledSocialProviders, socialProviders, buildSocialProviders } =
      await loadProviders();

    expect(enabledSocialProviders()).toEqual(["apple"]);
    const secret = buildSocialProviders().apple?.clientSecret ?? "";
    expect(secret.split(".")).toHaveLength(3);
    const payload = JSON.parse(
      Buffer.from(secret.split(".")[1], "base64url").toString("utf8"),
    );
    expect(payload).toMatchObject({
      iss: "TEAM123456",
      aud: "https://appleid.apple.com",
      sub: "com.example.web",
    });
    expect(socialProviders.apple?.clientId).toBe("com.example.web");
  });

  it("disables Apple when the key material is unusable", async () => {
    stubEnv({
      APPLE_CLIENT_ID: "com.example.web",
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_KEY_ID: "KEY123456",
      APPLE_PRIVATE_KEY: "not-a-key",
    });
    const { enabledSocialProviders } = await loadProviders();
    expect(enabledSocialProviders()).toEqual([]);
  });
});

describe("provider status helpers", () => {
  it("report status without leaking secrets", async () => {
    stubEnv({ NOTION_CLIENT_ID: "id", NOTION_CLIENT_SECRET: "secret" });
    const { listProviderStatuses, listEnabledProviders, getProviderDefinition } =
      await loadProviders();

    const enabled = listEnabledProviders();
    expect(enabled).toEqual([{ id: "notion", label: "Notion" }]);

    const statuses = listProviderStatuses();
    expect(statuses).toHaveLength(SOCIAL_PROVIDERS.length);
    expect(statuses.filter((status) => status.enabled)).toEqual([
      expect.objectContaining({ id: "notion", callbackPath: "/api/auth/callback/notion" }),
    ]);
    expect(JSON.stringify(statuses)).not.toContain("secret");

    const definition = getProviderDefinition("google");
    expect(definition).toMatchObject({
      id: "google",
      label: "Google",
      enabled: false,
      callbackPath: "/api/auth/callback/google",
    });
    expect(definition?.requiredEnv).toEqual([
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    ]);
    expect(definition?.docsUrl).toMatch(/^https:\/\//);
  });
});
