/**
 * The chat, driven without React.
 *
 * `src/ui/chat.ts` folds one event into one state; something has to own the *turn*: start it,
 * hand the loop an `AbortSignal`, fold every event while it runs, and turn whatever happened
 * (a clean stop, a cancellation, a thrown provider error) into a finished transcript. That is
 * this file, and it is deliberately not a hook: the acceptance run and the unit tests drive
 * the same object the panel subscribes to, so "Stop cancels the run" is asserted on the thing
 * the button actually calls.
 *
 * Three behaviours are load-bearing:
 *
 * - **One turn at a time.** A second `send()` while running is ignored rather than queued:
 *   `AgentSession.send` throws on a concurrent call, and two interleaved turns on one guest
 *   would mix their tool calls in the transcript.
 * - **Cancellation is a first-class ending.** `stop()` aborts the signal and the turn settles
 *   with a visible notice; an abort that arrives after the turn finished does nothing.
 * - **A thrown error ends the turn too.** If `sendTurn` rejects (a provider that cannot be
 *   constructed, a bug in the loop), the transcript gets a notice instead of a spinner that
 *   never stops.
 */

import type { AgentEvent, AgentStopReason } from "@/agent/loop";
import {
  applyAgentEvent,
  beginTurn,
  claimNotice,
  endTurn,
  initialChat,
  type ChatState,
  type ChatUserEntry,
} from "@/ui/chat";

/** What a finished turn reports back: how it stopped, why, and what the claims check found. */
export interface ChatTurnOutcome {
  stop: AgentStopReason;
  /** One sentence from the loop, already in the product's voice. */
  reason: string;
  /** The claims check's verdict, when the caller ran one. */
  claim?: { ok: boolean; summary: string };
}

/**
 * One message for the agent (PRD 06 §5.9): the text as the user typed it, and an opaque payload
 * the host resolves when the turn *starts* (attachments, mode) — so a queued message still sends
 * the latest version of an attached file.
 */
export interface ChatSubmission<P = unknown> {
  text: string;
  payload?: P;
  /** Shown on the user's transcript entry. */
  meta?: Pick<ChatUserEntry, "attachments" | "mode">;
}

/** A message waiting for the running turn to end (§5.10). */
export interface ChatQueueItem<P = unknown> {
  id: string;
  submission: ChatSubmission<P>;
  createdAt: number;
}

export interface ChatQueueState<P = unknown> {
  items: readonly ChatQueueItem<P>[];
  /** Set after Stop: queued messages wait until the user resumes or sends. */
  paused: boolean;
}

export interface ChatTurnRequest {
  prompt: string;
  /** The submission this turn runs, payload included. */
  submission: ChatSubmission;
  signal: AbortSignal;
  /** Every loop event, as it happens. */
  onEvent: (event: AgentEvent) => void;
  /** Add a notice to the transcript for this turn (e.g. what could not be attached in full). */
  notice?: (tone: "info" | "warn" | "error", text: string) => void;
}

export interface ChatControllerDeps {
  sendTurn: (request: ChatTurnRequest) => Promise<ChatTurnOutcome>;
  /**
   * Called when a turn starts; its `end` when the turn has fully unwound. The app passes
   * `startBackgroundTurn` (`src/agent/background.ts`): a Web Lock while running, a title marker
   * when a turn ends while the page is hidden.
   */
  background?: () => { end(stop: AgentStopReason): void };
  /** Id source for the user's entry. Injected so a test can be deterministic. */
  nextId?: () => string;
  now?: () => number;
}

export interface ChatController {
  state(): ChatState;
  subscribe(listener: (state: ChatState) => void): () => void;
  /** Start a turn. Ignored while one is running, or when the text is blank. */
  send(text: string | ChatSubmission): void;
  /**
   * Run now when idle; otherwise queue it behind the running turn. Never merges a queued
   * message into the active request (§5.10). Returns where it went.
   */
  submit(submission: ChatSubmission): "started" | "queued" | "ignored";
  queue(): ChatQueueState;
  subscribeQueue(listener: (queue: ChatQueueState) => void): () => void;
  updateQueued(id: string, submission: ChatSubmission): void;
  removeQueued(id: string): void;
  moveQueued(id: string, delta: -1 | 1): void;
  clearQueue(): void;
  /** After Stop: start the next queued message (if idle) and keep draining. */
  resumeQueue(): void;
  /** Abort the turn in flight and pause the queue. Safe when nothing is running. */
  stop(): void;
  /** Forget the transcript, keeping the controller. */
  reset(): void;
  /** The signal of the turn in flight, so a test can assert that Stop aborted it. */
  activeSignal(): AbortSignal | null;
}

let fallbackSequence = 0;

