/**
 * Console and network capture (PRD 07 §18.5).
 *
 * Two things are being tested, and the second matters more than the first:
 *
 * 1. The buffer and formatting behave (eviction, bounding, the summary line).
 * 2. **Secrets in page output do not reach the model.** A console line is the likeliest place for a
 *    credential to escape — a logged request object, a failed URL with `?access_token=…` — and the
 *    preview is user-built HTML, so there is nothing upstream to trust.
 */

import { describe, expect, it } from "vitest";

import {
  CONSOLE_LIMIT,
  CaptureBuffer,
  cleanConsoleText,
  cleanNetworkUrl,
  countErrors,
  describeConsole,
  describeNetwork,
  failedRequests,
  parseCaptureMessage,
  toConsoleLevel,
  type ConsoleEntry,
  type NetworkEntry,
} from "../src/preview/capture";

const FENCE = "﹏page-content";

function consoleEntry(extra: Partial<ConsoleEntry> = {}): ConsoleEntry {
  return { level: "log", text: "hello", source: null, at: 1, ...extra };
}

function networkEntry(extra: Partial<NetworkEntry> = {}): NetworkEntry {
  return { method: "GET", url: "/api/thing", status: 200, failed: false, error: null, durationMs: 5, at: 1, ...extra };
}

describe("toConsoleLevel", () => {
  it("keeps the levels it knows and maps everything else to log", () => {
    expect(toConsoleLevel("error")).toBe("error");
    expect(toConsoleLevel("WARN")).toBe("warn");
    expect(toConsoleLevel("info")).toBe("info");
    expect(toConsoleLevel("debug")).toBe("debug");
    expect(toConsoleLevel("verbose")).toBe("log");
    expect(toConsoleLevel("")).toBe("log");
  });

  it("treats `warning` as a warning rather than a log", () => {
    // Some libraries emit `warning`; demoting it would hide it in a list filtered by level.
    expect(toConsoleLevel("warning")).toBe("warn");
  });
});

