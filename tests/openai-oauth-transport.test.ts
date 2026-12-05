/**
 * The Responses-API transport, the same-origin proxy and the loopback relay.
 *
 * These are the three pieces that talk to something outside the page, so each test here asserts a
 * property that a mistake would make *silent*:
 *
 * - the provider sends the two auth headers, `store: false`, and the tool-call round trip in the
 *   shape the endpoint accepted (measured, `docs/openai-oauth.md` §3);
 * - the proxy forwards an allow-list and never a wildcard, because it is the piece that could
 *   become an open relay for a page on this origin;
 * - the relay binds loopback, accepts one callback with the right `state`, and refuses everything
 *   else — it is an unauthenticated port for a few seconds, so "refuses" is the feature.
 */

import { createServer } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { OpenAICodexProvider, describeCodexFailure, toResponsesInput } from "../src/llm/openai-codex";
import type { ConversationMessage, ToolDefinition } from "../src/llm/types";
import {
  FORWARDED_REQUEST_HEADERS,
  OPENAI_CODEX_PROXY_PATH,
  OPENAI_CODEX_ROUTES,
  forwardedRequestHeaders,
  openAICodexProxyRules,
  upstreamFor,
} from "../src/lib/openai-codex-proxy";
import { isAllowedOrigin, startLoginRelay } from "../src/lib/openai-oauth-relay";

const TOKEN = { accessToken: "access-token", accountId: "account-id" };

function sse(chunks: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(chunks));
      controller.close();
    },
  });
}

