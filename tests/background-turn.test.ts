/**
 * The agent keeps working while the person is in another app or tab.
 *
 * Everything here runs against fakes: a fake document whose visibility the test flips, a fake
 * Web Lock manager, a fake `fetch` whose SSE stream the test can kill, and fake timers. What is
 * asserted:
 *
 * (a) nothing aborts when the page is hidden — tools and the provider keep running;
 * (b) the Web Lock is held exactly while a turn runs, and released after it (and after Stop);
 * (c) a provider stream that dies while the page is hidden is re-requested once on return,
 *     with the transcript so far, and finished tool calls are not run again;
 * (d) the "Done" title marker is set when a turn ends while hidden, and cleared on return;
 * plus the awake-time budget: a frozen gap is not charged to a timeout, a hidden one is.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeEnvironment } from "../src/env/fake-environment";
import { ProcessRegistry } from "../src/agent/tools/processes";
import { defineTool, success, type AgentTool, type ToolContext } from "../src/agent/tools/types";
import { runAgentLoop, type AgentEvent } from "../src/agent/loop";
import { createPageLifecycle, type LifecycleDocument } from "../src/agent/page-lifecycle";
import {
  AGENT_TURN_LOCK,
  DONE_MARKER,
  STOPPED_MARKER,
  startBackgroundTurn,
  type BackgroundEnvironment,
  type LockManagerLike,
} from "../src/agent/background";
import { awakeTimeout } from "../src/lib/awake-timer";
import { OpenAICompatibleProvider } from "../src/llm/openai";
import { createChatController } from "../src/ui/chat-controller";
import { applyAgentEvent, initialChat } from "../src/ui/chat";

/** A document whose visibility the test controls. */
class FakeDocument implements LifecycleDocument {
  visibilityState: "visible" | "hidden" = "visible";
  title = "Larpable";
  readonly #listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, listener: () => void): void {
    const set = this.#listeners.get(type) ?? new Set();
    set.add(listener);
    this.#listeners.set(type, set);
  }
  removeEventListener(type: string, listener: () => void): void {
    this.#listeners.get(type)?.delete(listener);
  }
  dispatch(type: string): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener();
  }
  hide(): void {
    this.visibilityState = "hidden";
    this.dispatch("visibilitychange");
  }
  show(): void {
    this.visibilityState = "visible";
    this.dispatch("visibilitychange");
  }
  listenerCount(type: string): number {
    return this.#listeners.get(type)?.size ?? 0;
  }
}

/** A Web Lock manager that records which locks are held right now. */
class FakeLocks implements LockManagerLike {
  held = 0;
  requests: { name: string; mode: string }[] = [];
  async request(name: string, options: { mode: "shared" | "exclusive" }, callback: () => Promise<void>): Promise<unknown> {
    this.requests.push({ name, mode: options.mode });
    this.held += 1;
    try {
      return await callback();
    } finally {
      this.held -= 1;
    }
  }
}

async function readyContext(): Promise<ToolContext> {
  const environment = new FakeEnvironment({ tree: {} });
  await environment.initialize();
  return { environment, root: environment.workspacePath, build: null, netlify: null, preview: null, processes: new ProcessRegistry() };
}

function probeTool(name: string, run: () => Promise<ReturnType<typeof success>>): AgentTool {
  return defineTool(
    { name, description: `test tool ${name}`, readOnly: false, parameters: { type: "object", description: "none", properties: {}, required: [] } },
    run,
  );
}

const flush = async (): Promise<void> => {
  for (let index = 0; index < 5; index += 1) await new Promise<void>((done) => setTimeout(done, 0));
};

/** An SSE `Response` the test writes into, and can kill like a mobile OS kills a socket. */
function controllableStream(): { response: Response; send: (payload: unknown) => void; end: () => void; die: () => void } {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const encoder = new TextEncoder();
  return {
    response: new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    send: (payload) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)),
    end: () => {
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
    die: () => controller.error(new TypeError("network error")),
  };
}

function sseResponse(payloads: unknown[]): Response {
  const text = payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const toolCallTurn = (id: string, name: string) => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: "{}" } }] } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
];
const textTurn = (text: string) => [
  { choices: [{ delta: { content: text } }] },
  { choices: [{ delta: {}, finish_reason: "stop" }] },
];

afterEach(() => {
  vi.useRealTimers();
});

