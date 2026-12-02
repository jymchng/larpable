import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  browserStorage,
  createMentionSearch,
  extractMentions,
  fuzzyScore,
  insertMention,
  loadRecent,
  MENTION_DEBOUNCE_MS,
  mentionAt,
  rankCandidates,
  readJson,
  RECENT_LIMIT,
  recentKey,
  rememberRecent,
  writeJson,
  type KeyValueStorage,
  type MentionSearchState,
} from "../../src/composer/mentions";
import type { SearchOutcome, WorkspaceEntry, WorkspaceService } from "../../src/workspace/types";
import { createMemoryWorkspace } from "../workspace/memory-service";

function memoryStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

describe("mentionAt", () => {
  it("finds a mention at the start of the text", () => {
    expect(mentionAt("@src", 4)).toEqual({ query: "src", start: 0, end: 4 });
    expect(mentionAt("@", 1)).toEqual({ query: "", start: 0, end: 1 });
  });

  it("finds a mention after whitespace", () => {
    expect(mentionAt("look at @src/Ap", 15)).toEqual({ query: "src/Ap", start: 8, end: 15 });
    expect(mentionAt("line\n@x", 7)).toEqual({ query: "x", start: 5, end: 7 });
  });

  it("ignores @ inside words such as email addresses", () => {
    expect(mentionAt("me@example.com", 14)).toBeNull();
    expect(mentionAt("a@b", 3)).toBeNull();
  });

  it("only reads up to the caret", () => {
    expect(mentionAt("see @src/App.tsx now", 8)).toEqual({ query: "src", start: 4, end: 8 });
    expect(mentionAt("see @src/App.tsx now", 20)).toBeNull();
    expect(mentionAt("see @src now", 3)).toBeNull();
  });

  it("is null without an @", () => {
    expect(mentionAt("hello world", 5)).toBeNull();
    expect(mentionAt("", 0)).toBeNull();
  });
});

describe("insertMention", () => {
  it("inserts the path with a trailing space at the end", () => {
    const text = "fix @sr";
    const token = mentionAt(text, text.length)!;
    expect(insertMention(text, token, "src/App.tsx")).toEqual({ text: "fix @src/App.tsx ", caret: 17 });
  });

  it("replaces the rest of the token under the caret", () => {
    const text = "fix @srXX please";
    const token = mentionAt(text, 7)!;
    const result = insertMention(text, token, "src/a.ts");
    expect(result.text).toBe("fix @src/a.ts please");
    expect(result.caret).toBe(14);
    expect(result.text.slice(0, result.caret)).toBe("fix @src/a.ts ");
  });

  it("does not add a second space before existing whitespace", () => {
    const text = "@a\nnext";
    const token = mentionAt(text, 2)!;
    expect(insertMention(text, token, "abc.ts")).toEqual({ text: "@abc.ts\nnext", caret: 8 });
  });
});

describe("extractMentions", () => {
  it("returns every mention once, in order", () => {
    expect(extractMentions("@a.ts and @b.ts then @a.ts")).toEqual(["a.ts", "b.ts"]);
  });

  it("strips trailing punctuation and a ./ prefix", () => {
    expect(extractMentions("see @src/App.tsx. Also @lib/x.ts), (@not-a-mention) @./README.md! @'q'")).toEqual(["src/App.tsx", "lib/x.ts", "README.md", "'q"]);
  });

  it("keeps directories' trailing slash and ignores bare @/ and @", () => {
    expect(extractMentions("@src/ @/ @ @src")).toEqual(["src/", "src"]);
  });

  it("ignores emails and punctuation-only tokens", () => {
    expect(extractMentions("mail me@example.com @... @x")).toEqual(["x"]);
  });
});

