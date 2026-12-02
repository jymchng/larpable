/**
 * The follow-up queue (PRD 06 §5.9–5.10) and the submission metadata on the transcript.
 *
 * Properties asserted on the controller the panel drives: a message typed during a run is
 * queued, never merged; the queue drains strictly FIFO and only after the running turn has fully
 * ended; Stop pauses a non-empty queue; a new message or Resume unpauses it; reset forgets it.
 */

import { describe, expect, it } from "vitest";

import { beginTurn, initialChat, type ChatState } from "../src/ui/chat";
import {
  createChatController,
  type ChatQueueState,
  type ChatTurnOutcome,
  type ChatTurnRequest,
} from "../src/ui/chat-controller";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function tick(): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, 0);
  });
}

const DONE: ChatTurnOutcome = { stop: "complete", reason: "Done." };

/** A controller whose turns each wait on their own gate, recorded in order. */
function harness() {
  const turns: { request: ChatTurnRequest; gate: Deferred<ChatTurnOutcome> }[] = [];
  let ids = 0;
  let clock = 1000;
  const controller = createChatController({
    sendTurn: (request) => {
      const gate = deferred<ChatTurnOutcome>();
      turns.push({ request, gate });
      return gate.promise;
    },
    nextId: () => {
      ids += 1;
      return `u${String(ids)}`;
    },
    now: () => {
      clock += 1;
      return clock;
    },
  });
  const prompts = () => turns.map((turn) => turn.request.prompt);
  const texts = () => controller.queue().items.map((item) => item.submission.text);
  const users = (state: ChatState = controller.state()) => state.entries.filter((entry) => entry.kind === "user");
  return { controller, turns, prompts, texts, users };
}

