/**
 * The stored viewport choice: what happens to a record this build did not write.
 *
 * `localStorage` is user input, so the interesting cases are not the happy round trip — they are
 * a name that no longer exists, a size that is a string, a size out of range, and a write that
 * throws. Each must leave the toolbar usable rather than leave the pane at a size no field can
 * show, and the name and the numbers must survive each other's damage.
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_CUSTOM_SIZE,
  MAX_VIEWPORT_SIDE,
  MIN_VIEWPORT_SIDE,
  defaultViewportChoice,
} from "../src/ui/viewport";
import {
  VIEWPORT_CHOICE_STORAGE_KEY,
  loadViewportChoice,
  parseStoredViewportChoice,
  saveViewportChoice,
  serializeViewportChoice,
  type ViewportChoiceStorage,
} from "../src/ui/viewport-preferences";

/** A `Storage` stand-in that remembers one record, and can be told to throw. */
function memory(initial: Record<string, string> = {}): ViewportChoiceStorage & {
  readonly items: Record<string, string>;
} {
  const items: Record<string, string> = { ...initial };
  return {
    items,
    getItem: (key) => items[key] ?? null,
    setItem: (key, value) => {
      items[key] = value;
    },
  };
}

describe("the stored viewport choice", () => {
  it("round trips the name and the custom size, which are one record on purpose", () => {
    const store = memory();
    saveViewportChoice(store, { name: "custom", custom: { width: 1180, height: 740 } });

    expect(parseStoredViewportChoice(store.items[VIEWPORT_CHOICE_STORAGE_KEY] ?? null)).toEqual({
      name: "custom",
      custom: { width: 1180, height: 740 },
    });
  });

  it("keeps its own key, so a stored choice cannot ride in on the preview settings record", () => {
    expect(VIEWPORT_CHOICE_STORAGE_KEY).toBe("larpable.preview-viewport.v1");
    expect(serializeViewportChoice(defaultViewportChoice())).toContain('"name":"desktop"');
  });

  it("falls back to the default for a missing or unusable record", () => {
    const fallback = defaultViewportChoice();
    expect(parseStoredViewportChoice(null)).toEqual(fallback);
    expect(parseStoredViewportChoice("not json")).toEqual(fallback);
    expect(parseStoredViewportChoice("[]")).toEqual(fallback);
    expect(parseStoredViewportChoice("null")).toEqual(fallback);
  });

  it("keeps the size when only the name is unknown, and the name when only the size is bad", () => {
    // Field by field, because a name that no longer exists is not a reason to throw away numbers
    // the user typed, and one bad number is not a reason to forget which preset they picked.
    expect(
      parseStoredViewportChoice(JSON.stringify({ name: "phablet", width: 1180, height: 740 })),
    ).toEqual({ name: "desktop", custom: { width: 1180, height: 740 } });

    expect(
      parseStoredViewportChoice(JSON.stringify({ name: "tablet", width: "1180", height: null })),
    ).toEqual({ name: "tablet", custom: DEFAULT_CUSTOM_SIZE });
  });

  it("repairs an out-of-range size with the same clamp the fields use", () => {
    expect(
      parseStoredViewportChoice(JSON.stringify({ name: "custom", width: 99_999, height: 1 })),
    ).toEqual({ name: "custom", custom: { width: MAX_VIEWPORT_SIDE, height: MIN_VIEWPORT_SIDE } });
  });

  it("reads the default when there is no storage, and never throws when it refuses", () => {
    expect(loadViewportChoice(null)).toEqual(defaultViewportChoice());

    const refusing: ViewportChoiceStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadViewportChoice(refusing)).toEqual(defaultViewportChoice());
    // A refused write is a non-save, not a broken toolbar.
    expect(() => {
      saveViewportChoice(refusing, defaultViewportChoice());
    }).not.toThrow();
  });
});