describe("fuzzyScore", () => {
  it("ranks exact > prefix > substring > path substring > fuzzy name > fuzzy path", () => {
    const query = "app";
    const scores = [
      fuzzyScore(query, "src/app"),
      fuzzyScore(query, "src/apple.ts"),
      fuzzyScore(query, "src/myapp.ts"),
      fuzzyScore(query, "app/x.ts"),
      fuzzyScore(query, "src/a_p_p.ts"),
      fuzzyScore(query, "a/p/p/x.ts"),
    ];
    expect(scores.every((score) => score !== null)).toBe(true);
    for (let i = 1; i < scores.length; i += 1) expect(scores[i - 1]!).toBeGreaterThan(scores[i]!);
    expect(scores[0]).toBe(1000);
    expect(fuzzyScore(query, "zzz.ts")).toBeNull();
  });

  it("matches the full path exactly and ignores case and trailing slashes", () => {
    expect(fuzzyScore("src/a.ts", "src/a.ts")).toBe(1000);
    expect(fuzzyScore("SRC", "src/")).toBe(1000);
  });

  it("is 1 for an empty query", () => {
    expect(fuzzyScore("", "anything")).toBe(1);
    expect(fuzzyScore("   ", "anything")).toBe(1);
  });

  it("prefers shorter names and tighter subsequences", () => {
    expect(fuzzyScore("ap", "app.ts")!).toBeGreaterThan(fuzzyScore("ap", "application.ts")!);
    expect(fuzzyScore("abc", "axbxc")!).toBeGreaterThan(fuzzyScore("abc", "axxbxxc")!);
    expect(fuzzyScore("ts", "ats")!).toBeGreaterThan(fuzzyScore("ts", "aats")!);
  });

  it("caps the fuzzy path gap penalty", () => {
    const path = `a/${"x/".repeat(200)}b/c`;
    expect(fuzzyScore("ab", path)).toBe(1);
  });
});

describe("rankCandidates", () => {
  const file = (path: string) => ({ path, kind: "file" as const });

  it("sorts by score, then shorter path, then alphabetically", () => {
    const ranked = rankCandidates("", [file("bb/x"), file("aa/x"), file("a")]);
    expect(ranked.map((entry) => entry.path)).toEqual(["a", "aa/x", "bb/x"]);
    expect(ranked.every((entry) => entry.score === 1 && !entry.recent)).toBe(true);
  });

  it("drops non-matches and duplicates and respects the limit", () => {
    const ranked = rankCandidates("app", [file("app.ts"), file("app.ts"), file("zzz"), file("lib/app.ts"), file("apple.ts")], [], 2);
    expect(ranked.map((entry) => entry.path)).toEqual(["app.ts", "lib/app.ts"]);
  });

  it("gives recent paths a bonus and flags them, newest first", () => {
    const ranked = rankCandidates("", [file("a"), file("b"), file("c")], ["c", "b"]);
    expect(ranked.map((entry) => [entry.path, entry.recent, entry.score])).toEqual([
      ["c", true, 51],
      ["b", true, 50],
      ["a", false, 1],
    ]);
  });

  it("caps the recency bonus at position 49", () => {
    const recent = Array.from({ length: 60 }, (_, index) => `r${String(index)}`);
    const ranked = rankCandidates("", [file("r55")], recent);
    expect(ranked[0]).toMatchObject({ score: 2, recent: true });
  });

  it("defaults to 20 results", () => {
    const many = Array.from({ length: 30 }, (_, index) => file(`f${String(index)}`));
    expect(rankCandidates("", many)).toHaveLength(20);
  });
});

describe("storage helpers", () => {
  it("readJson falls back on null storage, missing keys and garbage", () => {
    const storage = memoryStorage();
    expect(readJson(null, "k", 5)).toBe(5);
    expect(readJson(storage, "k", 5)).toBe(5);
    storage.map.set("k", "{not json");
    expect(readJson(storage, "k", 5)).toBe(5);
    storage.map.set("k", "[1,2]");
    expect(readJson(storage, "k", [] as number[])).toEqual([1, 2]);
  });

  it("readJson falls back when getItem throws", () => {
    const storage: KeyValueStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(readJson(storage, "k", "x")).toBe("x");
  });

  it("writeJson writes JSON, ignores null storage and swallows setItem errors", () => {
    const storage = memoryStorage();
    writeJson(storage, "k", { a: 1 });
    expect(storage.map.get("k")).toBe('{"a":1}');
    expect(() => writeJson(null, "k", 1)).not.toThrow();
    const full: KeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceeded");
      },
      removeItem: () => undefined,
    };
    expect(() => writeJson(full, "k", 1)).not.toThrow();
  });

  it("browserStorage is null where localStorage does not exist", () => {
    expect(typeof localStorage).toBe("undefined");
    expect(browserStorage()).toBeNull();
  });

  it("browserStorage returns localStorage when present and null when access throws", () => {
    const fake = memoryStorage();
    vi.stubGlobal("localStorage", fake);
    try {
      expect(browserStorage()).toBe(fake);
    } finally {
      vi.unstubAllGlobals();
    }
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      expect(browserStorage()).toBeNull();
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});