/** A fetch that records what it was asked to send and answers with the given stream. */
function recordingFetch(body: string, init: { status?: number; contentType?: string } = {}) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetcher = ((input: RequestInfo | URL, settings?: RequestInit) => {
    calls.push({ url: String(input), init: settings });
    const status = init.status ?? 200;
    return Promise.resolve(
      new Response(sse(body), {
        status,
        headers: { "content-type": init.contentType ?? "text/event-stream" },
      }),
    );
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

const TOOLS: readonly ToolDefinition[] = [
  {
    name: "list_files",
    description: "List files in a directory",
    readOnly: true,
    parameters: { type: "object", description: "args", properties: { path: { type: "string", description: "dir" } }, required: ["path"] },
  },
];

describe("the Responses transport", () => {
  it("sends the bearer, the account id and the protocol headers, with store:false", async () => {
    const { calls, fetcher } = recordingFetch('data: {"type":"response.completed"}\n\n');
    const provider = new OpenAICodexProvider({ model: "gpt-6.2-sol", tokens: { token: async () => TOKEN }, fetch: fetcher });

    await provider.generate([{ role: "user", content: "hi" }], []);

    const [call] = calls;
    expect(call?.url).toBe(`${OPENAI_CODEX_PROXY_PATH}/responses`);
    const headers = call?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer access-token");
    expect(headers["chatgpt-account-id"]).toBe("account-id");
    expect(headers["openai-beta"]).toBe("responses=experimental");
    // Measured: a request without this is a 400 `Store must be set to false`.
    const sent = JSON.parse(String(call?.init?.body)) as Record<string, unknown>;
    expect(sent.store).toBe(false);
    expect(sent.stream).toBe(true);
    expect(sent.model).toBe("gpt-6.2-sol");
  });

  it("streams text deltas to the caller and reports usage", async () => {
    const body = [
      'data: {"type":"response.output_text.delta","delta":"Hel"}',
      'data: {"type":"response.output_text.delta","delta":"lo"}',
      'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":11,"output_tokens":2}}}',
      "",
    ].join("\n\n");
    const { fetcher } = recordingFetch(body);
    const seen: string[] = [];
    const provider = new OpenAICodexProvider({ model: "m", tokens: { token: async () => TOKEN }, fetch: fetcher });

    const response = await provider.generate([{ role: "user", content: "hi" }], [], { onText: (delta) => seen.push(delta) });

    expect(response.text).toBe("Hello");
    expect(seen).toEqual(["Hel", "lo"]);
    expect(response.finishReason).toBe("stop");
    expect(response.usage).toEqual({ inputTokens: 11, outputTokens: 2 });
  });

  it("collects a tool call from the item events, including the authoritative done arguments", async () => {
    const body = [
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"list_files","arguments":""}}',
      'data: {"type":"response.function_call_arguments.delta","item":{"id":"fc_1"},"delta":"{\\"path\\":"}',
      'data: {"type":"response.function_call_arguments.delta","item":{"id":"fc_1"},"delta":"\\"/workspace\\"}"}',
      'data: {"type":"response.function_call_arguments.done","arguments":"{\\"path\\":\\"/workspace\\"}","item":{"id":"fc_1"}}',
      'data: {"type":"response.output_item.done","item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"list_files","arguments":"{\\"path\\":\\"/workspace\\"}"}}',
      'data: {"type":"response.completed","response":{"status":"completed"}}',
      "",
    ].join("\n\n");
    const { fetcher } = recordingFetch(body);
    const provider = new OpenAICodexProvider({ model: "m", tokens: { token: async () => TOKEN }, fetch: fetcher });

    const response = await provider.generate([{ role: "user", content: "list" }], TOOLS);

    expect(response.toolCalls).toEqual([{ id: "call_1", name: "list_files", arguments: '{"path":"/workspace"}' }]);
    expect(response.finishReason).toBe("tool_calls");
  });

  it("reports an in-stream failure as a request error rather than an empty answer", async () => {
    const body = 'data: {"type":"error","message":"the model is unavailable"}\n\n';
    const { fetcher } = recordingFetch(body);
    const provider = new OpenAICodexProvider({ model: "m", tokens: { token: async () => TOKEN }, fetch: fetcher });
    await expect(provider.generate([{ role: "user", content: "hi" }], [])).rejects.toThrow(/model is unavailable/);
  });

  it("does not refresh or store anything itself: the token source is the only credential path", async () => {
    const token = vi.fn(async () => TOKEN);
    const { fetcher } = recordingFetch('data: {"type":"response.completed"}\n\n');
    const provider = new OpenAICodexProvider({ model: "m", tokens: { token }, fetch: fetcher });
    await provider.generate([{ role: "user", content: "a" }], []);
    await provider.generate([{ role: "user", content: "b" }], []);
    // Asked before each request, so a refresh that happened in between is picked up.
    expect(token).toHaveBeenCalledTimes(2);
  });

  it("surfaces the endpoint's own `detail`, which is where a model error actually lives", () => {
    // Measured body: `error.message` is null and `detail` holds the sentence, so the generic
    // OpenAI failure reader would report "HTTP 400" with nothing actionable.
    const sentence = describeCodexFailure(
      JSON.stringify({
        detail: "The 'gpt-5' model is not supported when using Codex with a ChatGPT account.",
        error: { type: "invalid_request_error", code: "model_not_found", message: null },
      }),
      400,
    );
    expect(sentence).toContain("not supported when using Codex");
    expect(sentence).toContain("model_not_found");
    // An HTML page from a host with no proxy is named as such, the way the OpenRouter failure is.
    expect(describeCodexFailure("<!doctype html><html></html>", 404)).toMatch(/no proxy/);
    expect(describeCodexFailure("", 500)).toBe("HTTP 500");
  });
});

describe("the conversation translation", () => {
  it("lifts the system message into instructions", () => {
    // The endpoint takes one `instructions`; leaving the system message in `input` as well would
    // duplicate it, and the model would see the prompt twice.
    const { instructions, input } = toResponsesInput([
      { role: "system", content: "You are terse." },
      { role: "user", content: "hi" },
    ]);
    expect(instructions).toBe("You are terse.");
    expect(input).toEqual([{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }]);
  });

  it("keeps an assistant message AND its tool calls, keyed by the same call id", () => {
    const messages: ConversationMessage[] = [
      { role: "user", content: "list" },
      { role: "assistant", content: "Looking.", toolCalls: [{ id: "call_1", name: "list_files", arguments: '{"path":"/"}' }] },
      { role: "tool", toolCallId: "call_1", name: "list_files", content: "a\nb", isError: false },
    ];
    const { input } = toResponsesInput(messages);
    expect(input[1]).toEqual({ type: "message", role: "assistant", content: [{ type: "output_text", text: "Looking." }] });
    expect(input[2]).toEqual({ type: "function_call", name: "list_files", arguments: '{"path":"/"}', call_id: "call_1" });
    expect(input[3]).toEqual({ type: "function_call_output", call_id: "call_1", output: "a\nb" });
  });
});

