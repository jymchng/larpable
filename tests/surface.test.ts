import { describe, expect, it } from "vitest";

import {
  DEFAULT_SURFACE,
  isSurface,
  SURFACE_HINT,
  SURFACE_LABEL,
  SURFACES,
  surfaceFromSearch,
} from "../src/ui/surface";

describe("surface vocabulary", () => {
  it("has the three surfaces the PRD names, in navigation order", () => {
    expect(SURFACES).toEqual(["landing", "workspace", "settings"]);
  });

  it("labels every surface and gives every surface a hint", () => {
    for (const surface of SURFACES) {
      expect(SURFACE_LABEL[surface].length).toBeGreaterThan(0);
      expect(SURFACE_HINT[surface].length).toBeGreaterThan(0);
    }
  });

  it("parses ?surface= links and rejects anything else", () => {
    expect(surfaceFromSearch("?surface=workspace")).toBe("workspace");
    expect(surfaceFromSearch("?surface=landing")).toBe("landing");
    expect(surfaceFromSearch("?surface=settings")).toBe("settings");
    // A URL is user input: a mistyped query string opens the app, it does not error.
    expect(surfaceFromSearch("?surface=nonsense")).toBe(DEFAULT_SURFACE);
    expect(surfaceFromSearch("")).toBe(DEFAULT_SURFACE);
    expect(surfaceFromSearch("?pane=preview")).toBe(DEFAULT_SURFACE);
  });

  it("knows its own values and nothing else", () => {
    expect(isSurface("landing")).toBe(true);
    expect(isSurface("workspace")).toBe(true);
    expect(isSurface("settings")).toBe(true);
    expect(isSurface("dashboard")).toBe(false);
    expect(isSurface(null)).toBe(false);
  });
});
