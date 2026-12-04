/**
 * The app side of the capture channel (PRD 07 §18.5).
 *
 * `public/preview-capture-shim.js` posts console and network facts from inside the preview document;
 * this listens for them, validates them, and keeps a bounded recent history for the agent's tools.
 *
 * ## Why origin *and* source are both checked
 *
 * `postMessage` is addressed to a window, not to a sender, so any frame on the page can send anything
 * it likes to `window`. Checking only `event.origin` would accept a message from any same-origin
 * context, and the preview frame is same-origin by construction. So the sender must also be a frame
 * this bridge knows about — the same two-part rule `src/gateway/ws-bridge.ts` uses for WebSocket
 * opens. A message that fails either check is dropped without a reply: telling an untrusted sender
 * why it was rejected is free information.
 *
 * ## Why nothing is stored before it is cleaned
 *
 * The page is untrusted input. `parseCaptureMessage` redacts and bounds as it parses, so a secret
 * never reaches this buffer in the first place — anything later (a tool, a panel, a log) then cannot
 * leak it by forgetting to clean.
 */

import {
  CONSOLE_LIMIT,
  CaptureBuffer,
  NETWORK_LIMIT,
  countErrors,
  describeConsole,
  describeNetwork,
  failedRequests,
  parseCaptureMessage,
  type ConsoleEntry,
  type NetworkEntry,
} from "./capture";

/** The message type the shim posts. Distinct from `larpable:ws:open` so the two cannot be confused. */
export const CAPTURE_MESSAGE = "larpable:capture";

/** The fence page-authored text is wrapped in, matching `SNAPSHOT_FENCE` in the browser tools. */
export const CAPTURE_FENCE = "﹏page-content";

export interface CaptureBridgeOptions {
  /** The window to listen on (the app window; injected for tests). */
  window: Window;
  /** The app's own origin. Messages from anywhere else are dropped. */
  appOrigin: string;
  /**
   * Whether a `MessageEventSource` is a preview frame this app owns. The bridge supplies this so a
   * same-origin frame that is *not* a preview (an iframe the page itself added) cannot report.
   */
  trusted: (source: MessageEventSource | null) => boolean;
  /** Secrets to redact by exact value, in addition to the patterns. */
  secrets?: () => readonly string[];
}

export interface CaptureBridge {
  /** Console entries, oldest first. */
  console(): readonly ConsoleEntry[];
  /** Network entries, oldest first. */
  network(): readonly NetworkEntry[];
  /** The facts §18.5's transcript line wants. */
  summary(): { console: number; errors: number; requests: number; failed: number };
  /**
   * A tool-ready console description. `resolveSource` maps a generated location to a source one
   * (PRD 07 P6); return null when the build shipped no usable map, and the generated location stands.
   */
  describeConsole(limit?: number, resolveSource?: (source: string) => string | null): string;
  /**
   * The distinct `source` strings the console has reported, so a caller can load the maps they need.
   *
   * Separate from `describeConsole` because the two must happen at different times: maps have to be
   * fetched *before* the render that builds the description, and a synchronous describe cannot start a
   * fetch. Reporting the sources is how a caller knows what to prefetch.
   */
  consoleSources(): readonly string[];
  describeNetwork(limit?: number): string;
  /**
   * Be told when an entry arrives (or the history is cleared), so a panel can re-render.
   *
   * The bridge is fed by `window` message events, which no React tree observes: without this, a panel
   * that read `console()` during render is frozen at whatever existed at its first render. The console
   * buffer fills correctly the whole time — the bug is invisible unless something asks again, which is
   * exactly what the live probe showed (five minutes of "logged nothing" while the page was logging).
   *
   * Returns an unsubscribe function. Listeners are called *after* the buffer is updated, so a listener
   * that reads `console()` sees the new entry.
   */
  subscribe(listener: () => void): () => void;
  /** Forget everything (a new page means the old history is about a different page). */
  clear(): void;
  /**
   * Start (or resume) listening for messages.
   *
   * Idempotent, and re-attachable after `dispose`. Both are load-bearing because of how React
   * StrictMode drives this object: it mounts the effect, runs its cleanup (which disposes the
   * bridge), then mounts again — **without recomputing the `useMemo` that created it**. So the same
   * instance must be able to listen again, and attaching twice must not record every line twice.
   *
   * Measured 2026-12-05 in the real app: without this, the preview frame was trusted, the shim was
   * installed, and the browser delivered `larpable:capture` from the right origin, yet the Console
   * panel reported "the page has logged nothing" — the listener had been removed and never restored.
   */
  attach(): void;
  /** Stop listening. Entries already kept stay; `clear()` is what forgets them. */
  dispose(): void;
}