describe("the same-origin proxy", () => {
  it("serves three routes and refuses everything else", () => {
    expect(Object.keys(OPENAI_CODEX_ROUTES).sort()).toEqual(["/models", "/oauth/token", "/responses"]);
    expect(upstreamFor(`${OPENAI_CODEX_PROXY_PATH}/responses`)?.origin).toBe("https://chatgpt.com/backend-api/codex");
    expect(upstreamFor(`${OPENAI_CODEX_PROXY_PATH}/oauth/token`)?.origin).toBe("https://auth.openai.com");
    // The property that stops this being an open relay: no wildcard, no path traversal.
    for (const path of [
      `${OPENAI_CODEX_PROXY_PATH}/`,
      `${OPENAI_CODEX_PROXY_PATH}/chat/completions`,
      `${OPENAI_CODEX_PROXY_PATH}/../../backend-api/other`,
      `${OPENAI_CODEX_PROXY_PATH}/responses/extra`,
      "/api/openrouter/chat/completions",
    ]) {
      expect(upstreamFor(path), path).toBeNull();
    }
  });

  it("forwards an allow-list of headers, so a page cannot smuggle one upstream", () => {
    const source = {
      get: (name: string) =>
        ({
          authorization: "Bearer abc",
          "chatgpt-account-id": "acct",
          "content-type": "application/json",
          // Everything below must not survive the allow-list.
          cookie: "session=secret",
          host: "evil.example",
          "x-forwarded-for": "10.0.0.1",
        })[name] ?? null,
    };
    const forwarded = forwardedRequestHeaders(source);
    expect(forwarded).toEqual({
      authorization: "Bearer abc",
      "chatgpt-account-id": "acct",
      "content-type": "application/json",
    });
    for (const forbidden of ["cookie", "host", "x-forwarded-for"]) {
      expect(FORWARDED_REQUEST_HEADERS).not.toContain(forbidden);
    }
  });

  it("installs one proxy rule per route, each on the upstream's own host", () => {
    const rules = openAICodexProxyRules();
    expect(Object.keys(rules).sort()).toEqual(
      [`${OPENAI_CODEX_PROXY_PATH}/models`, `${OPENAI_CODEX_PROXY_PATH}/oauth/token`, `${OPENAI_CODEX_PROXY_PATH}/responses`].sort(),
    );
    for (const rule of Object.values(rules)) {
      // A virtual host routes on `Host`; `localhost:5173` would reach the wrong one.
      expect(rule.changeOrigin).toBe(true);
      expect(rule.secure).toBe(true);
    }
    expect(rules[`${OPENAI_CODEX_PROXY_PATH}/responses`]?.target).toBe("https://chatgpt.com/backend-api/codex");
  });
});

