/**
 * The ChatGPT-backed OpenAI provider: the **Responses** API as `chatgpt.com/backend-api/codex`
 * serves it, authenticated with a signed-in user's OAuth access token.
 *
 * This is a different transport from `openai.ts`, not a variant of it, and the differences are
 * the reason it is its own file:
 *
 * - **Responses, not Chat Completions.** The conversation is a flat `input` array of *items*
 *   (`message`, `function_call`, `function_call_output`) rather than a list of role/content
 *   messages with `tool_calls` on the assistant turn. The translation below is the whole job.
 * - **Two auth headers.** `Authorization: Bearer <token>` **and** `chatgpt-account-id: <uuid>`.
 *   The account id is not derivable from the access token; it comes from the id_token and is
 *   carried on the session (`src/llm/openai-oauth.ts`).
 * - **The token is not the caller's to manage.** A provider is asked to generate; refreshing a
 *   token is a thing that must happen *before* the request and only when the token is stale,
 *   and it changes state the provider does not own. So the provider takes a
 *   {@link TokenSource} — one call that yields a usable token — and never refreshes or stores
 *   anything itself. That also keeps it testable with no clock and no storage.
 * - **`store: false`.** The subscription path is used under the user's own account, so the
 *   conversation is not retained server-side on our instruction.
 *
 * Every shape here was measured against the live endpoint and is recorded, with the exact
 * event names and status codes, in `docs/openai-oauth.md` §3.
 */

import {
  LLMRequestError,
  type ConversationMessage,
  type GenerateOptions,
  type LLMProvider,
  type LLMResponse,
  type ToolCallRequest,
  type ToolDefinition,
} from "./types";
import { parsePayload, readSse } from "./sse";
import { describeFailure } from "./openai";

/**
 * What the provider needs to make one request. One method, so a caller that has a static
 * token and a caller that refreshes on demand are interchangeable.
 */
export interface TokenSource {
  /** A usable bearer and account id, refreshed first if the source says it is stale. */
  token(): Promise<{ accessToken: string; accountId: string; sessionId?: string }>;
}

export interface OpenAICodexOptions {
  /** Where `/responses` lives. Same-origin by default; see `OPENAI_CODEX_RESPONSES_PATH`. */
  baseUrl?: string;
  model: string;
  tokens: TokenSource;
  /** Injected for tests; defaults to the platform fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /**
   * `originator` and `session_id` are protocol headers the endpoint expects. They are
   * identifiers, not secrets: the CLI sends `codex_cli_rs`, and a stable per-conversation
   * `session_id` is what the endpoint uses to group a turn.
   */
  originator?: string;
  sessionId?: string;
  /** Provider id for logs and errors. */
  id?: string;
}

/**
 * One event in the Responses stream. Only the fields read below are typed; the rest is
 * ignored rather than modelled, because the API grows fields faster than this file should.
 */
interface ResponsesEvent {
  type?: string;
  delta?: string;
  arguments?: string;
  item?: {
    type?: string;
    id?: string;
    call_id?: string;
    name?: string;
    arguments?: string;
  };
  response?: {
    usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number };
    error?: { message?: string; code?: string } | null;
    status?: string;
    incomplete_details?: { reason?: string } | null;
  };
  message?: string;
}

/** An item in the Responses `input` array. */
type InputItem =
  | { type: "message"; role: "user" | "assistant" | "system"; content: { type: "input_text" | "output_text"; text: string }[] }
  | { type: "function_call"; name: string; arguments: string; call_id: string }
  | { type: "function_call_output"; call_id: string; output: string };

export class OpenAICodexProvider implements LLMProvider {
  readonly id: string;
  readonly model: string;

  readonly #baseUrl: string;
  readonly #tokens: TokenSource;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #originator: string;
  readonly #sessionId: string;

  constructor(options: OpenAICodexOptions) {
    this.id = options.id ?? "chatgpt";
    this.model = options.model;
    this.#baseUrl = (options.baseUrl ?? "/api/openai-codex").replace(/\/+$/, "");
    this.#tokens = options.tokens;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? 180_000;
    this.#originator = options.originator ?? "larpable";
    this.#sessionId = options.sessionId ?? randomSessionId();
  }

  async generate(
    messages: readonly ConversationMessage[],
    tools: readonly ToolDefinition[],
    options: GenerateOptions = {},
  ): Promise<LLMResponse> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.#timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

    // Before the request, not during it: an expired bearer must not become a 401 that looks
    // like a rejected account.
    let credential: { accessToken: string; accountId: string; sessionId?: string };
    try {
      credential = await this.#tokens.token();
    } catch (cause) {
      throw new LLMRequestError(this.id, cause instanceof Error ? cause.message : String(cause));
    }

