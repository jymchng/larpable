/**
 * Which frame size the preview pane last used, kept in this browser.
 *
 * The preset used to be a `useState` seeded from a prop and forgotten on reload. That was fine
 * while every preset was a constant the user could re-click in one second; it stops being fine
 * the moment a size can be *typed*, because re-typing `1180 × 740` every morning is the kind of
 * small friction that makes a control not worth having. So the choice travels with the custom
 * size: the name and the two numbers are one record, because a stored `"custom"` with no stored
 * numbers would restore a frame sized by a default nobody chose.
 *
 * The rules are the ones `preferences.ts`, `editor-preferences.ts` and `terminal-preferences.ts`
 * already keep, and they are here for the same reasons:
 *
 * - **Nothing is trusted.** `localStorage` is user input. An unknown name, a non-integer side or a
 *   side out of range is repaired by `viewport.ts` rather than restored, so a hand-edited record
 *   cannot leave the pane at a size its own fields cannot show.
 * - **Nothing throws.** A refused read is the default choice; a refused write is a non-save. A
 *   full quota or a private-mode failure must not break the device toolbar.
 *
 * The pure half (`parseStoredViewportChoice`, `serializeViewportChoice`) takes a `Storage`-shaped
 * object at the edges only, so the rules above are testable with a stub and no DOM.
 */

import {
  DEFAULT_CUSTOM_SIZE,
  defaultViewportChoice,
  isViewportName,
  normaliseCustomSize,
  type CustomSize,
  type ViewportChoice,
} from "@/ui/viewport";

/** Its own key rather than a field in `larpable.preview`: that record starts servers. */
export const VIEWPORT_CHOICE_STORAGE_KEY = "larpable.preview-viewport.v1";

/** The minimal storage surface: `Storage` in the browser, a stub in tests. */
export interface ViewportChoiceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function serializeViewportChoice(choice: ViewportChoice): string {
  return JSON.stringify({
    // Field by field, and versioned like every other record here, so a future field cannot ride
    // in on a shape this parser happens to accept.
    v: 1,
    name: choice.name,
    width: choice.custom.width,
    height: choice.custom.height,
  });
}

/**
 * A stored record, or the default choice.
 *
 * Field by field and not all-or-nothing: a name that no longer exists must not also throw away a
 * size the user typed, and a bad size must not throw away the name. Both are narrowed by
 * `viewport.ts`'s own rules, so this parser has no numbers of its own to drift.
 */
export function parseStoredViewportChoice(raw: string | null): ViewportChoice {
  const fallback = defaultViewportChoice();
  if (raw === null) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (typeof parsed !== "object" || parsed === null) return fallback;
  const record = parsed as { name?: unknown; width?: unknown; height?: unknown };
  const name =
    typeof record.name === "string" && isViewportName(record.name) ? record.name : fallback.name;
  const custom: CustomSize = normaliseCustomSize({
    width: whole(record.width) ?? DEFAULT_CUSTOM_SIZE.width,
    height: whole(record.height) ?? DEFAULT_CUSTOM_SIZE.height,
  });
  return { name, custom };
}

/** A stored side, or null when the value is not a finite number at all. */
function whole(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The page's `localStorage`, or null when there is none (SSR, a refused sandboxed frame). */
export function previewViewportStorage(): ViewportChoiceStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadViewportChoice(storage: ViewportChoiceStorage | null): ViewportChoice {
  if (storage === null) return defaultViewportChoice();
  try {
    return parseStoredViewportChoice(storage.getItem(VIEWPORT_CHOICE_STORAGE_KEY));
  } catch {
    return defaultViewportChoice();
  }
}

/** Save the choice. A failed write (quota, private mode) is silently a non-save. */
export function saveViewportChoice(
  storage: ViewportChoiceStorage | null,
  choice: ViewportChoice,
): void {
  if (storage === null) return;
  try {
    storage.setItem(VIEWPORT_CHOICE_STORAGE_KEY, serializeViewportChoice(choice));
  } catch {
    // Storage can be full or refused; the session keeps working with the in-memory choice.
  }
}
