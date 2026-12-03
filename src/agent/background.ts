/**
 * Keeping an agent turn alive while the person is in another app or tab.
 *
 * Two small things around every running turn, both feature-detected and both no-ops outside a
 * browser:
 *
 * - **A Web Lock is held for the duration of the turn.** Chromium's freezing and discarding
 *   heuristics leave alone a page that holds a Web Lock (the same exemption as an open
 *   IndexedDB transaction), so a backgrounded tab running the agent is not frozen mid-turn by
 *   "Energy Saver"/tab freezing, and is less likely to be discarded. It is a best-effort hint:
 *   Firefox and Safari have no such policy, and a mobile OS that suspends the whole browser
 *   ignores it. The lock is shared-mode, so other tabs are never blocked by it, and it is
 *   released the moment the turn ends — an idle page is freezable as usual.
 * - **A finished turn is announced while the page is hidden.** The tab title gets a marker
 *   ("✓ Done — …") that is removed when the page is visible again, and a system notification
 *   is shown only if the person has *already* granted permission — this never asks.
 */

import type { AgentStopReason } from "./loop";

/** The subset of `LockManager` used. */
export interface LockManagerLike {
  request(name: string, options: { mode: "shared" | "exclusive" }, callback: () => Promise<void>): Promise<unknown>;
}

/** The subset of `Document` used. */
export interface BackgroundDocument {
  readonly visibilityState: string;
  title: string;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface BackgroundEnvironment {
  locks: LockManagerLike | null;
  document: BackgroundDocument | null;
  /** Show a system notification. Only provided when permission is already granted. */
  notify: ((title: string, body: string) => void) | null;
}

export interface BackgroundTurn {
  /** The turn ended (however it ended). Releases the lock; marks the title if hidden. Idempotent. */
  end(stop: AgentStopReason): void;
}

export const AGENT_TURN_LOCK = "larpable-agent-turn";
export const DONE_MARKER = "✓ Done — ";
export const STOPPED_MARKER = "! Stopped — ";
const MARKERS = [DONE_MARKER, STOPPED_MARKER];

export function browserBackgroundEnvironment(): BackgroundEnvironment {
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { locks?: LockManagerLike });
  const locks = nav?.locks !== undefined && typeof nav.locks.request === "function" ? nav.locks : null;
  const doc = typeof document === "undefined" ? null : document;
  return { locks, document: doc, notify: grantedNotifier() };
}

function grantedNotifier(): BackgroundEnvironment["notify"] {
  if (typeof Notification === "undefined") return null;
  return (title, body) => {
    // Read at the moment of use: permission may have been granted or revoked since.
    if (Notification.permission !== "granted") return;
    try {
      new Notification(title, { body, tag: AGENT_TURN_LOCK });
    } catch {
      // Android Chrome only allows notifications from a service worker; the title marker stays.
    }
  };
}

/** Strip any marker this module added, so markers never stack. */
export function unmarkedTitle(title: string): string {
  for (const marker of MARKERS) if (title.startsWith(marker)) return title.slice(marker.length);
  return title;
}

/** Title-marker cleanup for the document, so a new turn (or coming back) removes the old one. */
let clearMarker: (() => void) | null = null;

export function startBackgroundTurn(env: BackgroundEnvironment = browserBackgroundEnvironment()): BackgroundTurn {
  clearMarker?.();

  let release: (() => void) | null = null;
  if (env.locks !== null) {
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      // The callback's promise is the lock's lifetime. Failure (no lock support in this
      // context, an opaque origin) only means the page is not protected from freezing.
      void env.locks.request(AGENT_TURN_LOCK, { mode: "shared" }, async () => await held).catch(() => undefined);
    } catch {
      release = null;
    }
  }

  let ended = false;
  return {
    end(stop) {
      if (ended) return;
      ended = true;
      release?.();
      release = null;

      const doc = env.document;
      if (doc === null || doc.visibilityState !== "hidden") return;
      const done = stop === "complete";
      const base = unmarkedTitle(doc.title);
      doc.title = `${done ? DONE_MARKER : STOPPED_MARKER}${base}`;
      env.notify?.(
        done ? "Larpable: the agent has finished" : "Larpable: the agent stopped",
        done ? "Your request is done. Come back to see the result." : "The run did not finish. Come back to see why.",
      );

      const onVisible = (): void => {
        if (doc.visibilityState === "hidden") return;
        clear();
      };
      const clear = (): void => {
        doc.removeEventListener("visibilitychange", onVisible);
        doc.title = unmarkedTitle(doc.title);
        if (clearMarker === clear) clearMarker = null;
      };
      clearMarker = clear;
      doc.addEventListener("visibilitychange", onVisible);
    },
  };
}
