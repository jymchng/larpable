/**
 * The one change the port gateway makes to a guest's HTML: a `<script>` that loads the preview's
 * WebSocket shim (PRD 07 §5.3).
 *
 * A service worker sees every HTTP request a preview frame makes, but not `new WebSocket()` — the
 * browser opens those itself. So a dev server's HMR socket (`ws://localhost:5173/`, Bun's
 * `/_bun/hmr`, Next's `/_next/webpack-hmr`) would go to the Larpable origin or the user's own
 * machine and fail. The shim (`public/preview-ws-shim.js`) replaces `window.WebSocket` in the
 * frame with a class that tunnels to the page holding the machine (`ws-bridge.ts`). For it to win
 * the race with the app's own scripts it must run first, which is why it is a *classic,
 * synchronous* script placed at the start of `<head>`.
 *
 * This is deliberately not URL rewriting (PRD §5.6 forbids blanket string replacement): the body
 * is copied byte for byte except for one inserted tag, at a position chosen by a small, tested
 * scanner over the document's *prolog* — BOM, whitespace, comments, the doctype, `<?…>`, `<html>`,
 * `<head>` and any `<meta charset>` / `<meta http-equiv>` right after it. The tag goes:
 *
 * - right after `<head …>` (and after leading charset metas, so the encoding declaration stays in
 *   the first 1024 bytes where the browser's prescan looks for it);
 * - otherwise before the first other element or text, where the HTML parser opens an implicit
 *   `<head>` for a script anyway;
 * - never before the doctype: that would put the page in quirks mode.
 *
 * A UTF-16 document (a UTF-16 BOM) is passed through untouched: an ASCII tag would corrupt it.
 * Only `text/html` answers to *document* requests are touched (`shouldInjectShim`); a `fetch()`
 * that happens to return HTML is the app's data, not a page.
 */

import { headerValue, type HeaderPairs } from "./headers";

/** Where the worker serves the shim (`public/preview-sw.js` maps it to `/preview-ws-shim.js`). */
export const WS_SHIM_PATH = "/__preview__/ws-shim.js";

/** Where the worker serves the capture shim (`public/preview-capture-shim.js`). */
export const CAPTURE_SHIM_PATH = "/__preview__/capture-shim.js";

/** The injected tags. Marked so a test, or a curious developer, can tell them from the app's own. */
export const WS_SHIM_TAG = `<script src="${WS_SHIM_PATH}" data-larpable-ws-shim></script>`;

/**
 * Console and network capture (PRD 07 §18.5), injected right after the WebSocket shim.
 *
 * Both shims are classic scripts placed as early as the injection point allows, for the same
 * reason: they must be installed before the page's own code runs, or the first console line and
 * the first fetch — the ones a person actually wants to see — are missed. Order between them does
 * not matter; they do not interact.
 */
export const CAPTURE_SHIM_TAG = `<script src="${CAPTURE_SHIM_PATH}" data-larpable-capture></script>`;

/** Everything injected into a preview document, in one place so a caller cannot forget one. */
export const SHIM_TAGS = `${WS_SHIM_TAG}${CAPTURE_SHIM_TAG}`;

/** How much of a document's start is scanned for the insertion point before giving up. */
export const MAX_PROLOG_BYTES = 64 * 1024;

/** True for a `text/html` (or XHTML-as-HTML) response to a document request. */
export function shouldInjectShim(options: { isDocument: boolean; status: number; headers: HeaderPairs }): boolean {
  if (!options.isDocument) return false;
  // 204/304 and 1xx have no body to inject into.
  if (options.status === 204 || options.status === 304 || options.status < 200) return false;
  const type = headerValue(options.headers, "content-type");
  if (type === null) return false;
  const essence = type.split(";")[0]?.trim().toLowerCase() ?? "";
  return essence === "text/html";
}

const WHITESPACE = new Set([0x09, 0x0a, 0x0c, 0x0d, 0x20]);

/** Index just past the `>` that closes a tag starting at `from`, honouring quoted attributes. */
function tagEnd(text: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < text.length; i += 1) {
    const char = text[i];
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === ">") return i + 1;
  }
  return -1;
}

/** Does `text` at `at` open the tag `name` (case-insensitive, followed by space, `>` or `/`)? */
function opensTag(text: string, at: number, name: string): boolean {
  if (text[at] !== "<") return false;
  if (text.slice(at + 1, at + 1 + name.length).toLowerCase() !== name) return false;
  const after = text.charCodeAt(at + 1 + name.length);
  if (Number.isNaN(after)) return false;
  return WHITESPACE.has(after) || after === 0x3e /* > */ || after === 0x2f /* / */;
}

