/**
 * The viewport presets, the sentence that keeps them honest, and the custom size beside them.
 *
 * A preset that merely drew a narrow frame would be a lie of omission about device pixel
 * ratio and touch. So the tests assert the sizes, the "desktop fills the pane" decision, the
 * clamp inside a narrower pane, and the disclosure the status line has to carry.
 *
 * The custom size gets the same treatment plus the part that only exists because it is *typed*:
 * the range, the refusal of anything that is not a whole number, and the fact that a chosen size
 * carries the identical disclaimer — a size the user asked for is no more a device than 390 × 844
 * is.
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_CUSTOM_SIZE,
  MAX_VIEWPORT_SIDE,
  MIN_VIEWPORT_SIDE,
  VIEWPORTS,
  customSizeProblem,
  defaultViewportChoice,
  describeViewport,
  isSizedViewport,
  isViewportName,
  normaliseCustomSize,
  parseCustomSize,
  parseViewportSide,
  viewportFor,
  viewportLimit,
  viewportSize,
  viewportStyle,
  withCustomSize,
  withViewportName,
  type ViewportName,
} from "../src/ui/viewport";

describe("VIEWPORTS", () => {
  it("offers desktop, tablet and mobile, in that order", () => {
    expect(VIEWPORTS.map((preset) => preset.name)).toEqual(["desktop", "tablet", "mobile"]);
  });

  it("does not pin desktop to a size, because the pane is the real window", () => {
    expect(viewportFor("desktop").width).toBeNull();
    expect(viewportFor("desktop").height).toBeNull();
  });

  it("sizes tablet and mobile at the widths a responsive layout breaks at", () => {
    expect(viewportFor("tablet")).toMatchObject({ width: 834, height: 1112 });
    expect(viewportFor("mobile")).toMatchObject({ width: 390, height: 844 });
  });

  it("keeps custom out of the array, so the three pictograms still mean three presets", () => {
    expect(VIEWPORTS.some((preset) => preset.name === "custom")).toBe(false);
    expect(isViewportName("custom")).toBe(true);
  });
});

describe("viewportFor", () => {
  it("falls back to filling the pane for a name no longer in the list", () => {
    expect(viewportFor("phablet" as ViewportName).name).toBe("desktop");
  });

  it("builds the custom preset from the size it is given, not from a constant", () => {
    expect(viewportFor("custom", { width: 1180, height: 740 })).toMatchObject({
      name: "custom",
      width: 1180,
      height: 740,
    });
  });

  it("defaults the custom size, so a caller with no numbers still gets a drawable frame", () => {
    expect(viewportFor("custom")).toMatchObject({
      width: DEFAULT_CUSTOM_SIZE.width,
      height: DEFAULT_CUSTOM_SIZE.height,
    });
  });
});

describe("custom size validation", () => {
  it("accepts whole pixels in range, with surrounding space ignored", () => {
    expect(parseViewportSide(" 1180 ")).toBe(1180);
    expect(parseCustomSize("1180", "740")).toEqual({ width: 1180, height: 740 });
  });

  it("refuses anything that is not a whole number of pixels", () => {
    // The claim is exact CSS pixels, so a decimal would be a frame that is not the size the
    // field says. `1e3`, `-390` and `390x` are the spellings a person actually types by mistake.
    for (const text of ["", "   ", "abc", "12.5", "-390", "1e3", "390px", "390 844", "+390"]) {
      expect(parseViewportSide(text)).toBeNull();
    }
  });

  it("refuses NaN rather than clamping it, because NaN is not a size at all", () => {
    // A number that reached the parser already (`normaliseCustomSize`), so the guard is here:
    // `Math.round(NaN)` is NaN and `Math.min/max` would pass it straight through to a CSS width.
    const nan = normaliseCustomSize({ width: Number.NaN, height: Number.NaN });
    expect(Number.isFinite(nan.width)).toBe(true);
    expect(Number.isFinite(nan.height)).toBe(true);
  });

  it("clamps out-of-range integers instead of refusing them", () => {
    expect(parseViewportSide("100")).toBe(MIN_VIEWPORT_SIDE);
    expect(parseViewportSide("8000")).toBe(MAX_VIEWPORT_SIDE);
    expect(parseViewportSide(String(MIN_VIEWPORT_SIDE - 1))).toBe(MIN_VIEWPORT_SIDE);
    expect(parseViewportSide(String(MAX_VIEWPORT_SIDE + 1))).toBe(MAX_VIEWPORT_SIDE);
  });

  it("keeps a size that is already drawable exactly as it is", () => {
    expect(normaliseCustomSize({ width: 1180, height: 740 })).toEqual({ width: 1180, height: 740 });
  });

  it("rounds a fractional size, because a frame cannot be two thirds of a pixel", () => {
    expect(normaliseCustomSize({ width: 1180.6, height: 740.4 })).toEqual({ width: 1181, height: 740 });
  });

  it("names the fix while the draft is unusable, and says nothing when it is fine", () => {
    expect(customSizeProblem("1180", "740")).toBeNull();
    // The message names both the rule and the range, because the range is not something a user
    // can guess from an input that clamps silently.
    const problem = customSizeProblem("1180", "");
    expect(problem).toContain("whole numbers");
    expect(problem).toContain(String(MIN_VIEWPORT_SIDE));
    expect(problem).toContain(String(MAX_VIEWPORT_SIDE));
  });
});

describe("a custom preset is honest about the same thing the presets are", () => {
  it("prints its exact size and the identical limit", () => {
    const custom = viewportFor("custom", { width: 1180, height: 740 });
    expect(viewportSize(custom)).toBe("1180 × 740");
    expect(viewportLimit(custom)).toBe("Sizes the frame only — no touch events or device pixel ratio.");
  });

  it("says in one sentence what it does and what it does not do", () => {
    const sentence = describeViewport(viewportFor("custom", { width: 1180, height: 740 }));
    expect(sentence).toContain("1180 × 740");
    expect(sentence).toContain("no touch events or device pixel ratio");
    // Its own note states the size, so the sentence can never name a custom size without saying it.
    expect(describeViewport(viewportFor("custom", { width: 1180, height: 740 }))).not.toContain(
      "your own size. Sizes the frame only — no touch events or device pixel ratio. Sizes",
    );
  });

  it("is a sized viewport, so the pane centres and clamps it like the other two", () => {
    const custom = viewportFor("custom", { width: 1180, height: 740 });
    expect(isSizedViewport(custom)).toBe(true);
    expect(viewportStyle(custom)).toEqual({
      width: "1180px",
      height: "740px",
      maxWidth: "100%",
      maxHeight: "100%",
    });
  });
});

describe("the choice, kept beside the name", () => {
  it("opens on desktop with a default custom size", () => {
    expect(defaultViewportChoice()).toEqual({ name: "desktop", custom: DEFAULT_CUSTOM_SIZE });
  });

  it("changes the name, and returns the same object when the name is already it", () => {
    const start = defaultViewportChoice();
    expect(withViewportName(start, "tablet").name).toBe("tablet");
    // Identity is the contract: the pane writes to `localStorage` only when the object moved.
    expect(withViewportName(start, "desktop")).toBe(start);
  });

  it("applying a size selects custom, because that is what applying it means", () => {
    const next = withCustomSize(defaultViewportChoice(), { width: 1180, height: 740 });
    expect(next).toEqual({ name: "custom", custom: { width: 1180, height: 740 } });
  });

  it("normalises what it stores, so a stored record is always drawable", () => {
    expect(withCustomSize(defaultViewportChoice(), { width: 8000, height: 12 }).custom).toEqual({
      width: MAX_VIEWPORT_SIDE,
      height: MIN_VIEWPORT_SIDE,
    });
  });

  it("re-applying the size already on screen is not a change", () => {
    const custom = withCustomSize(defaultViewportChoice(), { width: 1180, height: 740 });
    expect(withCustomSize(custom, { width: 1180, height: 740 })).toBe(custom);
  });
});