export function createCaptureBridge(options: CaptureBridgeOptions): CaptureBridge {
  const consoleBuffer = new CaptureBuffer<ConsoleEntry>(CONSOLE_LIMIT);
  const networkBuffer = new CaptureBuffer<NetworkEntry>(NETWORK_LIMIT);
  // A Set, and iterated over a copy, so a listener that unsubscribes itself during the notification
  // (React does exactly this on unmount) cannot mutate the set being walked.
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) {
      // One listener throwing must not stop the others, and must not take down the message handler:
      // the buffer is already updated, and the other panels still need their render.
      try {
        listener();
      } catch {
        // swallowed deliberately; see above
      }
    }
  };

  const listener = (event: MessageEvent): void => {
    if (event.origin !== options.appOrigin) return;
    // A message with no source cannot have come from a frame, so it is never a preview. Checked here
    // rather than left to `trusted`, because a trust predicate that only looks at `Set.has` would
    // accept null if null were ever a member — and the cost of being explicit is one comparison.
    if (event.source === null) return;
    if (!options.trusted(event.source)) return;
    const data = event.data as { type?: unknown } | null;
    if (data === null || typeof data !== "object" || data.type !== CAPTURE_MESSAGE) return;
    // The shim uses `kind` because `type` is taken by the envelope.
    const kind = (data as { kind?: unknown }).kind;
    const entry = parseCaptureMessage(
      { ...(data as Record<string, unknown>), type: kind },
      options.secrets?.() ?? [],
    );
    if (entry === null) return;
    if ("level" in entry) consoleBuffer.push(entry);
    else networkBuffer.push(entry);
    notify();
  };

  // Attached at creation, so an existing caller that never calls `attach()` keeps listening. The
  // flag makes both directions idempotent: `attach()` twice adds nothing, `dispose()` twice is safe.
  let attached = false;
  const attach = (): void => {
    if (attached) return;
    attached = true;
    options.window.addEventListener("message", listener as EventListener);
  };
  attach();

  return {
    console: () => consoleBuffer.list(),
    network: () => networkBuffer.list(),
    summary: () => ({
      console: consoleBuffer.size,
      errors: countErrors(consoleBuffer.list()),
      requests: networkBuffer.size,
      failed: failedRequests(networkBuffer.list()).length,
    }),
    describeConsole: (limit?: number, resolveSource?: (source: string) => string | null) =>
      describeConsole(consoleBuffer.list(), CAPTURE_FENCE, limit, resolveSource),
    consoleSources: () => {
      const seen = new Set<string>();
      for (const entry of consoleBuffer.list()) if (entry.source !== null) seen.add(entry.source);
      return [...seen];
    },
    describeNetwork: (limit?: number) =>
      describeNetwork(networkBuffer.list(), CAPTURE_FENCE, limit),
    clear: () => {
      // A navigation means the old entries are about a different page; keeping them would let a tool
      // report a failure from a document that is no longer showing.
      consoleBuffer.clear();
      networkBuffer.clear();
      notify();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    attach,
    dispose: () => {
      if (!attached) return;
      attached = false;
      options.window.removeEventListener("message", listener as EventListener);
    },
  };
}