describe("recent files", () => {
  it("remembers paths most-recent-first without duplicates", () => {
    const storage = memoryStorage();
    expect(loadRecent("p", storage)).toEqual([]);
    rememberRecent("p", "a", storage);
    rememberRecent("p", "b", storage);
    expect(rememberRecent("p", "a", storage)).toEqual(["a", "b"]);
    expect(loadRecent("p", storage)).toEqual(["a", "b"]);
    expect(storage.map.get(recentKey("p"))).toBe('["a","b"]');
    expect(loadRecent("other", storage)).toEqual([]);
  });

  it("is bounded by the limit", () => {
    const storage = memoryStorage();
    for (const path of ["a", "b", "c", "d"]) rememberRecent("p", path, storage, 3);
    expect(loadRecent("p", storage)).toEqual(["d", "c", "b"]);
    for (let i = 0; i < RECENT_LIMIT + 5; i += 1) rememberRecent("q", `f${String(i)}`, storage);
    expect(loadRecent("q", storage)).toHaveLength(RECENT_LIMIT);
    expect(loadRecent("q", storage)[0]).toBe(`f${String(RECENT_LIMIT + 4)}`);
  });

  it("falls back to [] on garbage and drops non-strings", () => {
    const storage = memoryStorage();
    storage.map.set(recentKey("p"), "garbage");
    expect(loadRecent("p", storage)).toEqual([]);
    storage.map.set(recentKey("p"), '{"a":1}');
    expect(loadRecent("p", storage)).toEqual([]);
    storage.map.set(recentKey("p"), '["a",1,null,"b"]');
    expect(loadRecent("p", storage)).toEqual(["a", "b"]);
  });

  it("works without storage", () => {
    expect(loadRecent("p", null)).toEqual([]);
    expect(rememberRecent("p", "a", null)).toEqual(["a"]);
    expect(loadRecent("p")).toEqual([]);
    expect(rememberRecent("p", "a")).toEqual(["a"]);
  });
});