describe("chat queue", () => {
  it("submit starts when idle, queues while running, and ignores blank text", () => {
    const { controller, prompts, texts } = harness();
    expect(controller.submit({ text: "   " })).toBe("ignored");
    expect(controller.submit({ text: " first " })).toBe("started");
    expect(controller.submit({ text: "second" })).toBe("queued");
    expect(controller.submit({ text: "\n" })).toBe("ignored");
    expect(prompts()).toEqual(["first"]);
    expect(texts()).toEqual(["second"]);
    const [item] = controller.queue().items;
    expect(item).toMatchObject({ id: "queued-1", createdAt: 1001 });
    expect(controller.queue().paused).toBe(false);
  });

  it("send(string|submission) routes through submit, so a send during a run is queued", () => {
    const { controller, prompts, texts } = harness();
    controller.send("one");
    controller.send({ text: "two", meta: { mode: "ask" } });
    expect(prompts()).toEqual(["one"]);
    expect(texts()).toEqual(["two"]);
  });

  it("drains strictly FIFO, one turn at a time, only after the turn has fully ended", async () => {
    const { controller, turns, prompts, texts, users } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.submit({ text: "c" });
    expect(texts()).toEqual(["b", "c"]);

    turns[0]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a", "b"]);
    expect(texts()).toEqual(["c"]);
    expect(controller.state().running).toBe(true);
    // The queued message became its own user entry, never merged into the first request.
    expect(users().map((entry) => entry.text)).toEqual(["a", "b"]);
    expect(turns[1]!.request.submission).toEqual({ text: "b" });

    turns[1]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a", "b", "c"]);
    expect(texts()).toEqual([]);

    turns[2]!.gate.resolve(DONE);
    await tick();
    expect(controller.state().running).toBe(false);
    expect(prompts()).toHaveLength(3);
  });

  it("does not start the next message synchronously inside the finishing turn", async () => {
    const { controller, turns, prompts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    const runningWhenEnded: boolean[] = [];
    controller.subscribe((state) => {
      if (!state.running) runningWhenEnded.push(prompts().length === 1);
    });
    turns[0]!.gate.resolve(DONE);
    await tick();
    // When the first turn's end was published, the second had not started yet.
    expect(runningWhenEnded[0]).toBe(true);
    expect(prompts()).toEqual(["a", "b"]);
  });

  it("drains after a turn that threw, too", async () => {
    const { controller, turns, prompts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    turns[0]!.gate.reject(new Error("provider down"));
    await tick();
    expect(prompts()).toEqual(["a", "b"]);
    expect(controller.state().entries.some((entry) => entry.kind === "notice" && entry.text === "provider down")).toBe(true);
  });

  it("stop() aborts the turn and pauses a non-empty queue; nothing drains until resumed", async () => {
    const { controller, turns, prompts, texts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.submit({ text: "c" });
    controller.stop();
    expect(turns[0]!.request.signal.aborted).toBe(true);
    expect(controller.queue().paused).toBe(true);
    expect(controller.state().running).toBe(false);

    // The aborted loop settles late: still paused, nothing starts.
    turns[0]!.gate.resolve({ stop: "cancelled", reason: "You cancelled this run." });
    await tick();
    expect(prompts()).toEqual(["a"]);
    expect(texts()).toEqual(["b", "c"]);

    controller.resumeQueue();
    expect(controller.queue().paused).toBe(false);
    expect(prompts()).toEqual(["a", "b"]);
    expect(texts()).toEqual(["c"]);
    turns[1]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a", "b", "c"]);
  });

  it("stop() with an empty queue does not pause it", () => {
    const { controller } = harness();
    controller.submit({ text: "a" });
    controller.stop();
    expect(controller.queue()).toEqual({ items: [], paused: false });
  });

  it("stop() while idle changes nothing, paused queue included", async () => {
    const { controller, turns } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.stop();
    turns[0]!.gate.resolve(DONE);
    await tick();
    const before = controller.queue();
    controller.stop();
    expect(controller.queue()).toBe(before);
    expect(controller.queue().paused).toBe(true);
  });

  it("a new submit after Stop unpauses: it runs first, then the queue drains behind it", async () => {
    const { controller, turns, prompts, texts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.stop();
    expect(controller.queue().paused).toBe(true);

    expect(controller.submit({ text: "new" })).toBe("started");
    expect(controller.queue().paused).toBe(false);
    expect(prompts()).toEqual(["a", "new"]);
    expect(texts()).toEqual(["b"]);

    // The stale first turn settling does not disturb the new one nor drain early.
    turns[0]!.gate.resolve({ stop: "cancelled", reason: "x" });
    await tick();
    expect(prompts()).toEqual(["a", "new"]);

    turns[1]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a", "new", "b"]);
  });

  it("resumeQueue while a turn runs only unpauses; the drain waits for the turn", async () => {
    const { controller, turns, prompts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.stop();
    controller.submit({ text: "c" }); // starts, unpauses
    controller.stop(); // pauses again (b is queued)
    controller.submit({ text: "d" }); // starts
    controller.submit({ text: "e" }); // queued behind d
    controller.resumeQueue();
    expect(prompts()).toEqual(["a", "c", "d"]);
    turns[2]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a", "c", "d", "b"]);
  });

  it("resumeQueue with nothing queued is harmless", () => {
    const { controller, prompts } = harness();
    controller.resumeQueue();
    expect(prompts()).toEqual([]);
    expect(controller.queue()).toEqual({ items: [], paused: false });
  });

  it("updateQueued replaces the submission, ignoring blank text and unknown ids", () => {
    const { controller, texts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.submit({ text: "c" });
    const [b] = controller.queue().items;
    controller.updateQueued(b!.id, { text: "B!", meta: { mode: "plan" } });
    expect(texts()).toEqual(["B!", "c"]);
    expect(controller.queue().items[0]).toMatchObject({ id: b!.id, createdAt: b!.createdAt, submission: { meta: { mode: "plan" } } });
    controller.updateQueued(b!.id, { text: "   " });
    expect(texts()).toEqual(["B!", "c"]);
    controller.updateQueued("nope", { text: "z" });
    expect(texts()).toEqual(["B!", "c"]);
  });

  it("an edited queued message runs with its latest text and payload", async () => {
    const { controller, turns } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b", payload: 1 });
    controller.updateQueued(controller.queue().items[0]!.id, { text: "b2", payload: 2 });
    turns[0]!.gate.resolve(DONE);
    await tick();
    expect(turns[1]!.request.prompt).toBe("b2");
    expect(turns[1]!.request.submission.payload).toBe(2);
  });

  it("removeQueued drops one item; unknown ids are a no-op", () => {
    const { controller, texts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.submit({ text: "c" });
    controller.removeQueued(controller.queue().items[0]!.id);
    expect(texts()).toEqual(["c"]);
    controller.removeQueued("nope");
    expect(texts()).toEqual(["c"]);
  });

  it("moveQueued reorders within bounds and ignores out-of-range moves and unknown ids", async () => {
    const { controller, texts, turns, prompts } = harness();
    controller.submit({ text: "a" });
    for (const text of ["b", "c", "d"]) controller.submit({ text });
    const ids = controller.queue().items.map((item) => item.id);
    controller.moveQueued(ids[2]!, -1);
    expect(texts()).toEqual(["b", "d", "c"]);
    controller.moveQueued(ids[0]!, 1);
    expect(texts()).toEqual(["d", "b", "c"]);
    controller.moveQueued(ids[1]!, 1); // c is already last
    expect(texts()).toEqual(["d", "b", "c"]);
    controller.moveQueued(ids[1]!, -1);
    controller.moveQueued(ids[1]!, -1);
    expect(texts()).toEqual(["c", "d", "b"]);
    const before = controller.queue();
    controller.moveQueued(ids[1]!, -1); // already first
    controller.moveQueued("nope", 1);
    expect(controller.queue()).toBe(before);

    turns[0]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a", "c"]);
  });

  it("clearQueue empties and unpauses", async () => {
    const { controller, turns, prompts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.stop();
    controller.clearQueue();
    expect(controller.queue()).toEqual({ items: [], paused: false });
    turns[0]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a"]);
  });

  it("reset() clears the queue, aborts the turn, and nothing drains afterwards", async () => {
    const { controller, turns, prompts } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.reset();
    expect(turns[0]!.request.signal.aborted).toBe(true);
    expect(controller.queue()).toEqual({ items: [], paused: false });
    expect(controller.state().entries).toHaveLength(0);
    turns[0]!.gate.resolve(DONE);
    await tick();
    expect(prompts()).toEqual(["a"]);
    expect(controller.state().entries).toHaveLength(0);
  });

  it("reset() while idle clears a paused queue", async () => {
    const { controller, turns } = harness();
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.stop();
    turns[0]!.gate.resolve(DONE);
    await tick();
    controller.reset();
    expect(controller.queue()).toEqual({ items: [], paused: false });
  });

  it("publishes every queue change to subscribers until they unsubscribe", () => {
    const { controller } = harness();
    const seen: ChatQueueState[] = [];
    const unsubscribe = controller.subscribeQueue((queue) => seen.push(queue));
    controller.submit({ text: "a" });
    controller.submit({ text: "b" });
    controller.submit({ text: "c" });
    controller.stop();
    expect(seen.map((queue) => [queue.items.length, queue.paused])).toEqual([
      [1, false],
      [2, false],
      [2, true],
    ]);
    unsubscribe();
    controller.clearQueue();
    expect(seen).toHaveLength(3);
  });
});

describe("turn notices and user-entry metadata", () => {
  it("notice() appends a notice entry with the given tone while the turn runs", () => {
    const { controller, turns } = harness();
    controller.submit({ text: "a" });
    turns[0]!.request.notice?.("warn", "src/big.ts was too large to include.");
    turns[0]!.request.notice?.("info", "Second.");
    const notices = controller.state().entries.filter((entry) => entry.kind === "notice");
    expect(notices).toEqual([
      expect.objectContaining({ kind: "notice", tone: "warn", text: "src/big.ts was too large to include." }),
      expect.objectContaining({ kind: "notice", tone: "info", text: "Second." }),
    ]);
    expect(new Set(notices.map((entry) => entry.id)).size).toBe(2);
    expect(controller.state().running).toBe(true);
  });

  it("notice() and onEvent() after the turn settled are ignored", async () => {
    const { controller, turns } = harness();
    controller.submit({ text: "a" });
    controller.stop();
    const count = controller.state().entries.length;
    turns[0]!.request.notice?.("error", "late");
    turns[0]!.request.onEvent({ type: "text", delta: "late text", iteration: 1 });
    expect(controller.state().entries).toHaveLength(count);
    turns[0]!.gate.resolve(DONE);
    await tick();
    expect(controller.state().entries).toHaveLength(count);
  });

  it("the submission's meta (attachments, mode) lands on the user entry, and the request carries the submission", () => {
    const { controller, turns, users } = harness();
    const attachments = [{ name: "App.tsx", path: "src/App.tsx", kind: "workspace-file" as const }];
    const submission = { text: "  explain  ", payload: { anything: true }, meta: { attachments, mode: "ask" as const } };
    controller.submit(submission);
    expect(users()[0]).toEqual({ kind: "user", id: "u1", text: "explain", attachments, mode: "ask" });
    expect(turns[0]!.request.submission).toBe(submission);
    expect(turns[0]!.request.prompt).toBe("explain");
  });

  it("a submission without meta gives a plain user entry", () => {
    const { controller, users } = harness();
    controller.submit({ text: "hi" });
    expect(users()[0]).toEqual({ kind: "user", id: "u1", text: "hi" });
  });
});

describe("beginTurn meta", () => {
  it("omits empty attachments and an unset mode", () => {
    const state = beginTurn(initialChat(), "hi", "u1", { attachments: [] });
    expect(state.entries[0]).toEqual({ kind: "user", id: "u1", text: "hi" });
    expect(state.running).toBe(true);
    expect(beginTurn(initialChat(), "hi", "u1").entries[0]).toEqual({ kind: "user", id: "u1", text: "hi" });
  });

  it("keeps non-empty attachments and a set mode", () => {
    const attachments = [{ name: "docs", path: "docs", kind: "workspace-directory" as const }, { name: "notes.txt", kind: "local-file" as const }];
    const entry = beginTurn(initialChat(), "hi", "u1", { attachments, mode: "plan" }).entries[0];
    expect(entry).toEqual({ kind: "user", id: "u1", text: "hi", attachments, mode: "plan" });
  });

  it("keeps a mode without attachments", () => {
    expect(beginTurn(initialChat(), "hi", "u1", { mode: "ask" }).entries[0]).toEqual({ kind: "user", id: "u1", text: "hi", mode: "ask" });
  });
});
