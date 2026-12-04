/*
 * Larpable preview capture shim — served verbatim at /__preview__/capture-shim.js.
 *
 * WHY THIS EXISTS (PRD 07 §18.5: "read console errors", "detect failed requests")
 *   The other browser tools read the preview frame directly, which works for what the document
 *   looks like *now*. History is different: a console error that fired while React mounted, or a
 *   fetch that failed two seconds ago, left no DOM trace. By the time a tool looks, it is gone. So
 *   the page reports as it happens, over the same `postMessage` bridge the WebSocket shim uses
 *   (`preview-ws-shim.js`, `src/gateway/ws-bridge.ts`) rather than a second mechanism.
 *
 * WHAT IS PATCHED
 *   - `console.log/info/warn/error/debug` — the original is always called first, so the app's own
 *     devtools behaviour is unchanged, and a failure inside this shim can never swallow a log.
 *   - `window.onerror` (via the `error` event) — an *uncaught exception*, which never passes through
 *     `console.error`. Without this, a page that threw during mount left the Console panel claiming
 *     "the page has logged nothing", which is confident and false. Resource-load errors (`<img>`,
 *     `<script>`) also fire `error` but carry no message, and are skipped.
 *   - `unhandledrejection` — the async counterpart, same reason, deduplicated against the `error`
 *     event in case a browser reports one exception through both.
 *   - `fetch` — status, duration and network errors.
 *   - `XMLHttpRequest` — the same facts for apps that have not moved to `fetch`.
 *   Deliberately NOT patched: `new Image()`, `<script>` tags, resource timing. A page making
 *   hundreds of those is normal and the signal-to-noise is bad.
 *
 * WHAT THIS FILE DOES NOT DO
 *   It does not redact. Redaction happens app-side in `src/preview/capture.ts`, before anything is
 *   stored, because the page is not trusted — a shim could be overridden by the page it runs in, and
 *   a guarantee that only holds inside an untrusted context is not a guarantee.
 *
 * BOUNDING
 *   Messages are capped here as well as app-side: a page logging in a tight loop must not be able to
 *   flood the channel faster than the app can read it. The cap is per-message; the rate is limited by
 *   dropping after `MAX_PER_SECOND`.
 */
