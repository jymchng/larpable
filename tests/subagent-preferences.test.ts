// @vitest-environment jsdom
/**
 * Delegation as a real user setting (PRD 09 §7 and §15): the values are persisted, validated on
 * read, and the `enabled` switch actually decides whether `spawn_subagent` exists.
 *
 * These live in their own file rather than in `preferences.test.ts` because the subject is the
 * *delegation* half of the record and the gate it feeds, not the shell chrome — and because the
 * invalid-value matrix alone is a dozen cases. The two things the file exists to catch:
 *
 * 1. **A stored value that the gate would refuse.** Every runtime path that reads
 *    `subagents.maxConcurrent` gives it to `OrchestrationGate`, so the assertion is made against a
 *    real gate's `maxConcurrent`, not against a number this module also produced.
 * 2. **`enabled: false` being replaced by the default.** The classic falsy-default bug. It is caught
 *    by a round trip *and* by a literal stored blob, so neither a writer bug nor a reader bug hides it.
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_MAX_CONCURRENT,
  MAX_CONCURRENT_LIMIT,
  OrchestrationGate,
} from "../src/agent/orchestration";
import { toolsFor } from "../src/agent/tools";
import type { SubagentPort } from "../src/agent/tools/types";
import { subagentDelegationFor, subagentPortFor } from "../src/ui/delegation";
import {
  DEFAULT_PREFERENCES,
  DEFAULT_SUBAGENT_PREFERENCES,
  loadPreferences,
  parsePreferences,
  PREFERENCES_STORAGE_KEY,
  parseSubagentPreferences,
  savePreferences,
  serializePreferences,
  type PreferenceStorage,
} from "../src/ui/preferences";

/** A storage stub over one string, so `load`/`save` round trips can be asserted without jsdom's. */
function memoryStorage(initial: string | null = null): PreferenceStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  if (initial !== null) data.set(PREFERENCES_STORAGE_KEY, initial);
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

/** The limits the gate accepts, read off a real gate rather than restated here. */
function gateLimit(raw: unknown): number {
  return new OrchestrationGate(raw).maxConcurrent;
}

