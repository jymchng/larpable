/**
 * Provider, model and key: the one place the app is allowed to keep a secret.
 *
 * PRD §13 asks for settings for provider/model/key. The rules that matter are not the form:
 *
 * - **The key never leaves this browser.** `src/agent/session.ts` takes `secrets` and redacts
 *   them out of every tool result and out of the transcript, and the guest never sees them
 *   because nothing here is written into the project. This module's job is to make that
 *   boundary explicit: `serializeSettings` is what goes into `localStorage`, and
 *   `redactKey` is the only form in which a key may be *displayed* or logged.
 * - **A missing key is a state, not a crash.** `settingsProblem` answers the sentence the
 *   settings panel shows instead of constructing a provider that will fail on first use.
 * - **The Default provider needs nothing.** Without a key the app still works end to end (a real
 *   build in the guest, a real preview): the request goes to this app's own `/api/openrouter`,
 *   and the deployment's key is added there. That is the product's one answer, and it is why the
 *   panel no longer asks the user to choose between API vendors — see `PROVIDER_OPTIONS`.
 *
 * Model ids are free text on purpose: they change faster than this repository ships, and a
 * dropdown of stale ids would fail in a way that looks like our bug.
 */

import { AnthropicProvider } from "@/llm/anthropic";
import { createDemoProvider } from "@/llm/demo";
import { OpenAICompatibleProvider } from "@/llm/openai";
import { OpenAICodexProvider } from "@/llm/openai-codex";
import { accountProblem, needsRefresh, type OpenAISession } from "@/llm/openai-oauth";
import { browserSessionStore, clearOpenAISession, loadOpenAISession } from "@/llm/openai-session";
import { refreshOpenAISession } from "@/llm/openai-signin";
import type { LLMProvider } from "@/llm/types";
import { OPENROUTER_FREE_MODEL, OPENROUTER_PROXY_PATH } from "@/lib/openrouter-proxy";

/**
 * The providers the app can talk to.
 *
 * `chatgpt` is the one that authenticates with a **signed-in OpenAI account** instead of a key
 * (`src/llm/openai-oauth.ts`, `docs/openai-oauth.md`). It is not a `needsKey` choice: its
 * credential is a session, which is why `settingsProblem` consults `loadOpenAISession()` for it
 * rather than looking at `apiKey`.
 */
export type ProviderKind = "demo" | "default" | "openai" | "anthropic" | "chatgpt";

export interface LlmSettings {
  provider: ProviderKind;
  /** Sent to the API verbatim. Ignored by the demo provider. */
  model: string;
  /**
   * The API key. Kept in this browser's `localStorage` only, never sent to the guest and
   * never rendered — the panel shows `redactKey()` of it.
   */
  apiKey: string;
}

export interface ProviderChoice {
  kind: ProviderKind;
  label: string;
  /** Prefilled when the user switches to this provider. */
  defaultModel: string;
  /**
   * The API root, when it is not the provider's own public one.
   *
   * The default choice points at the app's own origin (`/api/openrouter`), because its key is
   * the deployment's and must never reach the browser; the server in front of the app adds it
   * (`src/lib/openrouter-proxy.ts`). Empty for the providers that the browser calls directly.
   */
  baseUrl?: string;
  /** The provider id used in logs and errors, when it is not the kind. */
  id?: string;
  /** True when a key is required before the provider can run. */
  needsKey: boolean;
  /** One sentence: what this choice costs and where the traffic goes. */
  note: string;
}

export const PROVIDER_CHOICES: readonly ProviderChoice[] = [
  {
    kind: "demo",
    label: "Demo (no key)",
    defaultModel: "demo-1",
    needsKey: false,
    note: "A scripted conversation over the real tools: it writes files, builds and previews with no account and no network.",
  },
  {
    kind: "default",
    label: "Default",
    defaultModel: OPENROUTER_FREE_MODEL,
    baseUrl: OPENROUTER_PROXY_PATH,
    id: "openrouter",
    // No key in this browser: the deployment's key is added by the proxy in front of the app,
    // so a user with no account still gets a real model. The note says which provider that is.
    needsKey: false,
    note: "OpenRouter's free models (openrouter/free) through this app's /api/openrouter proxy, which adds the deployment's key — nothing secret is kept in your browser.",
  },
  {
    kind: "openai",
    label: "OpenAI",
    defaultModel: "gpt-4o-mini",
    needsKey: true,
    note: "Your key is sent to api.openai.com from this browser, and never to the guest.",
  },
  {
    kind: "anthropic",
    label: "Anthropic",
    defaultModel: "claude-sonnet-4-5",
    needsKey: true,
    note: "Your key is sent to api.anthropic.com from this browser, and never to the guest.",
  },
  {
    kind: "chatgpt",
    label: "ChatGPT account",
    // The catalogue's first entry, as measured from this account's own `/models` response on
    // 2026-12-05. It is free text on purpose: the list is the account's, not ours, and the
    // panel offers whatever the catalogue endpoint returns once signed in.
    defaultModel: "gpt-6.2-sol",
    needsKey: false,
    note:
      "Sign in with your OpenAI account and use the inference your ChatGPT subscription already pays for. Not an OpenAI-sanctioned integration: it uses the Codex client's sign-in, needs a local helper on port 1455, and may stop working without notice.",
  },
];