/** A `<meta>` that declares the encoding (`charset=` or `http-equiv=content-type`). */
function isEncodingMeta(tag: string): boolean {
  const lower = tag.toLowerCase();
  return /\scharset\s*=/.test(lower) || /\shttp-equiv\s*=\s*["']?content-type/.test(lower);
}

export type InjectionPoint =
  /** Insert at this index (a latin-1 string index is a byte index). */
  | { kind: "at"; index: number }
  /** The prolog is not complete yet: wait for more bytes. */
  | { kind: "more" }
  /** Do not inject (UTF-16). */
  | { kind: "skip" };

/**
 * Where the tag goes in a document that starts with `text` (decoded as latin-1, so indices are
 * byte offsets). `final` says the whole document is in `text`; otherwise a construct cut off at
 * the end asks for more bytes.
 */
export function findInjectionPoint(text: string, final: boolean): InjectionPoint {
  if (text.startsWith("\xfe\xff") || text.startsWith("\xff\xfe")) return { kind: "skip" };
  let i = text.startsWith("\xef\xbb\xbf") ? 3 : 0;
  /** Where the tag goes if the prolog ends here. Moves forward past each prolog construct. */
  let afterHead = -1;

  const skipSpace = () => {
    while (i < text.length && WHITESPACE.has(text.charCodeAt(i))) i += 1;
  };
  const incomplete = (): InjectionPoint => (final ? { kind: "at", index: afterHead === -1 ? i : afterHead } : { kind: "more" });

  for (;;) {
    skipSpace();
    if (i >= text.length) return incomplete();
    // A prefix that could still become one of the constructs below.
    if (text.length - i < 10 && !final && "<!doctype".startsWith(text.slice(i).toLowerCase())) return { kind: "more" };

    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end === -1) return incomplete();
      i = end + 3;
      continue;
    }
    if (afterHead === -1 && (text.slice(i, i + 9).toLowerCase() === "<!doctype" || text.startsWith("<?", i))) {
      const end = text.indexOf(">", i);
      if (end === -1) return incomplete();
      i = end + 1;
      continue;
    }
    if (afterHead === -1 && opensTag(text, i, "html")) {
      const end = tagEnd(text, i);
      if (end === -1) return incomplete();
      i = end;
      continue;
    }
    if (afterHead === -1 && opensTag(text, i, "head")) {
      const end = tagEnd(text, i);
      if (end === -1) return incomplete();
      i = end;
      afterHead = i;
      continue;
    }
    if (afterHead !== -1 && opensTag(text, i, "meta")) {
      const end = tagEnd(text, i);
      if (end === -1) return incomplete();
      if (!isEncodingMeta(text.slice(i, end))) return { kind: "at", index: afterHead };
      i = end;
      afterHead = i;
      continue;
    }
    if (!final && text.length - i < 6 && text[i] === "<") {
      // `<h`, `<met`: could be `<head>` / `<meta>` still arriving.
      const partial = text.slice(i).toLowerCase();
      if ("<head".startsWith(partial) || "<html".startsWith(partial) || "<meta".startsWith(partial) || "<!--".startsWith(partial)) {
        return { kind: "more" };
      }
    }
    // Anything else — the first element, text, a stray `</head>` — ends the prolog.
    return { kind: "at", index: afterHead === -1 ? i : afterHead };
  }
}

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

const encoder = new TextEncoder();

/** Insert `tag` into a complete document (for tests and buffered answers). */
export function injectIntoDocument(bytes: Uint8Array, tag: string = WS_SHIM_TAG): Uint8Array {
  const point = findInjectionPoint(latin1(bytes.subarray(0, MAX_PROLOG_BYTES)), bytes.length <= MAX_PROLOG_BYTES);
  if (point.kind === "skip") return bytes;
  const index = point.kind === "at" ? point.index : 0;
  return splice(bytes, index, encoder.encode(tag));
}

function splice(bytes: Uint8Array, index: number, insert: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length + insert.length);
  out.set(bytes.subarray(0, index));
  out.set(insert, index);
  out.set(bytes.subarray(index), index + insert.length);
  return out;
}

/**
 * The same, over a streamed body: holds bytes only until the insertion point is known (at most
 * `MAX_PROLOG_BYTES`), then passes everything through untouched. Pull-based, so the guest's pace
 * still follows the browser's, and cancelling the result cancels the source.
 */
export function injectShimStream(
  body: ReadableStream<Uint8Array>,
  tag: string = WS_SHIM_TAG,
  maxPrologBytes: number = MAX_PROLOG_BYTES,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const insert = encoder.encode(tag);
  let held = new Uint8Array(0);
  let decided = false;

  const decide = (final: boolean): Uint8Array | null => {
    const window = held.subarray(0, maxPrologBytes);
    const overLimit = held.length >= maxPrologBytes;
    const point = findInjectionPoint(latin1(window), final || overLimit);
    if (point.kind === "more") return null;
    decided = true;
    const out = point.kind === "skip" ? held : splice(held, point.kind === "at" ? point.index : 0, insert);
    held = new Uint8Array(0);
    return out;
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        for (;;) {
          let next: ReadableStreamReadResult<Uint8Array>;
          try {
            next = await reader.read();
          } catch (error) {
            controller.error(error);
            return;
          }
          if (next.done) {
            if (!decided) {
              const out = decide(true);
              if (out !== null && out.length > 0) controller.enqueue(out);
            }
            controller.close();
            return;
          }
          if (decided) {
            controller.enqueue(next.value);
            return;
          }
          const joined = new Uint8Array(held.length + next.value.length);
          joined.set(held);
          joined.set(next.value, held.length);
          held = joined;
          const out = decide(false);
          if (out !== null) {
            controller.enqueue(out);
            return;
          }
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
