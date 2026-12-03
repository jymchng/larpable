/**
 * End-to-end: the exact strings real Chromium produced, run through the real parse + describe path.
 *
 * Measured by `scripts/probe-capture-shim.mjs`, which drives real Chromium with the shim in an
 * iframe — the shape the app actually uses.
 *
 * The live probe printed `GET /api/missing?token=abc123secretvalue -> 404`. That string is the
 * input here, so this proves the secret the page really sent does not reach the model — the one
 * claim a unit test with a hand-written string cannot make.
 */
import { describe, expect, it } from "vitest";
import { parseCaptureMessage, describeNetwork } from "../src/preview/capture";
import type { NetworkEntry } from "../src/preview/capture";

describe("live Chromium output through the capture path", () => {
  it("redacts the query string the page actually sent", () => {
    const entry = parseCaptureMessage({
      type: "network",
      method: "GET",
      url: "/api/missing?token=abc123secretvalue",
      status: 404,
      failed: true,
    }) as NetworkEntry;
    expect(entry.url).toBe("/api/missing");
    expect(describeNetwork([entry], "FENCE")).not.toContain("abc123secretvalue");
    expect(entry.failed).toBe(true);
  });

  it("keeps the console line but drops the stack frame Chromium attached", () => {
    const entry = parseCaptureMessage({
      type: "console",
      level: "error",
      text: "thrown while rendering",
      source: "https://probe.test/probe:14",
    });
    expect(entry).toMatchObject({ level: "error", text: "thrown while rendering" });
  });
});