export const SETTINGS_STORAGE_KEY = "larpable.llm";

/** Safe fallback when the backend catalogue is unavailable. */
export const MODEL_IDS = ["openrouter/free"] as const;

/**
 * Discover model IDs advertised by this app's configured backend. IDs are data, not executable
 * input, but cap their size and character set before rendering or sending them back. A missing,
 * malformed, or empty response falls back to the deployment's default model.
 */
export interface ModelCatalog {
  ids: readonly string[];
  /** True only when the backend catalogue could not provide at least one valid ID. */
  fallback: boolean;
}

/** Discover the model catalogue while preserving whether its IDs came from the fallback. */
export async function discoverModelCatalog(
  fetcher: typeof fetch = fetch,
  baseUrl = OPENROUTER_PROXY_PATH,
): Promise<ModelCatalog> {
  try {
    const response = await fetcher(`${baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl}/models`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return { ids: MODEL_IDS, fallback: true };
    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null || !Array.isArray((payload as { data?: unknown }).data)) {
      return { ids: MODEL_IDS, fallback: true };
    }
    const ids = [...new Set((payload as { data: unknown[] }).data.flatMap((item) => {
      if (typeof item !== "object" || item === null || typeof (item as { id?: unknown }).id !== "string") return [];
      const id = (item as { id: string }).id;
      return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id) ? [id] : [];
    }))];
    return ids.length > 0 ? { ids, fallback: false } : { ids: MODEL_IDS, fallback: true };
  } catch {
    return { ids: MODEL_IDS, fallback: true };
  }
}

/** Backward-compatible convenience API for callers that only need the model IDs. */
export async function discoverModelIds(
  fetcher: typeof fetch = fetch,
  baseUrl = OPENROUTER_PROXY_PATH,
): Promise<readonly string[]> {
  return (await discoverModelCatalog(fetcher, baseUrl)).ids;
}

/**
 * The one kind the panel offers, and the one `defaultSettings()` selects.
 *
 * Named rather than written inline so the panel, the default and the fallback cannot drift apart:
 * "the default provider" is one fact in three places.
 */
export const DEFAULT_PROVIDER_KIND: ProviderKind = "default";

/**
 * The choices the settings panel paints: exactly one.
 *
 * The other three are still implemented and still *reachable* — `createProvider` builds them, and
 * `parseStoredSettings` keeps whichever one a browser already stored, because a stored OpenAI key
 * must not silently become a request to somebody else's API. What changed is the question: the
 * form no longer asks a person to pick an API vendor. The Default choice needs no account and no
 * key, so the other three were a decision with one right answer — and a row of buttons that only
 * ever invites the wrong answer.
 *
 * Kept as a separate export from `PROVIDER_CHOICES` (the catalogue) so the browser acceptance run
 * can still seed the demo provider into `localStorage` and get a deterministic conversation,
 * without the panel offering it to anyone.
 */
export const PROVIDER_OPTIONS: readonly ProviderChoice[] = PROVIDER_CHOICES.filter(
  (choice) => choice.kind === DEFAULT_PROVIDER_KIND || choice.kind === "chatgpt",
);

/** The choice that stands in when a stored kind is not in the catalogue at all. */
const FALLBACK_CHOICE = PROVIDER_CHOICES.find(
  (choice) => choice.kind === DEFAULT_PROVIDER_KIND,
) as ProviderChoice;

export function defaultSettings(): LlmSettings {
  const choice = FALLBACK_CHOICE;
  return { provider: choice.kind, model: choice.defaultModel, apiKey: "" };
}

export function choiceFor(kind: ProviderKind): ProviderChoice {
  return PROVIDER_CHOICES.find((choice) => choice.kind === kind) ?? FALLBACK_CHOICE;
}

/**
 * The sentence that stops a run, or null when the settings are runnable.
 *
 * Only two things are actually fatal: no model, and a provider that needs a key without one.
 * An unknown provider kind cannot reach here through the type, but a settings object restored
 * from `localStorage` can carry anything, so it is treated as the default provider rather than
 * crashing the app on boot.
 */
export function settingsProblem(settings: LlmSettings): string | null {
  const choice = choiceFor(settings.provider);
  if (settings.model.trim().length === 0) {
    return "Choose a model: the provider needs a model id and this field is empty.";
  }
  if (settings.provider === "chatgpt") {
    // A session, not a key: the answer comes from the stored sign-in, and the sentence names
    // the control that fixes it.
    return accountProblem(loadOpenAISession());
  }
  if (choice.needsKey && settings.apiKey.trim().length === 0) {
    // Only reachable for a kind a browser stored before the panel offered one choice, so the
    // sentence names the way out that the panel actually has: the Default provider.
    return `${choice.label} needs an API key. Add one, or switch to Default, which needs no account.`;
  }
  return null;
}

/**
 * A key as it may be shown: the last four characters, never the rest.
 *
 * `""` stays `""` (nothing to show), and a short key is masked entirely rather than printed
 * in full — "the last four characters" of a six-character string is most of it.
 */