export function createChatController(deps: ChatControllerDeps): ChatController {
  let state = initialChat();
  /**
   * The turn in flight. `settled` is what keeps Stop's immediate notice and the loop's own
   * ending from both landing: whichever happens first closes the turn, and the other is a
   * no-op. Without it a cancelled turn shows "You cancelled this run." twice.
   */
  let active: { controller: AbortController; settled: boolean } | null = null;
  const listeners = new Set<(state: ChatState) => void>();
  const queueListeners = new Set<(queue: ChatQueueState) => void>();
  let queue: ChatQueueState = { items: [], paused: false };
  const now = deps.now ?? Date.now;
  let queueSequence = 0;
  let noticeSequence = 0;

  function publishQueue(next: ChatQueueState): void {
    queue = next;
    for (const listener of queueListeners) listener(queue);
  }

  /** Start the next queued message when idle and not paused. Deterministic: strict FIFO. */
  function drain(): void {
    if (state.running || active !== null || queue.paused) return;
    const [next, ...rest] = queue.items;
    if (next === undefined) return;
    publishQueue({ ...queue, items: rest });
    start(next.submission);
  }

  const nextId = deps.nextId ?? (() => {
    fallbackSequence += 1;
    return `user-${String(fallbackSequence)}`;
  });

  function publish(next: ChatState): void {
    state = next;
    for (const listener of listeners) listener(state);
  }

  function finish(outcome: ChatTurnOutcome): void {
    let next = endTurn(state, { stop: outcome.stop, detail: outcome.reason });
    if (outcome.claim !== undefined) {
      const notice = claimNotice(outcome.claim.ok, outcome.claim.summary);
      if (notice !== null) next = { ...next, entries: [...next.entries, notice] };
    }
    publish(next);
  }

  function start(submission: ChatSubmission): void {
    const prompt = submission.text.trim();
    const turn = { controller: new AbortController(), settled: false };
    active = turn;
    publish(beginTurn(state, prompt, nextId(), submission.meta ?? {}));
    let background: { end(stop: AgentStopReason): void } | null = null;
    try {
      background = deps.background?.() ?? null;
    } catch {
      // Keeping the page awake is a nicety; a turn must never fail because of it.
    }

    const settle = (outcome: ChatTurnOutcome) => {
      if (turn.settled) return;
      turn.settled = true;
      finish(outcome);
    };

    void (async () => {
      try {
        const outcome = await deps.sendTurn({
          prompt,
          submission,
          signal: turn.controller.signal,
          onEvent: (event) => {
            if (turn.settled) return;
            publish(applyAgentEvent(state, event));
          },
          notice: (tone, text) => {
            if (turn.settled) return;
            noticeSequence += 1;
            publish({ ...state, entries: [...state.entries, { kind: "notice", id: `turn-notice-${String(noticeSequence)}`, tone, text }] });
          },
        });
        settle(outcome);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        settle({
          stop: turn.controller.signal.aborted ? "cancelled" : "provider-error",
          reason: turn.controller.signal.aborted ? "You cancelled this run." : message,
        });
      } finally {
        if (active === turn) active = null;
        // Released only now, when the loop has actually unwound (after Stop, tools are still
        // being killed until this point). The stop reason is whatever the transcript shows.
        try {
          background?.end(turn.controller.signal.aborted ? "cancelled" : (state.lastStop ?? "complete"));
        } catch {
          // As above.
        }
        // The next queued message starts only after this turn has fully ended.
        queueMicrotask(drain);
      }
    })();
  }

  const api: ChatController = {
    state() {
      return state;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    send(text) {
      api.submit(typeof text === "string" ? { text } : text);
    },

    submit(submission) {
      if (submission.text.trim().length === 0) return "ignored";
      if (state.running || active !== null) {
        queueSequence += 1;
        publishQueue({ ...queue, items: [...queue.items, { id: `queued-${String(queueSequence)}`, submission, createdAt: now() }] });
        return "queued";
      }
      // A new message from the user after Stop is an explicit go-ahead for the queue too.
      if (queue.paused) publishQueue({ ...queue, paused: false });
      start(submission);
      return "started";
    },

    queue() {
      return queue;
    },

    subscribeQueue(listener) {
      queueListeners.add(listener);
      return () => {
        queueListeners.delete(listener);
      };
    },

    updateQueued(id, submission) {
      if (submission.text.trim().length === 0) return;
      publishQueue({ ...queue, items: queue.items.map((item) => (item.id === id ? { ...item, submission } : item)) });
    },

    removeQueued(id) {
      publishQueue({ ...queue, items: queue.items.filter((item) => item.id !== id) });
    },

    moveQueued(id, delta) {
      const index = queue.items.findIndex((item) => item.id === id);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= queue.items.length) return;
      const items = [...queue.items];
      const [moved] = items.splice(index, 1);
      items.splice(target, 0, moved as ChatQueueItem);
      publishQueue({ ...queue, items });
    },

    clearQueue() {
      publishQueue({ items: [], paused: false });
    },

    resumeQueue() {
      publishQueue({ ...queue, paused: false });
      drain();
    },

    stop() {
      const turn = active;
      if (turn === null) return;
      if (queue.items.length > 0) publishQueue({ ...queue, paused: true });
      turn.controller.abort();
      active = null;
      // Immediate, so the button does what it says; the loop's own ending is then suppressed
      // by `settled`, because a second notice for one cancellation reads like two runs.
      if (!turn.settled) {
        turn.settled = true;
        publish(endTurn(state, { stop: "cancelled", detail: "You cancelled this run." }));
      }
    },

    reset() {
      publishQueue({ items: [], paused: false });
      if (active !== null) {
        active.settled = true;
        active.controller.abort();
        active = null;
      }
      publish(initialChat());
    },

    activeSignal() {
      return active?.controller.signal ?? null;
    },
  };
  return api;
}