describe("subagent preferences: defaults", () => {
  it("defaults to delegation on at §7's default limit", () => {
    expect(DEFAULT_SUBAGENT_PREFERENCES).toEqual({
      enabled: true,
      maxConcurrent: DEFAULT_MAX_CONCURRENT,
    });
    // The default is the constant, not a literal: if §7 changes, this follows.
    expect(DEFAULT_SUBAGENT_PREFERENCES.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
  });

  it("reads the delegation defaults when nothing is stored at all", () => {
    const loaded = loadPreferences(null);
    expect(loaded.subagents).toEqual({ enabled: true, maxConcurrent: DEFAULT_MAX_CONCURRENT });
    expect(loadPreferences(memoryStorage()).subagents).toEqual(DEFAULT_SUBAGENT_PREFERENCES);
    expect(parsePreferences(null).subagents).toEqual(DEFAULT_SUBAGENT_PREFERENCES);
  });

  it("hands out a fresh defaults record, so a caller cannot rewrite the shared defaults", () => {
    // `DEFAULT_PREFERENCES.subagents` is one object. A shallow spread of the record would hand two
    // callers the same one, and patching it in place would change the defaults for everyone.
    const a = loadPreferences(null);
    a.subagents.maxConcurrent = 11;
    expect(DEFAULT_SUBAGENT_PREFERENCES.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
    expect(loadPreferences(null).subagents.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
  });
});

describe("subagent preferences: legacy stored records", () => {
  it("fills in delegation defaults for a record written before delegation existed", () => {
    // A LITERAL blob, not `serializePreferences` output: if a field is ever renamed, a test that
    // wrote its fixture with the same code that reads it would keep passing and ship the break.
    const legacy = JSON.stringify({
      theme: "light",
      sidebarCollapsed: true,
      preset: "developer",
      inspectorTab: "changes",
      inspectorOpen: true,
      bottomPanelOpen: true,
    });
    const parsed = parsePreferences(legacy);
    expect(parsed.subagents).toEqual({ enabled: true, maxConcurrent: DEFAULT_MAX_CONCURRENT });
    // And the rest of the old record survives — the migration is per field, not per record.
    expect(parsed.theme).toBe("light");
    expect(parsed.sidebarCollapsed).toBe(true);
    expect(parsed.preset).toBe("developer");
    expect(parsed.inspectorTab).toBe("changes");
    expect(parsed.inspectorOpen).toBe(true);
    expect(parsed.bottomPanelOpen).toBe(true);
  });

  it("loads that legacy blob through a real storage, not just the parser", () => {
    const store = memoryStorage(JSON.stringify({ theme: "light", preset: "preview" }));
    const loaded = loadPreferences(store);
    expect(loaded.theme).toBe("light");
    expect(loaded.subagents).toEqual(DEFAULT_SUBAGENT_PREFERENCES);
  });

  it("keeps a stored half-record: a missing `enabled` does not throw away a stored limit", () => {
    // A blob from a build that had only the number field. The two fields are validated separately.
    const parsed = parsePreferences(JSON.stringify({ subagents: { maxConcurrent: 7 } }));
    expect(parsed.subagents).toEqual({ enabled: true, maxConcurrent: 7 });
    const parsed2 = parsePreferences(JSON.stringify({ subagents: { enabled: false } }));
    expect(parsed2.subagents).toEqual({ enabled: false, maxConcurrent: DEFAULT_MAX_CONCURRENT });
  });

  it("treats a non-object `subagents` value as absent rather than as a half-default", () => {
    for (const bad of [null, 3, "on", [], true]) {
      expect(parseSubagentPreferences(bad)).toEqual(DEFAULT_SUBAGENT_PREFERENCES);
      expect(parsePreferences(JSON.stringify({ subagents: bad })).subagents).toEqual(
        DEFAULT_SUBAGENT_PREFERENCES,
      );
    }
  });
});

describe("subagent preferences: maxConcurrent is always a value the gate accepts", () => {
  // §7's range, stated once. Every case below must land inside it.
  const CASES: readonly { stored: unknown; label: string }[] = [
    { stored: 0, label: "0 (below the floor)" },
    { stored: -1, label: "-1 (negative)" },
    { stored: -5, label: "-5 (very negative)" },
    { stored: 99, label: "99 (above the ceiling)" },
    { stored: 1e9, label: "1e9 (absurd)" },
    { stored: "3", label: 'the string "3"' },
    { stored: "abc", label: 'the string "abc"' },
    { stored: null, label: "null" },
    { stored: Number.NaN, label: "NaN" },
    { stored: 3.7, label: "3.7 (fractional)" },
    { stored: true, label: "true (a boolean, not a number)" },
    { stored: {}, label: "an object" },
    { stored: [], label: "an array" },
  ];

  for (const { stored, label } of CASES) {
    it(`normalises ${label} into 1..${String(MAX_CONCURRENT_LIMIT)}`, () => {
      const parsed = parsePreferences(JSON.stringify({ subagents: { enabled: true, maxConcurrent: stored } }));
      const limit = parsed.subagents.maxConcurrent;
      expect(Number.isInteger(limit)).toBe(true);
      expect(limit).toBeGreaterThanOrEqual(1);
      expect(limit).toBeLessThanOrEqual(MAX_CONCURRENT_LIMIT);
      // The number that matters: a real gate built from it reports the same, valid limit.
      expect(gateLimit(stored)).toBe(limit);
      expect(gateLimit(limit)).toBe(limit);
    });
  }

  it("keeps the user's intent at the edges rather than discarding it (clamp, not reject)", () => {
    // The documented choice: 99 becomes the ceiling and 0 becomes the floor. A *type* error
    // (a string, null, NaN) is indistinguishable from absent and keeps §7's default.
    expect(parseSubagentPreferences({ maxConcurrent: 99 }).maxConcurrent).toBe(MAX_CONCURRENT_LIMIT);
    expect(parseSubagentPreferences({ maxConcurrent: 0 }).maxConcurrent).toBe(1);
    expect(parseSubagentPreferences({ maxConcurrent: -5 }).maxConcurrent).toBe(1);
    expect(parseSubagentPreferences({ maxConcurrent: 3.7 }).maxConcurrent).toBe(3);
    expect(parseSubagentPreferences({ maxConcurrent: "3" }).maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
    expect(parseSubagentPreferences({ maxConcurrent: null }).maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
    expect(parseSubagentPreferences({ maxConcurrent: Number.NaN }).maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT);
  });

  it("normalises on the way out too, so a stored blob is never a value the reader must repair", () => {
    const written = serializePreferences({
      ...DEFAULT_PREFERENCES,
      subagents: { enabled: true, maxConcurrent: 99 },
    });
    expect(JSON.parse(written).subagents.maxConcurrent).toBe(MAX_CONCURRENT_LIMIT);
  });
});

describe("subagent preferences: round trip", () => {
  it("save then load returns the same values", () => {
    const store = memoryStorage();
    const saved = { ...DEFAULT_PREFERENCES, subagents: { enabled: true, maxConcurrent: 6 } };
    savePreferences(store, saved);
    expect(loadPreferences(store).subagents).toEqual({ enabled: true, maxConcurrent: 6 });
    expect(loadPreferences(store)).toEqual(saved);
  });

  it("survives `enabled: false` — the falsy-value bug", () => {
    // If the reader used `record.enabled || default` or `??` against a truthiness check, this
    // comes back `true` and every user who switched delegation off silently gets it back.
    const store = memoryStorage();
    savePreferences(store, { ...DEFAULT_PREFERENCES, subagents: { enabled: false, maxConcurrent: 4 } });
    const loaded = loadPreferences(store);
    expect(loaded.subagents.enabled).toBe(false);
    expect(loaded.subagents).toEqual({ enabled: false, maxConcurrent: 4 });
  });

  it("reads `enabled: false` out of a literal stored blob too", () => {
    // The writer and the reader are different code; this blob is written by hand so a symmetric
    // bug in both cannot hide behind a passing round trip.
    const stored = '{"theme":"dark","sidebarCollapsed":false,"preset":"balanced","inspectorTab":"files","inspectorOpen":false,"bottomPanelOpen":false,"subagents":{"enabled":false,"maxConcurrent":2}}';
    const parsed = parsePreferences(stored);
    expect(parsed.subagents).toEqual({ enabled: false, maxConcurrent: 2 });
  });

  it("round-trips `enabled: true` back on again (the switch is not one-way)", () => {
    const store = memoryStorage();
    savePreferences(store, { ...DEFAULT_PREFERENCES, subagents: { enabled: false, maxConcurrent: 3 } });
    expect(loadPreferences(store).subagents.enabled).toBe(false);
    savePreferences(store, { ...DEFAULT_PREFERENCES, subagents: { enabled: true, maxConcurrent: 3 } });
    expect(loadPreferences(store).subagents.enabled).toBe(true);
  });
});

describe("subagentDelegationFor: the switch, as a configuration (the app's path)", () => {
  it("returns no configuration when the user switched delegation off", () => {
    expect(subagentDelegationFor({ enabled: false, maxConcurrent: 3 })).toBeNull();
  });

  it("carries the user's concurrency limit, because the host's gate is built from it (§7)", () => {
    // The limit is the one field that *must* travel: it fixes `OrchestrationGate.maxConcurrent` at construction,
    // so a configuration without it would silently run at the default ceiling whatever the user chose.
    expect(subagentDelegationFor({ enabled: true, maxConcurrent: 5 })).toEqual({ maxConcurrent: 5 });
    expect(subagentDelegationFor({ enabled: true, maxConcurrent: 5 }, { waitMs: 1000 })).toEqual({
      maxConcurrent: 5,
      waitMs: 1000,
    });
  });

  it("is on when no preferences are known yet, matching the stored default", () => {
    expect(subagentDelegationFor(undefined)?.maxConcurrent).toBe(DEFAULT_SUBAGENT_PREFERENCES.maxConcurrent);
    expect(subagentDelegationFor(null)?.maxConcurrent).toBe(DEFAULT_SUBAGENT_PREFERENCES.maxConcurrent);
  });
});

describe("delegation: the switch decides whether the tool exists", () => {
  /** A host stand-in: `subagentPortFor` never calls it, it only needs to be non-null. */
  const host = {} as SubagentPort["host"];

  it("offers no port when the user switched delegation off, even with a host present", () => {
    expect(subagentPortFor({ enabled: false, maxConcurrent: 3 }, host)).toBeNull();
  });

  it("offers no port when there is no host, even with delegation on", () => {
    expect(subagentPortFor({ enabled: true, maxConcurrent: 3 }, null)).toBeNull();
    expect(subagentPortFor({ enabled: true, maxConcurrent: 3 }, undefined)).toBeNull();
  });

  it("offers the port when delegation is on and a host exists", () => {
    const port = subagentPortFor({ enabled: true, maxConcurrent: 3 }, host);
    expect(port).not.toBeNull();
    expect(port?.host).toBe(host);
  });

  it("falls back to the defaults when no preferences are known yet", () => {
    // Delegation is on by default, so a caller that has not loaded preferences yet is not silently
    // denied the capability it would have had.
    expect(subagentPortFor(undefined, host)?.host).toBe(host);
    expect(subagentPortFor(null, host)?.host).toBe(host);
  });

  it("carries `waitMs` only when the caller set one", () => {
    expect(subagentPortFor({ enabled: true, maxConcurrent: 3 }, host, 5)?.waitMs).toBe(5);
    expect(subagentPortFor({ enabled: true, maxConcurrent: 3 }, host)).toEqual({ host });
  });

  it("is the gate `toolsFor` reads: no port means no `spawn_subagent`, and no `list_subagents`", () => {
    // The end of the chain. `spawn_subagent` must be *absent* when the switch is off — not present
    // and failing — because the model is told about the tools it is given and nothing else.
    // `tests/subagent-tools.test.ts` covers `toolsFor` on its own; this ties the user's switch to it.
    const contextWith = (port: SubagentPort | null) =>
      ({ root: "/workspace", subagents: port, environment: null, processes: { list: () => [] } }) as never;
    const namesOff = toolsFor(contextWith(subagentPortFor({ enabled: false, maxConcurrent: 3 }, host))).map(
      (tool) => tool.definition.name,
    );
    const namesOn = toolsFor(contextWith(subagentPortFor({ enabled: true, maxConcurrent: 3 }, host))).map(
      (tool) => tool.definition.name,
    );
    expect(namesOff).not.toContain("spawn_subagent");
    expect(namesOff).not.toContain("list_subagents");
    expect(namesOn).toContain("spawn_subagent");
    expect(namesOn).toContain("list_subagents");
  });
});
