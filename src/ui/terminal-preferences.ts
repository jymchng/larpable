/**
 * The terminal's text size: how big the user's own shell draws, kept in this browser.
 *
 * The pane's size was fixed in `terminal-panel.tsx` — 12.5 px, chosen for a 1440 px window —
 * which is the wrong number for a 4K screen and the wrong number for a laptop at arm's length.
 * The choice is a *preference about the app*, not a fact about a project (the same rule
 * `editor-preferences.ts` states), so it lives in its own localStorage key: a size chosen once
 * should not have to be chosen again when another project opens.
 *
 * Two rules, the same two `editor-preferences.ts` and `preferences.ts` keep:
 *
 * - **Nothing is trusted.** localStorage is user input. A stored value is validated on read and
 *   snapped to one of `TERMINAL_FONT_SIZES`, so a hand-edited, stale or truncated record can
 *   never leave the pane at a size its controls cannot show.
 * - **Nothing throws.** A refused read is the default; a refused write is a non-save. The session
 *   keeps working in memory either way (private mode, a full quota, a sandboxed frame).
 *
 * **Why the hook lives here, unlike `editor-preferences.ts`.** The terminal's own header and the
 * Settings page both change this one value, and they are two different parts of the tree with no
 * common owner that this change may edit. A module-level subscription keeps them honest — change
 * the size in the Settings sheet and the shell behind it re-flows immediately — without inventing
 * a React context, a store library or a prop drilled through the app shell. The pure functions
 * stay pure and exported, so the rules above are testable without a DOM.
 */

import { useSyncExternalStore } from "react";

/**
 * The sizes the Settings page offers and the terminal's own header steps through, and the only
 * values `parseTerminalFontSize` will return.
 *
 * It starts where the pane already was — 12.5 px, the old hard-coded size, so an upgrade changes
 * nothing until the user says so — and stops at 16 px, past which a 20-column shell pane shows
 * too few characters per line to read a command's output. 11 px is the floor a monospaced glyph
 * stays legible at. Anything between snaps to the nearest offer, so a hand-edited "13" shows as
 * 12.5 instead of becoming an invisible fourth state.
 */
export const TERMINAL_FONT_SIZES: readonly number[] = Object.freeze([11, 12, 12.5, 14, 16]);

/** The size the pane shipped with, kept as the default so nothing moves on its own. */
export const DEFAULT_TERMINAL_FONT_SIZE = 12.5;

/** The one localStorage key. Bump the suffix when the shape breaks its old readers. */
export const TERMINAL_FONT_SIZE_STORAGE_KEY = "larpable.terminal-font-size.v1";

/** The minimal storage the loader needs — `Storage` in the browser, a stub in tests. */
export interface TerminalFontSizeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * A stored number → the nearest offered size, or the default when it is not a usable number.
 *
 * The offered list is the authority, not a range: the Settings row can only draw real choices, so
 * a value that is not on the list would be a pane state no control could display or undo. The
 * range check is against the *unrounded* value, so there is no cliff at a half pixel — 14.4 is
 * inside the range and snaps to 14, 16.2 is outside it and falls back to the default rather than
 * becoming a 16 px pane the stored record did not ask for.
 */
export function parseTerminalFontSize(raw: string | null): number {
  if (raw === null || raw.trim().length === 0) return DEFAULT_TERMINAL_FONT_SIZE;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
  if (typeof data !== "number" || !Number.isFinite(data)) return DEFAULT_TERMINAL_FONT_SIZE;
  const low = TERMINAL_FONT_SIZES[0] as number;
  const high = TERMINAL_FONT_SIZES[TERMINAL_FONT_SIZES.length - 1] as number;
  if (data < low || data > high) return DEFAULT_TERMINAL_FONT_SIZE;
  let best = low;
  for (const candidate of TERMINAL_FONT_SIZES) {
    if (Math.abs(candidate - data) < Math.abs(best - data)) best = candidate;
  }
  return best;
}

/** Serialize the size for storage. A bare number: this record is one field. */
export function serializeTerminalFontSize(size: number): string {
  return JSON.stringify(size);
}

/**
 * The next offer in a direction, clamped rather than wrapped.
 *
 * The header's two buttons are "smaller" and "larger", and a "larger" that jumped from 16 back to
 * 11 would be a control that lies about which way it goes. Clamping to the ends lets the button be
 * `disabled` there instead, which is the honest way to say "this is as big as it gets".
 */
export function stepTerminalFontSize(size: number, direction: 1 | -1): number {
  const snapped = parseTerminalFontSize(serializeTerminalFontSize(size));
  const index = TERMINAL_FONT_SIZES.indexOf(snapped);
  const next = index + direction;
  if (next < 0) return TERMINAL_FONT_SIZES[0] as number;
  if (next >= TERMINAL_FONT_SIZES.length) {
    return TERMINAL_FONT_SIZES[TERMINAL_FONT_SIZES.length - 1] as number;
  }
  return TERMINAL_FONT_SIZES[next] as number;
}

/**
 * Load the terminal's text size, or the default when there is no storage to read.
 * Never throws: a preference that cannot be read is a preference reset, not a broken pane.
 */
export function loadTerminalFontSize(storage: TerminalFontSizeStorage | null): number {
  if (storage === null) return DEFAULT_TERMINAL_FONT_SIZE;
  try {
    return parseTerminalFontSize(storage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY));
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
}

/** Save the size. A failed write (quota, private mode) is silently a non-save. */
export function saveTerminalFontSize(storage: TerminalFontSizeStorage | null, size: number): void {
  if (storage === null) return;
  try {
    storage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, serializeTerminalFontSize(size));
  } catch {
    // Storage can be full or refused; the session keeps working with the in-memory value.
  }
}

/** The page's localStorage, or null when there is none (SSR, a refused sandboxed frame). */
function browserStorage(): TerminalFontSizeStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

/**
 * Every reader's answer, read from storage rather than cached in a module variable.
 *
 * A cache would survive the `localStorage.clear()` of one test into the next, and a preference
 * store that leaks between sessions is exactly the bug this shape cannot have. `useSyncExternalStore`
 * only requires a *stable* value, and a number is one; the read is a `getItem` of a four-byte
 * record, which costs less than the render it feeds.
 */
function snapshot(): number {
  return loadTerminalFontSize(browserStorage());
}

/** Subscribe a React tree (or a test) to size changes, including ones made in another tab. */
export function subscribeToTerminalFontSize(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    // `key === null` is `localStorage.clear()`, which can change this value too.
    if (event.key === null || event.key === TERMINAL_FONT_SIZE_STORAGE_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/**
 * Change the size for every reader at once, and return what was actually stored.
 *
 * The argument is validated by the same parser storage is: a caller asking for 13 gets 12.5
 * stored and returned, so no caller can create the state storage would refuse to load.
 */
export function setTerminalFontSize(size: number): number {
  const value = parseTerminalFontSize(serializeTerminalFontSize(size));
  saveTerminalFontSize(browserStorage(), value);
  for (const listener of listeners) listener();
  return value;
}

/** The current size, live. One subscription per caller, none of them owning the value. */
export function useTerminalFontSize(): number {
  return useSyncExternalStore(
    subscribeToTerminalFontSize,
    snapshot,
    () => DEFAULT_TERMINAL_FONT_SIZE,
  );
}
