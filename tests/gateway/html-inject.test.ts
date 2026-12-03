import { describe, expect, it } from "vitest";

import {
  MAX_PROLOG_BYTES,
  CAPTURE_SHIM_TAG,
  SHIM_TAGS,
  WS_SHIM_TAG,
  findInjectionPoint,
  injectIntoDocument,
  injectShimStream,
  shouldInjectShim,
} from "../../src/gateway/html-inject";
import { readAllBytes } from "../../src/gateway/http";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const TAG = "<S>";

/** Insert TAG where the scanner says, over the whole document. */
function inject(html: string): string {
  return decoder.decode(injectIntoDocument(encoder.encode(html), TAG));
}

function streamOf(pieces: Array<Uint8Array | string>): ReadableStream<Uint8Array> {
  const queue = pieces.map((piece) => (typeof piece === "string" ? encoder.encode(piece) : piece));
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(next);
    },
  });
}

describe("findInjectionPoint / injectIntoDocument", () => {
  const cases: Array<[string, string, string]> = [
    ["after <head>", "<!doctype html><html><head><title>x</title></head>", "<!doctype html><html><head><S><title>x</title></head>"],
    ["head with attributes", '<html lang="en"><head data-x=">">\n<title>', '<html lang="en"><head data-x=">"><S>\n<title>'],
    ["uppercase tags", "<!DOCTYPE HTML>\n<HTML>\n<HEAD>\n<TITLE>", "<!DOCTYPE HTML>\n<HTML>\n<HEAD><S>\n<TITLE>"],
    ["after leading charset metas", '<head><meta charset="utf-8"> <meta http-equiv="Content-Type" content="text/html"><title>', '<head><meta charset="utf-8"> <meta http-equiv="Content-Type" content="text/html"><S><title>'],
    ["a non-charset meta stays after the tag", '<head><meta name="viewport" content="x"><meta charset=utf-8>', '<head><S><meta name="viewport" content="x"><meta charset=utf-8>'],
    ["no <head>: before the first element", "<!doctype html><html><body><p>x", "<!doctype html><html><S><body><p>x"],
    ["no <html> or <head>", "<!doctype html>\n<title>t</title>", "<!doctype html>\n<S><title>t</title>"],
    ["fragment only", "<h1>hi</h1>", "<S><h1>hi</h1>"],
    ["text first", "hello <b>world</b>", "<S>hello <b>world</b>"],
    ["comments are skipped", "<!-- a --><!doctype html><!-- b --><html><head>", "<!-- a --><!doctype html><!-- b --><html><head><S>"],
    ["xml declaration", '<?xml version="1.0"?><html><head>', '<?xml version="1.0"?><html><head><S>'],
    ["empty document", "", "<S>"],
    ["whitespace only", "  \n", "  \n<S>"],
    ["<header> is not <head>", "<header>x</header>", "<S><header>x</header>"],
    ["self-closing head", "<html><head/><body>", "<html><head/><S><body>"],
    ["comment after head", "<head><!-- c --><meta charset=utf-8><link>", "<head><!-- c --><meta charset=utf-8><S><link>"],
  ];
  for (const [name, input, expected] of cases) {
    it(name, () => {
      expect(inject(input)).toBe(expected);
    });
  }

  it("keeps a UTF-8 BOM first", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("<head><title>")]);
    const out = injectIntoDocument(bytes, TAG);
    expect([...out.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(decoder.decode(out.subarray(3))).toBe("<head><S><title>");
  });

  it("leaves UTF-16 documents untouched", () => {
    const le = new Uint8Array([0xff, 0xfe, 0x3c, 0x00]);
    const be = new Uint8Array([0xfe, 0xff, 0x00, 0x3c]);
    expect(injectIntoDocument(le, TAG)).toBe(le);
    expect(injectIntoDocument(be, TAG)).toBe(be);
  });

  it("asks for more bytes while a prolog construct is cut off", () => {
    expect(findInjectionPoint("<!doc", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<!doctype html", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<!-- not closed", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<html><he", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<head lang='a>", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<head><met", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<head><meta charset", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("   ", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<html>", false)).toEqual({ kind: "more" });
    expect(findInjectionPoint("<", false)).toEqual({ kind: "more" });
  });

  it("decides at the end of the document even when a construct is cut off", () => {
    expect(findInjectionPoint("<!-- not closed", true)).toEqual({ kind: "at", index: 0 });
    expect(findInjectionPoint("<head><meta charset", true)).toEqual({ kind: "at", index: 6 });
    expect(findInjectionPoint("<!doctype html", true)).toEqual({ kind: "at", index: 0 });
    expect(findInjectionPoint("<html lang='x", true)).toEqual({ kind: "at", index: 0 });
  });

  it("injects the real shim tag by default", () => {
    const out = decoder.decode(injectIntoDocument(encoder.encode("<head></head>")));
    expect(out).toBe(`<head>${WS_SHIM_TAG}</head>`);
    expect(WS_SHIM_TAG).toBe('<script src="/__preview__/ws-shim.js" data-larpable-ws-shim></script>');
  });

  it("injects both shims together, so neither can be forgotten at a call site", () => {
    // The capture shim has to be installed before the page's own code runs, for the same reason the
    // WebSocket shim does: the first console line and the first fetch are the ones worth seeing.
    const out = decoder.decode(injectIntoDocument(encoder.encode("<head></head>"), SHIM_TAGS));
    expect(out).toContain(WS_SHIM_TAG);
    expect(out).toContain(CAPTURE_SHIM_TAG);
    expect(SHIM_TAGS).toBe(`${WS_SHIM_TAG}${CAPTURE_SHIM_TAG}`);
    expect(CAPTURE_SHIM_TAG).toBe('<script src="/__preview__/capture-shim.js" data-larpable-capture></script>');
    // Both inside <head>, in one insertion, rather than one of them landing after the document.
    expect(out).toBe(`<head>${WS_SHIM_TAG}${CAPTURE_SHIM_TAG}</head>`);
  });

  it("keeps everything after the insertion point byte for byte", () => {
    const body = `<!doctype html><head><title>é ü</title></head><body>${"x".repeat(1000)}</body>`;
    const out = inject(body);
    expect(out.replace(TAG, "")).toBe(body);
  });
});

describe("shouldInjectShim", () => {
  const html: Array<[string, string]> = [["content-type", "text/html; charset=utf-8"]];
  it("injects only text/html documents with a body", () => {
    expect(shouldInjectShim({ isDocument: true, status: 200, headers: html })).toBe(true);
    expect(shouldInjectShim({ isDocument: true, status: 404, headers: [["content-type", "TEXT/HTML"]] })).toBe(true);
    expect(shouldInjectShim({ isDocument: false, status: 200, headers: html })).toBe(false);
    expect(shouldInjectShim({ isDocument: true, status: 204, headers: html })).toBe(false);
    expect(shouldInjectShim({ isDocument: true, status: 304, headers: html })).toBe(false);
    expect(shouldInjectShim({ isDocument: true, status: 101, headers: html })).toBe(false);
    expect(shouldInjectShim({ isDocument: true, status: 200, headers: [["content-type", "application/json"]] })).toBe(false);
    expect(shouldInjectShim({ isDocument: true, status: 200, headers: [["content-type", "text/html-sandboxed"]] })).toBe(false);
    expect(shouldInjectShim({ isDocument: true, status: 200, headers: [] })).toBe(false);
  });
});

describe("injectShimStream", () => {
  it("injects across arbitrary chunk boundaries", async () => {
    const html = "<!DOCTYPE html>\n<html lang=en>\n<head>\n<meta charset=utf-8>\n<title>t</title></head><body>ok</body></html>";
    const expected = inject(html);
    for (const size of [1, 2, 3, 5, 7, 13, 64]) {
      const pieces: string[] = [];
      for (let i = 0; i < html.length; i += size) pieces.push(html.slice(i, i + size));
      const out = decoder.decode(await readAllBytes(injectShimStream(streamOf(pieces), TAG)));
      expect(out, `chunk size ${String(size)}`).toBe(expected);
    }
  });

  it("passes later chunks through untouched, without buffering them", async () => {
    let pulled = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled === 1) controller.enqueue(encoder.encode("<head><title>"));
        else if (pulled < 5) controller.enqueue(encoder.encode(`chunk${String(pulled)}`));
        else controller.close();
      },
    }, { highWaterMark: 0 });
    const reader = injectShimStream(source, TAG).getReader();
    const first = await reader.read();
    expect(decoder.decode(first.value)).toBe("<head><S><title>");
    expect(pulled).toBe(1);
    const second = await reader.read();
    expect(decoder.decode(second.value)).toBe("chunk2");
  });

  it("handles a document that ends inside the prolog, and an empty one", async () => {
    expect(decoder.decode(await readAllBytes(injectShimStream(streamOf(["<!doctype html>", "<html>"]), TAG)))).toBe(
      "<!doctype html><html><S>",
    );
    expect(decoder.decode(await readAllBytes(injectShimStream(streamOf([]), TAG)))).toBe("<S>");
  });

  it("gives up scanning after the prolog limit and inserts where it stopped", async () => {
    const comment = `<!--${"c".repeat(200)}`;
    const out = decoder.decode(await readAllBytes(injectShimStream(streamOf([comment, comment, "-->"]), TAG, 100)));
    expect(out.startsWith("<S>")).toBe(true);
    expect(out.slice(3)).toBe(`${comment}${comment}-->`);
    expect(MAX_PROLOG_BYTES).toBe(65536);
  });

  it("leaves UTF-16 streams untouched", async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x68, 0x00]);
    expect([...(await readAllBytes(injectShimStream(streamOf([bytes]), TAG)))]).toEqual([...bytes]);
  });

  it("propagates source errors and cancellation", async () => {
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("boom"));
      },
    });
    await expect(readAllBytes(injectShimStream(failing, TAG))).rejects.toThrow("boom");

    let cancelled: unknown = null;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode("<head>"));
      },
      cancel(reason) {
        cancelled = reason;
      },
    });
    const reader = injectShimStream(endless, TAG).getReader();
    await reader.read();
    await reader.cancel("stop");
    expect(cancelled).toBe("stop");
  });
});