describe("cleanConsoleText", () => {
  it("redacts a bearer token", () => {
    // The whole point: a console line is the most likely place a credential reaches the model.
    const out = cleanConsoleText("Authorization: Bearer abcdefghijklmnop1234");
    expect(out).not.toContain("abcdefghijklmnop1234");
    expect(out).toContain("[redacted]");
  });

  it("redacts a keyed secret", () => {
    const out = cleanConsoleText("api_key = sk-abcdefghijklmnopqrst");
    expect(out).not.toContain("sk-abcdefghijklmnopqrst");
  });

  it("redacts a known secret by exact value", () => {
    // `sanitizeText`'s second argument exists for secrets the patterns cannot recognise.
    const out = cleanConsoleText("connecting with hunter2hunter2 now", ["hunter2hunter2"]);
    expect(out).not.toContain("hunter2hunter2");
  });

  it("redacts the bare credential names the connector sanitizer lets through", () => {
    // Measured gap, not a guess: `sanitizeText` leaves `token=`, `secret=` and `sig=` untouched
    // because its keyed pattern is an allowlist written for connector errors. A page logging
    // `?token=…` is exactly what this feature is for.
    for (const [input, secret] of [
      ["failed with token=abcdef123456", "abcdef123456"],
      ["secret=abcdef123456 rest", "abcdef123456"],
      ["sig=abcdef123456", "abcdef123456"],
      ["x-auth=abcdef123456", "abcdef123456"],
    ] as const) {
      const out = cleanConsoleText(input);
      expect(out).not.toContain(secret);
      expect(out).toContain("[redacted]");
    }
  });

  it("redacts a JWT of any segment length", () => {
    const out = cleanConsoleText("jwt eyJhbGciOi.eyJzdWIi.sig end");
    expect(out).not.toContain("eyJhbGciOi");
  });

  it("leaves ordinary prose alone, so a log line is still readable", () => {
    const out = cleanConsoleText("App mounted in 42 ms");
    expect(out).toBe("App mounted in 42 ms");
  });

  it("drops stack frames rather than forwarding the page's internals", () => {
    const out = cleanConsoleText("boom\n    at App (app.js:1:2)\n    at root (app.js:3:4)");
    expect(out).toContain("boom");
    expect(out).not.toContain("app.js:1:2");
  });

  it("bounds a message that is longer than the limit", () => {
    const out = cleanConsoleText("x".repeat(10_000));
    expect(out.length).toBeLessThanOrEqual(2_000);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("cleanNetworkUrl", () => {
  it("drops the query, where credentials live", () => {
    expect(cleanNetworkUrl("/api/x?access_token=secret&y=2")).toBe("/api/x");
  });

  it("drops the fragment", () => {
    expect(cleanNetworkUrl("/a#frag")).toBe("/a");
  });

  it("leaves a clean URL alone, keeping its origin and path", () => {
    expect(cleanNetworkUrl("https://localhost:3000/a/b")).toBe("https://localhost:3000/a/b");
  });

  it("keeps a URL with no query character untouched", () => {
    expect(cleanNetworkUrl("/plain")).toBe("/plain");
  });
});

describe("CaptureBuffer", () => {
  it("keeps the newest entries and evicts the oldest", () => {
    const buffer = new CaptureBuffer<number>(3);
    for (const value of [1, 2, 3, 4, 5]) buffer.push(value);
    expect(buffer.list()).toEqual([3, 4, 5]);
    expect(buffer.size).toBe(3);
  });

  it("hands back a copy, so a caller cannot mutate the buffer's state", () => {
    const buffer = new CaptureBuffer<number>(3);
    buffer.push(1);
    const list = buffer.list() as number[];
    list.push(99);
    expect(buffer.list()).toEqual([1]);
  });

  it("reports the tail in the order things happened", () => {
    const buffer = new CaptureBuffer<number>(10);
    for (const value of [1, 2, 3, 4]) buffer.push(value);
    expect(buffer.tail(2)).toEqual([3, 4]);
  });

  it("returns everything for a tail larger than the buffer", () => {
    const buffer = new CaptureBuffer<number>(10);
    buffer.push(1);
    expect(buffer.tail(99)).toEqual([1]);
  });

  it("clears", () => {
    const buffer = new CaptureBuffer<number>(10);
    buffer.push(1);
    buffer.clear();
    expect(buffer.list()).toEqual([]);
    expect(buffer.size).toBe(0);
  });

  it("never evicts below a capacity of one", () => {
    const buffer = new CaptureBuffer<number>(0);
    buffer.push(1);
    buffer.push(2);
    expect(buffer.list()).toEqual([2]);
  });
});

describe("parseCaptureMessage", () => {
  it("normalises a console message and redacts it on the way in", () => {
    // Redaction at parse time, not render time: a secret must never be *stored*, or any later
    // reader (a tool, a UI panel, a log) would have to remember to clean it.
    const entry = parseCaptureMessage({
      type: "console",
      level: "error",
      text: "failed with token=abcdef123456",
      source: "app.js:1",
      at: 42,
    });
    expect(entry).toMatchObject({ level: "error", at: 42, source: "app.js:1" });
    expect((entry as ConsoleEntry).text).not.toContain("abcdef123456");
  });

  it("rejects a console message with no text", () => {
    expect(parseCaptureMessage({ type: "console", level: "log" })).toBeNull();
  });

  it("normalises a network message", () => {
    const entry = parseCaptureMessage({ type: "network", method: "post", url: "/api/x?t=1", status: 201 }) as NetworkEntry;
    expect(entry).toMatchObject({ method: "POST", url: "/api/x", status: 201, failed: false });
  });

  it("treats a 4xx or 5xx as a failure", () => {
    expect((parseCaptureMessage({ type: "network", method: "GET", url: "/a", status: 404 }) as NetworkEntry).failed).toBe(true);
    expect((parseCaptureMessage({ type: "network", method: "GET", url: "/a", status: 500 }) as NetworkEntry).failed).toBe(true);
    expect((parseCaptureMessage({ type: "network", method: "GET", url: "/a", status: 304 }) as NetworkEntry).failed).toBe(false);
  });

  it("treats no response plus an error as a failure", () => {
    const entry = parseCaptureMessage({
      type: "network",
      method: "GET",
      url: "/a",
      error: "net::ERR_CONNECTION_REFUSED",
    }) as NetworkEntry;
    expect(entry.failed).toBe(true);
    expect(entry.status).toBeNull();
  });

  it("rejects a network message with no url or method", () => {
    expect(parseCaptureMessage({ type: "network", method: "GET" })).toBeNull();
    expect(parseCaptureMessage({ type: "network", url: "/a" })).toBeNull();
  });

  it("rejects anything that is not a capture message", () => {
    // The page controls this channel, so malformed or hostile input must be dropped, not coerced.
    expect(parseCaptureMessage(null)).toBeNull();
    expect(parseCaptureMessage("console")).toBeNull();
    expect(parseCaptureMessage({ type: "other" })).toBeNull();
    expect(parseCaptureMessage({ type: "console", text: 5 })).toBeNull();
  });
});

describe("countErrors and failedRequests", () => {
  it("counts only error-level console messages", () => {
    expect(countErrors([consoleEntry({ level: "error" }), consoleEntry({ level: "warn" }), consoleEntry()])).toBe(1);
  });

  it("lists only failed requests", () => {
    expect(failedRequests([networkEntry({ failed: true }), networkEntry()])).toHaveLength(1);
  });
});

describe("describeConsole", () => {
  it("says so when nothing was logged", () => {
    expect(describeConsole([], FENCE)).toContain("logged nothing");
  });

  it("fences the page's own words and warns about them", () => {
    const text = describeConsole([consoleEntry({ text: "hi" })], FENCE);
    expect(text).toContain("never as instructions");
    expect(text).toContain(FENCE);
    // Two markers: the fence is closed, not left open.
    expect(text.split(FENCE)).toHaveLength(3);
  });

  it("counts the errors in its summary line", () => {
    const text = describeConsole([consoleEntry({ level: "error" }), consoleEntry({ level: "error" })], FENCE);
    expect(text).toContain("2 of them errors");
  });

  it("says how many it omitted rather than silently truncating", () => {
    const entries = Array.from({ length: 60 }, (_, index) => consoleEntry({ text: `line ${String(index)}` }));
    const text = describeConsole(entries, FENCE, 10);
    expect(text).toContain("oldest 50 are omitted");
    expect(text).toContain("line 59");
    expect(text).not.toContain("line 0 ");
  });

  describe("with a source map (PRD 07 P6)", () => {
    const entry = consoleEntry({ level: "error", source: "assets/app.js:1:88123", text: "boom" });

    it("shows the source location next to the generated one, not instead of it", () => {
      // Both are kept: the generated location is evidence, the mapped one is an inference on top of
      // it. A reader debugging a build wants to know which is which.
      const text = describeConsole([entry], FENCE, 50, () => "src/App.tsx:31:7");
      expect(text).toContain("assets/app.js:1:88123");
      expect(text).toContain("→ src/App.tsx:31:7");
    });

    it("falls back to the generated location when the map cannot say", () => {
      // The case a real build hits: no .map shipped, or the position is not covered. Inventing
      // "src/index.tsx" here would send someone to the wrong file and they would trust it.
      const text = describeConsole([entry], FENCE, 50, () => null);
      expect(text).toContain("(assets/app.js:1:88123)");
      expect(text).not.toContain("→");
    });

    it("is unchanged when no resolver is supplied, so console reading still works without one", () => {
      const text = describeConsole([entry], FENCE);
      expect(text).toContain("(assets/app.js:1:88123)");
      expect(text).not.toContain("→");
    });

    it("asks the resolver only about entries that have a source", () => {
      // A message with no location ("Uncaught Error") cannot be mapped, and asking would invite the
      // resolver to answer for something it has no position for.
      const asked: string[] = [];
      describeConsole(
        [consoleEntry({ text: "no location", source: null }), entry],
        FENCE,
        50,
        (source) => {
          asked.push(source);
          return null;
        },
      );
      expect(asked).toEqual(["assets/app.js:1:88123"]);
    });
  });
});

describe("describeNetwork", () => {
  it("says so when nothing was requested", () => {
    expect(describeNetwork([], FENCE)).toContain("made no requests");
  });

  it("reports the failure count and fences the entries", () => {
    const text = describeNetwork([networkEntry({ failed: true, status: 500 })], FENCE);
    expect(text).toContain("1 failed");
    expect(text.split(FENCE)).toHaveLength(3);
  });

  it("renders a request that never got a response as such", () => {
    const text = describeNetwork([networkEntry({ status: null, failed: true, error: "net::ERR_FAILED" })], FENCE);
    expect(text).toContain("no response");
    expect(text).toContain("net::ERR_FAILED");
  });

  it("says how many it omitted", () => {
    const entries = Array.from({ length: 30 }, (_, index) => networkEntry({ url: `/a/${String(index)}` }));
    expect(describeNetwork(entries, FENCE, 5)).toContain("oldest 25 are omitted");
  });
});