    const { instructions, input } = toResponsesInput(messages);
    const body: Record<string, unknown> = {
      model: this.model,
      instructions,
      input,
      stream: true,
      store: false,
      // Measured: accepted, and it is what tells the endpoint to run tools rather than
      // narrate them.
      tool_choice: "auto",
      parallel_tool_calls: false,
    };
    if (tools.length > 0) {
      body.tools = tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        strict: false,
        parameters: tool.parameters,
      }));
    }
    if (options.maxTokens !== undefined) body.max_output_tokens = options.maxTokens;

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/responses`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${credential.accessToken}`,
          "chatgpt-account-id": credential.accountId,
          "openai-beta": "responses=experimental",
          originator: this.#originator,
          session_id: this.#sessionId,
          accept: "text/event-stream",
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (cause) {
      throw this.#transportError(cause, options.signal);
    }

    if (!response.ok) {
      throw new LLMRequestError(
        this.id,
        describeCodexFailure(await readFailureBody(response), response.status),
        response.status,
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || response.body === null) {
      return this.#readWholeBody(response, options);
    }

    const text: string[] = [];
    const calls = new Map<string, { callId: string; name: string; arguments: string }>();
    const order: string[] = [];
    let usage: { inputTokens?: number; outputTokens?: number } | undefined;
    let incomplete: string | null = null;
    let streamError: string | null = null;

    for await (const event of readSse(response.body)) {
      if ("done" in event) break;
      const payload = parsePayload<ResponsesEvent>(event.data);
      if (payload === null) continue;

      switch (payload.type) {
        case "response.output_text.delta":
          if (typeof payload.delta === "string" && payload.delta.length > 0) {
            text.push(payload.delta);
            options.onText?.(payload.delta);
          }
          break;
        case "response.output_item.added":
          if (payload.item?.type === "function_call") {
            const key = payload.item.id ?? payload.item.call_id ?? `call-${String(calls.size)}`;
            if (!calls.has(key)) order.push(key);
            calls.set(key, {
              callId: payload.item.call_id ?? "",
              name: payload.item.name ?? "",
              arguments: payload.item.arguments ?? "",
            });
          }
          break;
        case "response.function_call_arguments.delta": {
          // Deltas carry an `item_id` that matches the item's own `id`, so the lookup is exact.
          // Falling back to the last call keeps a server that omits `item_id` working.
          const key = typeof payload.item?.id === "string" ? payload.item.id : undefined;
          const entry =
            (key === undefined ? undefined : calls.get(key)) ??
            [...calls.values()].at(-1);
          if (entry !== undefined && typeof payload.delta === "string") entry.arguments += payload.delta;
          break;
        }
        case "response.function_call_arguments.done": {
          const entry = [...calls.values()].at(-1);
          if (entry !== undefined && typeof payload.arguments === "string") entry.arguments = payload.arguments;
          break;
        }
        case "response.output_item.done":
          if (payload.item?.type === "function_call") {
            // The `done` item is authoritative: it carries the complete arguments string even
            // when no deltas were emitted.
            const key = payload.item.id ?? payload.item.call_id ?? "call-0";
            const entry = calls.get(key) ?? { callId: payload.item.call_id ?? "", name: payload.item.name ?? "", arguments: "" };
            calls.set(key, {
              callId: payload.item.call_id ?? entry.callId,
              name: payload.item.name ?? entry.name,
              arguments: payload.item.arguments ?? entry.arguments,
            });
            if (!order.includes(key)) order.push(key);
          }
          break;
        case "response.completed": {
          const reported = payload.response?.usage;
          if (reported !== undefined) {
            usage = {
              ...(reported.input_tokens === undefined ? {} : { inputTokens: reported.input_tokens }),
              ...(reported.output_tokens === undefined ? {} : { outputTokens: reported.output_tokens }),
            };
          }
          if (payload.response?.status === "incomplete") {
            incomplete = payload.response.incomplete_details?.reason ?? "the response was incomplete";
          }
          break;
        }
        case "response.failed":
        case "error":
          streamError = payload.response?.error?.message ?? payload.message ?? "the response failed";
          break;
        default:
          break;
      }
    }

    const toolCalls: ToolCallRequest[] = order
      .map((key) => calls.get(key))
      .filter((call): call is { callId: string; name: string; arguments: string } => call !== undefined && call.name.length > 0)
      .map((call) => ({ id: call.callId, name: call.name, arguments: call.arguments }));

    if (options.signal?.aborted === true) {
      return { text: text.join(""), toolCalls, finishReason: "cancelled" };
    }
    if (streamError !== null) {
      // Text that did arrive is kept: a run that failed midway should not lose what the model
      // already said, and the loop reports the failure itself.
      throw new LLMRequestError(this.id, streamError);
    }

    return {
      text: text.join(""),
      toolCalls,
      finishReason:
        toolCalls.length > 0 ? "tool_calls" : incomplete !== null ? "length" : "stop",
      ...(usage === undefined ? {} : { usage }),
      ...(incomplete === null ? {} : { raw: { incomplete } }),
    };
  }

  /** Some proxies answer with a JSON body instead of a stream; reading it beats failing. */
  async #readWholeBody(response: Response, options: GenerateOptions): Promise<LLMResponse> {
    const payload = (await response.json().catch(() => null)) as
      | { output?: { type?: string; content?: { type?: string; text?: string }[]; name?: string; arguments?: string; call_id?: string }[]; usage?: { input_tokens?: number; output_tokens?: number }; status?: string }
      | null;
    if (payload === null) throw new LLMRequestError(this.id, "the response was neither an SSE stream nor JSON");
    const text = (payload.output ?? [])
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === "output_text" && typeof part.text === "string")
      .map((part) => part.text ?? "")
      .join("");
    if (text.length > 0) options.onText?.(text);
    const toolCalls: ToolCallRequest[] = (payload.output ?? [])
      .filter((item) => item.type === "function_call" && typeof item.name === "string")
      .map((item) => ({ id: item.call_id ?? "", name: item.name ?? "", arguments: item.arguments ?? "" }));
    return {
      text,
      toolCalls,
      finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
      ...(payload.usage === undefined
        ? {}
        : {
            usage: {
              ...(payload.usage.input_tokens === undefined ? {} : { inputTokens: payload.usage.input_tokens }),
              ...(payload.usage.output_tokens === undefined ? {} : { outputTokens: payload.usage.output_tokens }),
            },
          }),
    };
  }

  #transportError(cause: unknown, signal: AbortSignal | undefined): LLMRequestError {
    if (signal?.aborted === true) return new LLMRequestError(this.id, "the request was cancelled");
    if (cause instanceof Error && cause.name === "TimeoutError") {
      return new LLMRequestError(this.id, `no response within ${String(this.#timeoutMs)} ms`);
    }
    const message = cause instanceof Error ? cause.message : String(cause);
    return new LLMRequestError(this.id, `could not reach the ChatGPT endpoint (${message})`);
  }
}

