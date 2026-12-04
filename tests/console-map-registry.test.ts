/**
 * `src/preview/console-map-registry.ts` — making the source-map resolver reachable.
 *
 * The resolver module (`source-map.ts`) was correct and tested but nothing called it, which is a feature
 * that exists only in a test file. These tests cover the wiring, and the two rules that make it safe to
 * put on a render path: it never fetches synchronously, and it never claims a mapping it has not loaded.
 */

import { describe, expect, it, vi } from "vitest";

import {
  conventionalMapPath,
  createConsoleMapRegistry,
  type MapLoader,
} from "../src/preview/console-map-registry";

/** A real v3 map shape. `AAAA,CAEA` is verified elsewhere; here it only needs to be valid. */
const MAP_JSON = JSON.stringify({ version: 3, sources: ["src/App.tsx"], names: [], mappings: "AAAA,CAEA" });

function loader(overrides: Record<string, string | null> = {}): MapLoader & { calls: string[] } {
  const calls: string[] = [];
  const load = vi.fn(async (path: string) => {
    calls.push(path);
    if (path in overrides) return overrides[path] ?? null;
    return MAP_JSON;
  }) as unknown as MapLoader & { calls: string[] };
  (load as unknown as { calls: string[] }).calls = calls;
  return Object.assign(load, { calls });
}

describe("resolve never guesses before a map is loaded", () => {
  it("returns null for a source it has not fetched, rather than inventing a location", () => {
    const registry = createConsoleMapRegistry(loader());
    // Nothing prefetched. The honest answer is "not mapped yet", and the caller keeps the generated
    // location. A guess here would be a wrong file presented as fact.
    expect(registry.resolve("assets/app.js:1:1")).toBeNull();
  });

  it("does not fetch during resolve, because it runs on a render path", () => {
    const load = loader();
    const registry = createConsoleMapRegistry(load);
    registry.resolve("assets/app.js:1:1");
    expect(load.calls).toEqual([]);
  });

  it("resolves once the map is prefetched and the fetch has settled", async () => {
    const registry = createConsoleMapRegistry(loader());
    registry.prefetch(["assets/app.js:1:2"], conventionalMapPath);
    // Let the awaited loader settle.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(registry.resolve("assets/app.js:1:2")).toBe("src/App.tsx:3:1");
  });

  it("returns null for a source that is not a location at all", () => {
    const registry = createConsoleMapRegistry(loader());
    // "Uncaught Error" has no position; asking for a mapping would invite a guess.
    expect(registry.resolve("Uncaught Error: boom")).toBeNull();
  });
});

describe("a build with no maps must not be retried forever", () => {
  it("remembers a 404 instead of refetching on every console read", async () => {
    // Without this, a build that ships no .map puts an HTTP request behind every keystroke in the agent
    // loop, because every console read calls prefetch again.
    const load = loader({ "assets/app.js.map": null });
    const registry = createConsoleMapRegistry(load);

    registry.prefetch(["assets/app.js:1:1"], conventionalMapPath);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    registry.prefetch(["assets/app.js:1:1"], conventionalMapPath);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(load.calls).toEqual(["assets/app.js.map"]);
    expect(registry.loaded()).toBe(0);
    expect(registry.resolve("assets/app.js:1:1")).toBeNull();
  });

  it("remembers a malformed map the same way", async () => {
    const load = loader({ "assets/app.js.map": "this is not json" });
    const registry = createConsoleMapRegistry(load);
    registry.prefetch(["assets/app.js:1:1"], conventionalMapPath);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    registry.prefetch(["assets/app.js:1:1"], conventionalMapPath);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(load.calls).toHaveLength(1);
  });

  it("does not start two fetches for one file when prefetch is called twice quickly", async () => {
    const load = loader();
    const registry = createConsoleMapRegistry(load);
    registry.prefetch(["assets/app.js:1:1"], conventionalMapPath);
    registry.prefetch(["assets/app.js:1:1"], conventionalMapPath);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(load.calls).toEqual(["assets/app.js.map"]);
  });
});

describe("forget is how a new build starts clean", () => {
  it("drops cached maps so a rebuild with different bytes is re-read", async () => {
    const registry = createConsoleMapRegistry(loader());
    registry.prefetch(["assets/app.js:1:2"], conventionalMapPath);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(registry.loaded()).toBe(1);

    registry.forget();
    expect(registry.loaded()).toBe(0);
    expect(registry.resolve("assets/app.js:1:2")).toBeNull();
  });
});

describe("conventionalMapPath", () => {
  it("appends .map and drops a cache-busting query", () => {
    expect(conventionalMapPath("assets/app.js")).toBe("assets/app.js.map");
    // A query would otherwise land between the name and the extension: app.js?v=1.map is not a file.
    expect(conventionalMapPath("assets/app.js?v=1")).toBe("assets/app.js.map");
  });
});