describe("(a) a hidden page keeps working", () => {
  it("does not abort the provider or a tool when the page is hidden mid-turn", async () => {
    const doc = new FakeDocument();
    const lifecycle = createPageLifecycle(doc);
    const signals: AbortSignal[] = [];
    let release!: () => void;
    const tool = probeTool("slow", async () => {
      await new Promise<void>((done) => {
        release = done;
      });
      return success("built");
    });
    const requests: string[] = [];
    const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      requests.push(typeof init?.body === "string" ? init.body : "");
      return sseResponse(requests.length === 1 ? toolCallTurn("c1", "slow") : textTurn("All done."));
    }) as typeof fetch;

    const run = runAgentLoop({
      provider: new OpenAICompatibleProvider({ apiKey: "k", model: "m", fetch: fetcher }),
      tools: [tool],
      context: await readyContext(),
      messages: [{ role: "user", content: "go" }],
      lifecycle,
    });

    await flush();
    doc.hide();
    doc.dispatch("freeze");
    await flush();
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    release();
    const result = await run;

    expect(result.stop).toBe("complete");
    expect(result.text).toContain("All done.");
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
  });
});

describe("(b) the Web Lock is held only while a turn runs", () => {
  it("acquires a shared lock at turn start and releases it when the turn ends", async () => {
    const locks = new FakeLocks();
    const doc = new FakeDocument();
    const env: BackgroundEnvironment = { locks, document: doc, notify: null };
    let finishTurn!: () => void;
    const controller = createChatController({
      background: () => startBackgroundTurn(env),
      sendTurn: async () => {
        await new Promise<void>((done) => {
          finishTurn = done;
        });
        return { stop: "complete", reason: "done" };
      },
    });

    expect(locks.held).toBe(0);
    controller.send("build it");
    await flush();
    expect(locks.held).toBe(1);
    expect(locks.requests).toEqual([{ name: AGENT_TURN_LOCK, mode: "shared" }]);

    finishTurn();
    await flush();
    expect(locks.held).toBe(0);
    expect(controller.state().running).toBe(false);
  });

  it("releases the lock after Stop, once the turn has unwound", async () => {
    const locks = new FakeLocks();
    const env: BackgroundEnvironment = { locks, document: new FakeDocument(), notify: null };
    const controller = createChatController({
      background: () => startBackgroundTurn(env),
      sendTurn: async ({ signal }) => {
        await new Promise<void>((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return { stop: "complete", reason: "unreachable" };
      },
    });
    controller.send("build it");
    await flush();
    expect(locks.held).toBe(1);
    controller.stop();
    await flush();
    expect(locks.held).toBe(0);
  });

  it("works without Web Locks (feature-detected)", async () => {
    const turn = startBackgroundTurn({ locks: null, document: null, notify: null });
    expect(() => turn.end("complete")).not.toThrow();
  });
});

describe("(c) a stream that dies while hidden resumes on return", () => {
  it("re-requests the model once with the transcript, without re-running finished tools", async () => {
    const doc = new FakeDocument();
    const lifecycle = createPageLifecycle(doc);
    let toolRuns = 0;
    const tool = probeTool("write_thing", async () => {
      toolRuns += 1;
      return success("wrote it");
    });

    const bodies: { messages: { role: string; tool_call_id?: string }[] }[] = [];
    let dying: ReturnType<typeof controllableStream> | null = null;
    const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}") as (typeof bodies)[number]);
      if (bodies.length === 1) return sseResponse(toolCallTurn("call_1", "write_thing"));
      if (bodies.length === 2) {
        dying = controllableStream();
        dying.send({ choices: [{ delta: { content: "Half a sen" } }] });
        return dying.response;
      }
      return sseResponse(textTurn("Finished after reconnecting."));
    }) as typeof fetch;

    const events: AgentEvent[] = [];
    const run = runAgentLoop({
      provider: new OpenAICompatibleProvider({ apiKey: "k", model: "m", fetch: fetcher }),
      tools: [tool],
      context: await readyContext(),
      messages: [{ role: "user", content: "go" }],
      lifecycle,
      onEvent: (event) => events.push(event),
    });

    await flush();
    expect(bodies).toHaveLength(2);
    // The person switches apps; the OS kills the socket.
    doc.hide();
    (dying as ReturnType<typeof controllableStream> | null)?.die();
    await flush();
    // While hidden nothing is re-sent and the run has not ended.
    expect(bodies).toHaveLength(2);
    expect(events.some((event) => event.type === "stop")).toBe(false);

    doc.show();
    const result = await run;

    expect(result.stop).toBe("complete");
    expect(toolRuns).toBe(1);
    expect(bodies).toHaveLength(3);
    // The re-sent request carries the finished tool call's result.
    expect(bodies[2]?.messages.some((message) => message.role === "tool" && message.tool_call_id === "call_1")).toBe(true);
    expect(events.filter((event) => event.type === "resumed")).toHaveLength(1);
    expect(events.some((event) => event.type === "retry")).toBe(false);

    // The transcript shows a quiet note, not an error, and not the half sentence twice.
    let chat = initialChat();
    for (const event of events) chat = applyAgentEvent(chat, event);
    const notices = chat.entries.filter((entry) => entry.kind === "notice");
    expect(notices).toEqual([expect.objectContaining({ tone: "info", text: "Reconnected — continuing." })]);
    const replies = chat.entries.filter((entry) => entry.kind === "assistant");
    expect(replies.map((entry) => entry.kind === "assistant" && entry.text)).toEqual(["Finished after reconnecting."]);
  });

  it("bounds resumes: a provider that keeps failing in the background still ends the run", async () => {
    const doc = new FakeDocument();
    const lifecycle = createPageLifecycle(doc);
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      doc.hide();
      queueMicrotask(() => doc.show());
      throw new TypeError("network error");
    }) as typeof fetch;
    const result = await runAgentLoop({
      provider: new OpenAICompatibleProvider({ apiKey: "k", model: "m", fetch: fetcher }),
      tools: [],
      context: await readyContext(),
      messages: [{ role: "user", content: "go" }],
      lifecycle,
      maxResumes: 1,
      providerRetries: 0,
    });
    expect(result.stop).toBe("provider-error");
    expect(calls).toBe(2);
  });

  it("a failure while visible the whole time is an ordinary retry, not a resume", async () => {
    const lifecycle = createPageLifecycle(new FakeDocument());
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("network error");
      return sseResponse(textTurn("ok"));
    }) as typeof fetch;
    const events: AgentEvent[] = [];
    const result = await runAgentLoop({
      provider: new OpenAICompatibleProvider({ apiKey: "k", model: "m", fetch: fetcher }),
      tools: [],
      context: await readyContext(),
      messages: [{ role: "user", content: "go" }],
      lifecycle,
      onEvent: (event) => events.push(event),
    });
    expect(result.stop).toBe("complete");
    expect(events.filter((event) => event.type === "retry")).toHaveLength(1);
    expect(events.some((event) => event.type === "resumed")).toBe(false);
  });

  it("Stop while waiting for the page to come back cancels the run", async () => {
    const doc = new FakeDocument();
    const abort = new AbortController();
    const fetcher = (async () => {
      doc.hide();
      throw new TypeError("network error");
    }) as typeof fetch;
    const run = runAgentLoop({
      provider: new OpenAICompatibleProvider({ apiKey: "k", model: "m", fetch: fetcher }),
      tools: [],
      context: await readyContext(),
      messages: [{ role: "user", content: "go" }],
      lifecycle: createPageLifecycle(doc),
      signal: abort.signal,
    });
    await flush();
    abort.abort();
    expect((await run).stop).toBe("cancelled");
  });
});