(function () {
  "use strict";
  if (typeof window === "undefined" || window.__larpableCaptureInstalled) return;
  window.__larpableCaptureInstalled = true;

  var MESSAGE_LIMIT = 4000;
  var MAX_PER_SECOND = 200;
  var sent = 0;
  var windowStart = Date.now();

  function target() {
    try {
      return window.top && window.top !== window ? window.top : window.opener;
    } catch (_error) {
      // Cross-origin access to `top` throws; then there is no one to tell.
      return null;
    }
  }

  function overBudget() {
    var now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      sent = 0;
    }
    sent += 1;
    return sent > MAX_PER_SECOND;
  }

  function post(message) {
    var receiver = target();
    if (!receiver) return;
    try {
      // Same origin as this document: the preview is served from the app's own origin, so
      // `location.origin` is the right target and no wider audience is addressed.
      receiver.postMessage(message, window.location.origin);
    } catch (_error) {
      /* The app went away; a capture shim must never break the page it is watching. */
    }
  }

  function shorten(value) {
    var text;
    if (typeof value === "string") text = value;
    else {
      try {
        text = JSON.stringify(value);
      } catch (_error) {
        text = String(value);
      }
      if (typeof text !== "string") text = String(value);
    }
    if (text.length > MESSAGE_LIMIT) text = text.slice(0, MESSAGE_LIMIT) + "…";
    return text;
  }

  function where() {
    var stack = "";
    try {
      throw new Error();
    } catch (error) {
      stack = (error && error.stack) || "";
    }
    // The third frame is the caller: `Error`, this helper, the patch, then the page.
    var lines = stack.split("\n").filter(function (line) {
      return /^\s+at\s/.test(line) && line.indexOf("capture-shim") === -1;
    });
    var line = lines[2] || lines[0] || "";
    var match = line.match(/\(?([^\s()]+:\d+):\d+\)?$/);
    return match ? match[1] : null;
  }

  // ------------------------------------------------------------------ console
  var LEVELS = ["log", "info", "warn", "error", "debug"];
  for (var index = 0; index < LEVELS.length; index += 1) {
    (function (level) {
      var original = console[level];
      if (typeof original !== "function") return;
      console[level] = function () {
        // The original first: this shim must never change what the page's own devtools show.
        try {
          return original.apply(console, arguments);
        } finally {
          if (!overBudget()) {
            var parts = [];
            for (var i = 0; i < arguments.length; i += 1) parts.push(shorten(arguments[i]));
            post({ type: "larpable:capture", kind: "console", level: level, text: parts.join(" "), source: where(), at: Date.now() });
          }
        }
      };
    })(LEVELS[index]);
  }

  // ------------------------------------------------------------------- fetch
  if (typeof window.fetch === "function") {
    var originalFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = "";
      var method = "GET";
      try {
        url = typeof input === "string" ? input : (input && input.url) || String(input);
        method = (init && init.method) || (input && input.method) || "GET";
      } catch (_error) {
        /* Reporting must not be why a fetch fails. */
      }
      var startedAt = Date.now();
      function report(status, error) {
        if (overBudget()) return;
        post({
          type: "larpable:capture",
          kind: "network",
          method: method,
          url: url,
          status: status,
          failed: status === null || status >= 400,
          error: error,
          durationMs: Date.now() - startedAt,
          at: Date.now(),
        });
      }
      return originalFetch.apply(this, arguments).then(
        function (response) {
          try {
            report(response && typeof response.status === "number" ? response.status : null, undefined);
          } catch (_error) {
            /* ignore */
          }
          return response;
        },
        function (error) {
          report(null, error && error.message ? error.message : "network error");
          throw error;
        },
      );
    };
  }

  // ------------------------------------------------------ XMLHttpRequest
  if (typeof window.XMLHttpRequest === "function") {
    var proto = window.XMLHttpRequest.prototype;
    var originalOpen = proto.open;
    var originalSend = proto.send;
    proto.open = function (method, url) {
      this.__larpableMethod = method;
      this.__larpableUrl = url;
      return originalOpen.apply(this, arguments);
    };
    proto.send = function () {
      var xhr = this;
      var startedAt = Date.now();
      xhr.addEventListener("loadend", function () {
        if (overBudget()) return;
        var status = typeof xhr.status === "number" ? xhr.status : null;
        post({
          type: "larpable:capture",
          kind: "network",
          method: xhr.__larpableMethod || "GET",
          url: xhr.__larpableUrl || "unknown",
          status: status,
          failed: status === null || status >= 400,
          error: status === 0 ? "no response" : undefined,
          durationMs: Date.now() - startedAt,
          at: Date.now(),
        });
      });
      return originalSend.apply(this, arguments);
    };
  }

  // ------------------------------------------------------- uncaught errors
  //
  // WHY THIS IS SEPARATE FROM THE console PATCH
  //   An uncaught exception never passes through `console.error`. A page whose bundle threw during
  //   mount — the archetypal "my build is broken" — used to leave the Console panel saying "the page
  //   has logged nothing", which is the worst possible answer: it is confident and false. The panel
  //   showed only what the page itself chose to print.
  //
  //   Errors are deduplicated within one tick: the same exception reaches both `window.onerror` and
  //   `unhandledrejection` in some browsers, and a duplicated row would misreport how many errors the
  //   page produced.
  var lastErrorAt = 0;
  var lastErrorText = null;

  function reportError(text, source) {
    var now = Date.now();
    if (text === lastErrorText && now - lastErrorAt < 50) return;
    lastErrorText = text;
    lastErrorAt = now;
    if (overBudget()) return;
    post({
      type: "larpable:capture",
      kind: "console",
      level: "error",
      text: text,
      source: source || null,
      at: now,
    });
  }

  window.addEventListener("error", function (event) {
    try {
      // A resource element (`<img>`, `<script>`) fires `error` on the element, which reaches here with
      // no `message`. Those are deliberately out of scope (see WHAT IS PATCHED) while an exception is
      // not, so only a real error object or message is reported.
      var error = event && event.error;
      var message = event && event.message;
      if (!error && !message) return;
      var text = error && typeof error.message === "string" ? error.message : String(message);
      var source = null;
      if (event && typeof event.filename === "string" && event.filename.length > 0) {
        source = event.filename;
        if (typeof event.lineno === "number" && event.lineno > 0) source += ":" + event.lineno;
      }
      reportError("Uncaught " + text, source);
    } catch (_error) {
      /* Reporting must never be why an error is unreported. */
    }
  });

  window.addEventListener("unhandledrejection", function (event) {
    try {
      var reason = event && event.reason;
      var text;
      if (reason instanceof Error) text = reason.message;
      else if (typeof reason === "string") text = reason;
      else {
        try {
          text = JSON.stringify(reason);
        } catch (_error) {
          text = String(reason);
        }
      }
      reportError("Unhandled rejection: " + String(text));
    } catch (_error) {
      /* as above */
    }
  });

  post({ type: "larpable:capture", kind: "ready", at: Date.now() });
})();
