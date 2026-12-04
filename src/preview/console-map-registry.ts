/**
 * Holds the build's source maps so `describeConsole` can resolve a location synchronously.
 *
 * ## Why a registry exists at all
 *
 * `resolvePosition` needs the map object; `describeConsole` is synchronous (it builds a tool result from
 * an already-collected buffer). Fetching a `.map` mid-render is therefore not an option, so the maps are
 * fetched ahead of time and looked up from a cache.
 *
 * ## The limitation, stated rather than hidden
 *
 * A console line's generated file is only known *when the line arrives*, so the very first read after a
 * page logs something cannot have that file's map yet: `resolve` returns null, the caller prints the
 * generated location, and a fetch starts. The next read maps. This is deliberate — the alternative is
 * either a blocking fetch inside a render path or a made-up location, and both are worse than a console
 * line that is merely un-improved for one read.
 *
 * ## Why failures are remembered as failures
 *
 * A build that ships no `.map` answers 404 for every entry. Retrying that on every console read would put
 * a request behind every keystroke in the agent loop. So a miss is recorded and not retried for the life
 * of this build id; `forget()` exists for the case where the preview reloads with new bytes.
 */

import { resolvePosition, parseConsoleSource, type OriginalPosition } from "./source-map";

/** How many maps to keep. A build has a handful; a runaway would be a symptom, not a normal case. */
const MAX_MAPS = 32;

/** What the registry needs: the raw bytes of a path the preview serves. */
export type MapLoader = (path: string) => Promise<string | null>;

export interface ConsoleMapRegistry {
  /**
   * Resolve `source` to a structured position, or null. Same cache and same rules as `resolve`, but
   * returns the parts instead of a rendered string, for a caller that needs the file and line separately
   * (the Console panel's click-through).
   */
  locate(source: string): OriginalPosition | null;
  /**
   * Resolve `source` (as the page reported it) to a source location, or null.
   *
   * Synchronous and cache-only: it never fetches. A null means "not mapped *yet*, or not mappable", and
   * the caller must keep showing the generated location — the two cases are indistinguishable here on
   * purpose, because from the caller's point of view they lead to the same correct behaviour.
   */
  resolve(source: string): string | null;
  /**
   * Start loading whatever maps the given console sources need. Safe to call on every read.
   *
   * `mapPathFor` turns a generated file into the path its map is served at; the caller owns that rule
   * because only it knows its preview's URL layout.
   */
  prefetch(sources: readonly string[], mapPathFor: (generatedFile: string) => string): void;
  /** Drop everything, for a new build id whose bytes differ. */
  forget(): void;
  /** How many maps are loaded and usable. For tests and diagnostics, not for display. */
  loaded(): number;
}

/** The conventional map path: bundle.js → bundle.js.map, with the query stripped. */
export function conventionalMapPath(generatedFile: string): string {
  const withoutQuery = generatedFile.split("?")[0] ?? generatedFile;
  return `${withoutQuery}.map`;
}

/**
 * Create a registry over `load`.
 *
 * `now` is injectable so a test can assert the retry-suppression rule without waiting.
 */
export function createConsoleMapRegistry(load: MapLoader): ConsoleMapRegistry {
  /** file → parsed map, or `null` for "this build has no usable map for it" (a remembered miss). */
  const maps = new Map<string, unknown | null>();
  /** Files with a fetch in flight, so ten console reads do not start ten requests for one file. */
  const inFlight = new Set<string>();

  const record = (file: string, map: unknown | null): void => {
    // Bounded: oldest first, because the newest build is the one being debugged.
    if (maps.size >= MAX_MAPS) {
      const oldest = maps.keys().next();
      if (oldest.done !== true) maps.delete(oldest.value);
    }
    maps.set(file, map);
  };

  return {
    locate(source: string): OriginalPosition | null {
      const position = parseConsoleSource(source);
      if (position === null) return null;
      const map = maps.get(position.file);
      // Same rule as `resolve`: undefined means "not fetched yet", null means "fetched and unusable".
      // Neither is a licence to guess.
      if (map === undefined || map === null) return null;
      return resolvePosition(map, position);
    },

    resolve(source: string): string | null {
      const position = parseConsoleSource(source);
      if (position === null) return null;
      const map = maps.get(position.file);
      // `undefined` = never fetched (do not guess); `null` = fetched and unusable (do not claim).
      if (map === undefined || map === null) return null;
      const original = resolvePosition(map, position);
      if (original === null) return null;
      // Reuse the same rendering the module already provides, so there is one format.
      return original.name === null
        ? `${original.file}:${String(original.line)}:${String(original.column)}`
        : `${original.file}:${String(original.line)}:${String(original.column)} (${original.name})`;
    },

    prefetch(sources: readonly string[], mapPathFor: (generatedFile: string) => string): void {
      for (const source of sources) {
        const position = parseConsoleSource(source);
        if (position === null) continue;
        const file = position.file;
        // Already loaded, already known-missing, or already being fetched: nothing to do.
        if (maps.has(file) || inFlight.has(file)) continue;
        inFlight.add(file);
        void load(mapPathFor(file))
          .then((text) => {
            if (text === null) return record(file, null);
            try {
              record(file, JSON.parse(text) as unknown);
            } catch {
              // A `.map` that is not JSON is a build problem; remembered as unusable so it is not retried.
              record(file, null);
            }
          })
          .catch(() => {
            // A rejected fetch is a missing map as far as this console is concerned.
            record(file, null);
          })
          .finally(() => {
            inFlight.delete(file);
          });
      }
    },

    forget(): void {
      maps.clear();
      inFlight.clear();
    },

    loaded(): number {
      let count = 0;
      for (const map of maps.values()) if (map !== null) count += 1;
      return count;
    },
  };
}