describe("the loopback relay", () => {
  const running: { close(): void }[] = [];
  afterEach(() => {
    for (const relay of running.splice(0)) relay.close();
  });

  it("accepts one callback with the right state, then answers the page's poll", async () => {
    const state = "state-".padEnd(32, "x");
    const relay = await startLoginRelay({ state, port: 0, timeoutMs: 5_000 });
    running.push(relay);
    const base = `http://127.0.0.1:${String(relay.port)}`;

    // The page's poll before the callback: "nothing yet", and no information about a sign-in.
    // A real browser always sends `Origin`, and the relay requires an allowed one.
    const before = await fetch(`${base}/result?state=${encodeURIComponent(state)}`, {
      headers: { origin: "http://localhost:5173" },
    });
    expect(await before.json()).toEqual({ done: false });

    const callback = await fetch(`${base}/auth/callback?code=the-code&state=${encodeURIComponent(state)}`);
    expect(callback.status).toBe(200);
    const page = await callback.text();
    // A fixed page: nothing from the query is echoed, so an error_description cannot be reflected.
    expect(page).toContain("Sign-in finished");
    expect(page).not.toContain("the-code");

    const result = await relay.result;
    expect(result).toMatchObject({ state, code: "the-code" });

    const after = await fetch(`${base}/result?state=${encodeURIComponent(state)}`, {
      headers: { origin: "http://localhost:5173" },
    });
    expect(await after.json()).toMatchObject({ done: true, code: "the-code" });
  });

  it("refuses a callback with the wrong state, and refuses a second one", async () => {
    const state = "state-".padEnd(32, "y");
    const relay = await startLoginRelay({ state, port: 0, timeoutMs: 5_000 });
    running.push(relay);
    const base = `http://127.0.0.1:${String(relay.port)}`;

    const wrong = await fetch(`${base}/auth/callback?code=attacker&state=somebody-elses-state`);
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).not.toContain("attacker");

    await fetch(`${base}/auth/callback?code=first&state=${encodeURIComponent(state)}`);
    const second = await fetch(`${base}/auth/callback?code=second&state=${encodeURIComponent(state)}`);
    expect(second.status).toBe(400);
    expect(await relay.result).toMatchObject({ code: "first" });
  });

  it("does not hand the result to an origin that is not the app, and does not confirm a sign-in to one", async () => {
    const state = "state-".padEnd(32, "z");
    const relay = await startLoginRelay({ state, port: 0, timeoutMs: 5_000 });
    running.push(relay);
    const base = `http://127.0.0.1:${String(relay.port)}`;

    // A deployed page is *not* allowed: it would be a cross-site read of a local secret.
    expect(isAllowedOrigin("https://larpable.netlify.app")).toBe(false);
    expect(isAllowedOrigin(null)).toBe(false);
    expect(isAllowedOrigin("")).toBe(false);
    expect(isAllowedOrigin("not a url")).toBe(false);
    // Any loopback origin on any port, because the dev server chooses its own port and a fixed
    // list silently broke sign-in on every other one.
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:5173", "http://127.0.0.1:5199", "http://localhost:4173", "http://[::1]:5173"]) {
      expect(isAllowedOrigin(origin), origin).toBe(true);
    }
    // A website's origin is never loopback, so the cross-site case stays refused.
    expect(isAllowedOrigin("http://localhost.evil.example")).toBe(false);
    expect(isAllowedOrigin("https://127.0.0.1.evil.example")).toBe(false);

    const refused = await fetch(`${base}/result?state=${encodeURIComponent(state)}`, {
      headers: { origin: "https://larpable.netlify.app" },
    });
    expect(refused.status).toBe(403);
    // And a wrong state from an allowed origin is indistinguishable from "nothing yet", so the
    // response says nothing about whether a sign-in is in flight.
    const wrongState = await fetch(`${base}/result?state=${"z".repeat(32)}`, {
      headers: { origin: "http://localhost:5173" },
    });
    expect(await wrongState.json()).toEqual({ done: false });
  });

  it("binds loopback only, never the network", async () => {
    // The property is asserted on the source rather than by connecting from another interface,
    // because a test cannot depend on one existing.
    const source = await import("node:fs").then((fs) => fs.readFileSync(new URL("../src/lib/openai-oauth-relay.ts", import.meta.url), "utf8"));
    expect(source).toContain('input.host ?? "127.0.0.1"');
    expect(source).not.toMatch(/listen\([^)]*"0\.0\.0\.0"/);
  });

  it("reports a port already in use as a sentence, not a crash", async () => {
    const blocker = createServer(() => undefined);
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    const address = blocker.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    try {
      await expect(startLoginRelay({ state: "s".repeat(32), port, timeoutMs: 1_000 })).rejects.toThrow(/already in use/);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});