/* ------------------------------------------------------------ search driver */

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createMentionSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (service: WorkspaceService | null, options?: { debounceMs?: number; maxResults?: number }) => {
    const states: MentionSearchState[] = [];
    const search = createMentionSearch(service, (state) => states.push(state), options);
    return { states, search };
  };

  it("emits loading immediately and debounces the search", async () => {
    const service = createMemoryWorkspace({ "src/App.tsx": "x", "src/app.css": "y" });
    const spy = vi.spyOn(service, "search");
    const { states, search } = setup(service);
    search.query("a");
    expect(states).toEqual([{ status: "loading", query: "a" }]);
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS - 1);
    search.query("ap");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS - 1);
    search.query("app");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS - 1);
    expect(spy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("app", expect.objectContaining({ mode: "name", maxResults: 50 }));
    expect(states.map((state) => state.status)).toEqual(["loading", "loading", "loading", "ready"]);
    expect(states[3]).toEqual({
      status: "ready",
      query: "app",
      directory: null,
      complete: true,
      candidates: [
        { path: "src/app.css", kind: "file" },
        { path: "src/App.tsx", kind: "file" },
      ],
    });
  });

  it("lists the root for an empty query", async () => {
    const service = createMemoryWorkspace({ "a.txt": "a", "src/b.ts": "b" });
    const list = vi.spyOn(service, "list");
    const { states, search } = setup(service);
    search.query("");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(list).toHaveBeenCalledWith("", expect.anything());
    expect(states.at(-1)).toEqual({
      status: "ready",
      query: "",
      directory: "",
      complete: true,
      candidates: [
        { path: "src", kind: "directory" },
        { path: "a.txt", kind: "file" },
      ],
    });
  });

  it("lists a directory for a query ending in /", async () => {
    const service = createMemoryWorkspace({ "src/a.ts": "a", "src/b.ts": "b", "src/c.ts": "c" });
    const list = vi.spyOn(service, "list");
    const { states, search } = setup(service, { maxResults: 2, debounceMs: 10 });
    search.query("src//");
    await vi.advanceTimersByTimeAsync(10);
    expect(list).toHaveBeenCalledWith("src", expect.anything());
    expect(states.at(-1)).toMatchObject({ status: "ready", directory: "src", complete: false, candidates: [{ path: "src/a.ts" }, { path: "src/b.ts" }] });
  });

  it("uses path mode when the query contains a slash", async () => {
    const service = createMemoryWorkspace({ "src/a.ts": "a", "lib/a.ts": "a" });
    const spy = vi.spyOn(service, "search");
    const { states, search } = setup(service);
    search.query("src/a");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(spy).toHaveBeenCalledWith("src/a", expect.objectContaining({ mode: "path" }));
    expect(states.at(-1)).toMatchObject({ status: "ready", candidates: [{ path: "src/a.ts", kind: "file" }] });
  });

  it("reports incomplete search outcomes", async () => {
    const service = createMemoryWorkspace({});
    vi.spyOn(service, "search").mockResolvedValue({ results: [{ path: "x" }], complete: false, engine: "rg" });
    const { states, search } = setup(service);
    search.query("x");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(states.at(-1)).toMatchObject({ status: "ready", complete: false });
  });

  it("drops results for a stale query", async () => {
    const service = createMemoryWorkspace({});
    const first = deferred<SearchOutcome>();
    const second = deferred<SearchOutcome>();
    const signals: AbortSignal[] = [];
    vi.spyOn(service, "search").mockImplementation((query, options) => {
      signals.push(options!.signal!);
      return query === "a" ? first.promise : second.promise;
    });
    const { states, search } = setup(service);
    search.query("a");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    search.query("ab");
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    second.resolve({ results: [{ path: "ab.ts" }], complete: true, engine: "listing" });
    first.resolve({ results: [{ path: "a.ts" }], complete: true, engine: "listing" });
    await vi.advanceTimersByTimeAsync(0);
    const ready = states.filter((state) => state.status === "ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ query: "ab", candidates: [{ path: "ab.ts" }] });
  });

  it("drops errors from an aborted request", async () => {
    const service = createMemoryWorkspace({});
    const first = deferred<SearchOutcome>();
    vi.spyOn(service, "search").mockImplementationOnce(() => first.promise).mockResolvedValue({ results: [], complete: true, engine: "listing" });
    const { states, search } = setup(service);
    search.query("a");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    search.query("b");
    first.reject(new Error("aborted"));
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(states.map((state) => state.status)).toEqual(["loading", "loading", "ready"]);
  });

  it("is unavailable without a service or when the service is not available", async () => {
    const none = setup(null);
    none.search.query("a");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(none.states.at(-1)).toMatchObject({ status: "unavailable" });

    const service = createMemoryWorkspace({ "a": "a" });
    service.setAvailable(false);
    const off = setup(service);
    off.search.query("a");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(off.states.at(-1)).toEqual({ status: "unavailable", message: "Workspace files are not available until the machine is running." });
  });

  it("maps an UNAVAILABLE error to unavailable and others to error", async () => {
    const service = createMemoryWorkspace({});
    const search = vi.spyOn(service, "search");
    const { states, search: driver } = setup(service);

    search.mockRejectedValueOnce(Object.assign(new Error("down"), { code: "UNAVAILABLE" }));
    driver.query("a");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(states.at(-1)).toMatchObject({ status: "unavailable" });

    search.mockRejectedValueOnce(Object.assign(new Error("disk"), { code: "IO_ERROR" }));
    driver.query("b");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(states.at(-1)).toEqual({ status: "error", query: "b", message: "disk" });

    search.mockRejectedValueOnce("plain");
    driver.query("c");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(states.at(-1)).toEqual({ status: "error", query: "c", message: "plain" });

    const list = vi.spyOn(service, "list").mockRejectedValueOnce(null);
    driver.query("");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    expect(list).toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ status: "error", query: "", message: "null" });
  });

  it("stops reporting after dispose", async () => {
    const service = createMemoryWorkspace({ "a": "a" });
    const pending = deferred<WorkspaceEntry[]>();
    vi.spyOn(service, "list").mockReturnValue(pending.promise);
    const spy = vi.spyOn(service, "search");
    const { states, search } = setup(service);

    search.query("x");
    search.dispose();
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS * 2);
    expect(spy).not.toHaveBeenCalled();
    expect(states).toEqual([{ status: "loading", query: "x" }]);

    search.query("y");
    expect(states).toHaveLength(1);
  });

  it("drops an in-flight result after dispose", async () => {
    const service = createMemoryWorkspace({ "a": "a" });
    const pending = deferred<WorkspaceEntry[]>();
    vi.spyOn(service, "list").mockReturnValue(pending.promise);
    const { states, search } = setup(service);
    search.query("");
    await vi.advanceTimersByTimeAsync(MENTION_DEBOUNCE_MS);
    search.dispose();
    pending.resolve([{ path: "a", name: "a", kind: "file", size: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual([{ status: "loading", query: "" }]);
  });
});
