/**
 * A published build's documents must carry the capture shim, exactly as a port preview's do.
 *
 * This is a regression test for a gap that survived a whole review: capture was injected only in
 * `port-route.ts`, so `browser_console` and `browser_network` silently reported nothing as soon as
 * the user stopped looking at a dev server and looked at a build. "Silently nothing" is the failure
 * mode that hides itself — the tool answers, it just answers with an empty list — so the absence is
 * pinned here rather than left to be noticed.
 */

import { describe, expect, it } from "vitest";

import { previewBody } from "../src/preview/routing";
import { CAPTURE_SHIM_PATH } from "../src/gateway/html-inject";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function body(text: string): string {
  return decoder.decode(previewBody("/index.html", encoder.encode(text), "b-17"));
}

describe("previewBody: the capture shim", () => {
  it("injects the capture shim into a published document", () => {
    const html = body("<!doctype html><html><head><title>x</title></head><body></body></html>");
    expect(html).toContain("data-larpable-capture");
  });

  it("points the shim at the path the service worker actually serves", () => {
    // This assertion used to be two `toContain`s, and both were satisfied by a URL that was wrong:
    // the tag was injected *before* rebasing, so `rebaseValue` rewrote its own `src` into
    // `/__preview__/b-17/__preview__/capture-shim.js`. That contains `CAPTURE_SHIM_PATH` AND
    // contains `/__preview__/b-17/`, so the test passed while every published build captured
    // nothing. The worker (`public/preview-sw.js` `shimForRequest`) compares the pathname
    // exactly, so the only correct value is the bare path — assert that, not a substring.
    const html = body("<!doctype html><html><head></head><body></body></html>");
    const tag = html.match(/<script[^>]*data-larpable-capture[^>]*>/)?.[0] ?? "";
    const src = tag.match(/src="([^"]*)"/)?.[1] ?? "";
    expect(src).toBe(CAPTURE_SHIM_PATH);
    // Stated separately so the failure names the bug rather than just "not equal".
    expect(src).not.toContain("/__preview__/b-17/__preview__/");
  });

  it("injects it before the document's own scripts run", () => {
    const html = body('<!doctype html><html><head><script src="/app.js"></script></head><body></body></html>');
    const shim = html.indexOf("data-larpable-capture");
    const app = html.indexOf("/__preview__/b-17/app.js");
    expect(shim).toBeGreaterThan(-1);
    expect(app).toBeGreaterThan(-1);
    expect(shim).toBeLessThan(app);
  });

  it("injects into a document with no <head>, as a real build may have", () => {
    const html = body("<!doctype html><p>hello</p>");
    expect(html).toContain("data-larpable-capture");
    expect(html).toContain("<p>hello</p>");
  });

  it("leaves a stylesheet alone", () => {
    // A script tag in a CSS file is a parse error, and the shim has nothing to capture there.
    const css = decoder.decode(previewBody("/style.css", encoder.encode("body{color:red}"), "b-17"));
    expect(css).not.toContain("data-larpable-capture");
  });

  it("leaves a binary asset byte-for-byte", () => {
    // A byte changed in a `.map` breaks the mapping and a byte changed in a PNG is a corrupt image.
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    expect(previewBody("/logo.png", bytes, "b-17")).toEqual(bytes);
  });

  it("leaves a malformed UTF-8 document alone rather than half-rewriting it", () => {
    const bytes = new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0xff, 0xfe]);
    expect(previewBody("/index.html", bytes, "b-17")).toEqual(bytes);
  });

  it("still rebases the document's own URLs", () => {
    // The shim must not have displaced the existing job: rebasing is why this function exists.
    const html = body('<!doctype html><html><head><link href="/style.css"></head><body></body></html>');
    expect(html).toContain("/__preview__/b-17/style.css");
  });
});