export function redactKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.length <= 8) return "…";
  return `…${trimmed.slice(-4)}`;
}

/** The provider the Default choice builds: same-origin proxy, deployment key added server-side. */
function defaultProvider(model: string): LLMProvider {
  // No key: the request goes to this app's own origin, and the proxy in front of it
  // (`src/lib/openrouter-proxy.ts`) adds the deployment's. Sending an empty bearer here
  // instead would be a header that means "authenticated as nobody".
  return new OpenAICompatibleProvider({
    apiKey: "",
    model,
    baseUrl: OPENROUTER_PROXY_PATH,
    id: "openrouter",
    // Free-tier models are rate limited hard; a shorter budget fails honestly instead of
    // holding a chat turn open for minutes.
    timeoutMs: 120_000,
  });
}

/**
 * The provider a signed-in ChatGPT account builds.
 *
 * Two things are deliberate:
 *
 * - **The token source reads storage on every call**, so a refresh that happened in another tab
 *   (or in the settings panel) is picked up without rebuilding the session. The provider is
 *   built once per agent session; the credential it uses is not.
 * - **A refresh is attempted only when the token is stale**, and the result is written back
 *   before it is used. A dead refresh token clears the session, so the next `settingsProblem`
 *   says "sign in" rather than the run failing with a 401 halfway through a turn.
 */
function chatgptProvider(model: string): LLMProvider {
  return new OpenAICodexProvider({
    model,
    id: "chatgpt",
    tokens: {
      token: async () => {
        const store = browserSessionStore();
        const current = loadOpenAISession(store);
        if (current === null) {
          throw new Error(
            "You are not signed in with a ChatGPT account. Sign in from Settings → AI, or switch to Default, which needs no account.",
          );
        }
        if (!needsRefresh(current)) {
          return { accessToken: current.accessToken, accountId: current.accountId };
        }
        const outcome = await refreshOpenAISession(current, store);
        if (outcome.kind === "refreshed") {
          return { accessToken: outcome.session.accessToken, accountId: outcome.session.accountId };
        }
        if (outcome.kind === "reauthenticate") {
          clearOpenAISession(store);
          throw new Error(`${outcome.reason} Sign in again from Settings → AI.`);
        }
        // `retry`: the token has not expired yet in the common case, so the request is still
        // worth attempting with it rather than failing the turn on a transient refresh error.
        return { accessToken: current.accessToken, accountId: current.accountId };
      },
    },
  });
}

/** The provider these settings describe. Throws only when `settingsProblem` would have spoken. */
export function createProvider(settings: LlmSettings): LLMProvider {
  const model = settings.model.trim();
  switch (settings.provider) {
    case "demo":
      return createDemoProvider();
    case "default":
      return defaultProvider(model);
    case "openai":
      return new OpenAICompatibleProvider({ apiKey: settings.apiKey.trim(), model });
    case "anthropic":
      return new AnthropicProvider({ apiKey: settings.apiKey.trim(), model });
    case "chatgpt":
      return chatgptProvider(model);
    default:
      // Unreachable through the type; kept so a restored object cannot crash the app. It gets the
      // Default provider, because that is the only choice the panel offers.
      return defaultProvider(choiceFor(settings.provider).defaultModel);
  }
}

/**
 * What is written to `localStorage`.
 *
 * Written by hand rather than by dropping the object in: a stored snapshot must not silently
 * acquire a field (a base URL, a token, a session id) just because someone widened
 * `LlmSettings` later. The key is included because the setting is useless without it, and it
 * is the one secret this app keeps — stated here and in the panel's own copy.
 */
export function serializeSettings(settings: LlmSettings): string {
  return JSON.stringify({ v: 1, provider: settings.provider, model: settings.model, apiKey: settings.apiKey });
}

/**
 * A settings object from whatever was in storage.
 *
 * Tolerant by design: a corrupt or older value falls back to the default provider instead of
 * throwing on boot. An unknown `provider` string is *not* trusted, because a typo in storage
 * would otherwise select a provider that does not exist.
 *
 * A kind that the panel no longer offers (`demo`, `openai`, `anthropic`) *is* kept: it was chosen
 * deliberately, and rewriting it to Default would send a stored key's owner to a different API
 * than the one they configured. The panel shows the choice in force even when it offers only the
 * Default one, so this state is visible rather than silent.
 */
export function parseStoredSettings(raw: string | null): LlmSettings {
  const fallback = defaultSettings();
  if (raw === null || raw.trim().length === 0) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (typeof parsed !== "object" || parsed === null) return fallback;
  const record = parsed as Record<string, unknown>;
  const kind = record.provider;
  const provider: ProviderKind =
    kind === "demo" || kind === "default" || kind === "openai" || kind === "anthropic"
      ? kind
      : fallback.provider;
  const model = typeof record.model === "string" && record.model.trim().length > 0 ? record.model : choiceFor(provider).defaultModel;
  const apiKey = typeof record.apiKey === "string" ? record.apiKey : "";
  return { provider, model, apiKey };
}