describe("(d) a turn that finishes while hidden marks the tab title", () => {
  it("sets the Done marker while hidden and clears it when the page is visible again", () => {
    const doc = new FakeDocument();
    const notify = vi.fn();
    doc.hide();
    startBackgroundTurn({ locks: null, document: doc, notify }).end("complete");
    expect(doc.title).toBe(`${DONE_MARKER}Larpable`);
    expect(notify).toHaveBeenCalledTimes(1);

    doc.show();
    expect(doc.title).toBe("Larpable");
    expect(doc.listenerCount("visibilitychange")).toBe(0);
  });

  it("marks a turn that did not complete differently, never stacks markers, and leaves a visible page alone", () => {
    const doc = new FakeDocument();
    startBackgroundTurn({ locks: null, document: doc, notify: null }).end("complete");
    expect(doc.title).toBe("Larpable");

    doc.hide();
    startBackgroundTurn({ locks: null, document: doc, notify: null }).end("provider-error");
    expect(doc.title).toBe(`${STOPPED_MARKER}Larpable`);
    // A new turn clears the old marker before it starts.
    const next = startBackgroundTurn({ locks: null, document: doc, notify: null });
    expect(doc.title).toBe("Larpable");
    next.end("complete");
    expect(doc.title).toBe(`${DONE_MARKER}Larpable`);
    doc.show();
    expect(doc.title).toBe("Larpable");
  });
});

describe("awake-time budgets", () => {
  it("charges time a hidden (throttled) page spends, but not a frozen gap", () => {
    vi.useFakeTimers();
    const fired = vi.fn();
    awakeTimeout(fired, 10_000);
    vi.advanceTimersByTime(5_000);
    // The page is frozen for ten minutes: no timer runs, then the clock jumps.
    vi.setSystemTime(Date.now() + 600_000);
    vi.advanceTimersByTime(1_000);
    expect(fired).not.toHaveBeenCalled();
    // The tick that woke after the freeze is not charged; the remaining 5 s of awake time are.
    vi.advanceTimersByTime(4_000);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it("still fires on time for a page that is merely throttled (one wake a minute)", () => {
    vi.useFakeTimers();
    const fired = vi.fn();
    awakeTimeout(fired, 120_000, { stepMs: 60_000 });
    vi.advanceTimersByTime(120_000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it("cancels", () => {
    vi.useFakeTimers();
    const fired = vi.fn();
    const cancel = awakeTimeout(fired, 1_000);
    cancel();
    vi.advanceTimersByTime(5_000);
    expect(fired).not.toHaveBeenCalled();
  });
});