/** A UUID, which is the shape the `session_id` header is measured to take. */
function randomSessionId(): string {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return "00000000-0000-4000-8000-000000000000";
  }
}

/**
 * Our provider-neutral conversation, as the Responses `input` array.
 *
 * The first system message becomes `instructions` — the endpoint takes one, and leaving a
 * system message in `input` as well would duplicate it. Assistant tool calls become
 * `function_call` items and tool results become `function_call_output` items, both keyed by
 * the **same `call_id`**, which is what lets the model match a result to its call. An
 * assistant message with both text and tool calls keeps the text as its own item first, so
 * nothing the model said is dropped.
 */
export function toResponsesInput(messages: readonly ConversationMessage[]): {
  instructions: string;
  input: InputItem[];
} {
  let instructions = "";
  const input: InputItem[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      instructions = instructions.length === 0 ? message.content : `${instructions}\n\n${message.content}`;
      continue;
    }
    if (message.role === "tool") {
      input.push({ type: "function_call_output", call_id: message.toolCallId, output: message.content });
      continue;
    }
    if (message.role === "assistant") {
      if (message.content.length > 0) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: message.content }],
        });
      }
      for (const call of message.toolCalls ?? []) {
        input.push({ type: "function_call", name: call.name, arguments: call.arguments, call_id: call.id });
      }
      continue;
    }
    input.push({ type: "message", role: "user", content: [{ type: "input_text", text: message.content }] });
  }
  return { instructions, input };
}

async function readFailureBody(response: Response): Promise<string> {
  return response.text().catch(() => "");
}

/**
 * A failure sentence for this endpoint, which explains itself in its own shape.
 *
 * Measured bodies look like `{"detail":"The 'gpt-5' model is not supported when using Codex
 * with a ChatGPT account.","error":{...,"code":"model_not_found"}}` — a `detail` plus a nested
 * `error`. The generic OpenAI `describeFailure` reads `error.message`, which this endpoint
 * leaves null, so the `detail` is what must be surfaced; otherwise a wrong model id reads as
 * "HTTP 400" and the user has nothing to act on.
 */
export function describeCodexFailure(body: string, status: number): string {
  const trimmed = body.trim();
  if (trimmed.length === 0) return `HTTP ${String(status)}`;
  const head = trimmed.slice(0, 64).toLowerCase();
  if (head.startsWith("<!doctype") || head.startsWith("<html")) {
    return (
      `HTTP ${String(status)} — the endpoint answered with an HTML page instead of JSON, so no API ` +
      `proxied the request. If this is /api/openai-codex, the deployment has no proxy for it ` +
      `(netlify/functions/openai-codex.ts); see docs/openai-oauth.md.`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return `HTTP ${String(status)} — ${oneLine(trimmed)}`;
  }
  if (typeof parsed !== "object" || parsed === null) return `HTTP ${String(status)}`;
  const record = parsed as Record<string, unknown>;
  const detail = typeof record.detail === "string" ? record.detail : "";
  const error = record.error;
  const nested =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : undefined;
  const message = nested === undefined ? "" : typeof nested.message === "string" ? nested.message : "";
  const code = nested === undefined ? "" : typeof nested.code === "string" ? nested.code : "";
  const sentence = detail.length > 0 ? detail : message.length > 0 ? message : "";
  const suffix = code.length > 0 ? ` (${code})` : "";
  if (sentence.length > 0) return `HTTP ${String(status)} — ${oneLine(sentence)}${suffix}`;
  return `HTTP ${String(status)}`;
}

function oneLine(value: string, limit = 300): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > limit ? `${collapsed.slice(0, limit)}…` : collapsed;
}
