import { describe, expect, it } from "vitest";

import { createHistoryCursor, HISTORY_LIMIT, historyKey, loadHistory, pushHistory } from "../../src/composer/history";
import type { KeyValueStorage } from "../../src/composer/mentions";

function memoryStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

describe("history storage", () => {
  it("pushes trimmed entries oldest first, per project", () => {
    const storage = memoryStorage();
    expect(loadHistory("p", storage)).toEqual([]);
    pushHistory("p", "  first  ", storage);
    expect(pushHistory("p", "second", storage)).toEqual(["first", "second"]);
    expect(loadHistory("p", storage)).toEqual(["first", "second"]);
    expect(storage.map.get(historyKey("p"))).toBe('["first","second"]');
    expect(loadHistory("q", storage)).toEqual([]);
  });

  it("collapses consecutive duplicates but keeps non-consecutive ones", () => {
    const storage = memoryStorage();
    pushHistory("p", "a", storage);
    pushHistory("p", "a ", storage);
    pushHistory("p", "b", storage);
    expect(pushHistory("p", "a", storage)).toEqual(["a", "b", "a"]);
  });

  it("ignores blank prompts without writing", () => {
    const storage = memoryStorage();
    expect(pushHistory("p", "   \n ", storage)).toEqual([]);
    expect(storage.map.has(historyKey("p"))).toBe(false);
    pushHistory("p", "x", storage);
    expect(pushHistory("p", "", storage)).toEqual(["x"]);
  });

  it("is bounded", () => {
    const storage = memoryStorage();
    for (const entry of ["1", "2", "3", "4"]) pushHistory("p", entry, storage, 3);
    expect(loadHistory("p", storage)).toEqual(["2", "3", "4"]);
    for (let i = 0; i < HISTORY_LIMIT + 10; i += 1) pushHistory("q", `e${String(i)}`, storage);
    const loaded = loadHistory("q", storage);
    expect(loaded).toHaveLength(HISTORY_LIMIT);
    expect(loaded.at(-1)).toBe(`e${String(HISTORY_LIMIT + 9)}`);
  });

  it("bounds an oversized stored list on load and drops non-strings and garbage", () => {
    const storage = memoryStorage();
    storage.map.set(historyKey("p"), JSON.stringify(Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => String(i))));
    expect(loadHistory("p", storage)).toHaveLength(HISTORY_LIMIT);
    expect(loadHistory("p", storage)[0]).toBe("5");
    storage.map.set(historyKey("p"), '["a",2,"b"]');
    expect(loadHistory("p", storage)).toEqual(["a", "b"]);
    storage.map.set(historyKey("p"), "{oops");
    expect(loadHistory("p", storage)).toEqual([]);
    storage.map.set(historyKey("p"), '"str"');
    expect(loadHistory("p", storage)).toEqual([]);
  });

  it("works without storage", () => {
    expect(loadHistory("p", null)).toEqual([]);
    expect(pushHistory("p", "x", null)).toEqual(["x"]);
    expect(loadHistory("p")).toEqual([]);
    expect(pushHistory("p", "x")).toEqual(["x"]);
  });
});

describe("createHistoryCursor", () => {
  it("walks older and newer, restoring the saved draft past the newest", () => {
    const cursor = createHistoryCursor(() => ["one", "two", "three"]);
    expect(cursor.navigating).toBe(false);
    expect(cursor.newer()).toBeNull();
    expect(cursor.older("my draft")).toBe("three");
    expect(cursor.navigating).toBe(true);
    expect(cursor.older("three")).toBe("two");
    expect(cursor.older("two")).toBe("one");
    expect(cursor.older("one")).toBeNull();
    expect(cursor.navigating).toBe(true);
    expect(cursor.newer()).toBe("two");
    expect(cursor.newer()).toBe("three");
    expect(cursor.newer()).toBe("my draft");
    expect(cursor.navigating).toBe(false);
    expect(cursor.newer()).toBeNull();
  });

  it("remembers the draft only on the first step back", () => {
    const cursor = createHistoryCursor(() => ["a", "b"]);
    cursor.older("draft");
    cursor.older("ignored");
    cursor.newer();
    expect(cursor.newer()).toBe("draft");
  });

  it("reset stops navigating and forgets the draft", () => {
    const cursor = createHistoryCursor(() => ["a", "b"]);
    cursor.older("draft");
    cursor.reset();
    expect(cursor.navigating).toBe(false);
    expect(cursor.newer()).toBeNull();
    expect(cursor.older("next")).toBe("b");
    expect(cursor.newer()).toBe("next");
  });

  it("does nothing with an empty history", () => {
    const cursor = createHistoryCursor(() => []);
    expect(cursor.older("draft")).toBeNull();
    expect(cursor.navigating).toBe(false);
    expect(cursor.newer()).toBeNull();
  });

  it("reads the entries lazily", () => {
    let list: string[] = [];
    const cursor = createHistoryCursor(() => list);
    expect(cursor.older("x")).toBeNull();
    list = ["late"];
    expect(cursor.older("x")).toBe("late");
  });

  it("returns null rather than undefined if the list shrank under it", () => {
    let list = ["a", "b", "c"];
    const cursor = createHistoryCursor(() => list);
    cursor.older("d");
    cursor.older("");
    cursor.older("");
    list = [];
    expect(cursor.newer()).toBe("d");
    list = ["a", "b", "c"];
    cursor.older("d");
    list = ["a"];
    expect(cursor.older("")).toBeNull();
  });
});
