/**
 * The PRD 09 status documents are checked against the tree they describe.
 *
 * These two files exist to tell a reader what is and is not implemented. That makes them the documents most
 * likely to be wrong in a way that costs someone a day, and both failure modes have already happened here:
 *
 * 1. **A merge conflict was committed to `docs/prd09-implementation-plan.md`.** Both `<<<<<<<`/`>>>>>>>` blocks
 *    survived a resolution, with two different and partly-true accounts of the same state inside them. Nothing
 *    in the build noticed, because a Markdown file is not typechecked and no test reads it. That is worse than a
 *    stale sentence: it means nobody read the file.
 * 2. **Claims survived the code that falsified them.** Row 8 said "nothing in `src/` calls `host.instruct`" long
 *    after `App.tsx` did, and §14.5's diff was described as unimplemented after it shipped. A stale "not
 *    implemented" is the worst direction for this error to point: it invites someone to build what exists.
 *
 * The checks below are deliberately narrow — a marker scan, and the presence of specific files and call sites
 * that the prose names — because a doc test broad enough to be a grammar checker would be disabled within a
 * month. Each one fails for a reason a reader can act on.
 */

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const doc = (name: string): string => readFileSync(join(root, "docs", name), "utf8");

const PLAN = "prd09-implementation-plan.md";
const HANDOFF = "prd09-handoff.md";

describe("the PRD 09 status documents", () => {
  it("contain no unresolved merge conflict", () => {
    // Each marker is required at the start of a line: that is what git writes, and a mid-line `=======` is a
    // Markdown underline or a heading, not a conflict.
    for (const name of [PLAN, HANDOFF]) {
      const text = doc(name);
      const markers = text.split("\n").filter((line) => /^(<{7}|={7}|>{7})( |$)/.test(line));
      expect({ file: name, markers }).toEqual({ file: name, markers: [] });
    }
  });

  it("do not describe the delivered instruction channel as having no caller", () => {
    // The exact false claim that shipped: `host.instruct` had a UI caller, and the plan said nothing in `src/`
    // called it. Asserted against the source, so the doc can only say this while it is true.
    const callers = ["src/ui/App.tsx", "src/ui/subagents-panel.tsx"].filter(
      (path) => existsSync(join(root, path)) && /\.instruct\(|onInstruct/.test(readFileSync(join(root, path), "utf8")),
    );
    expect(callers.length).toBeGreaterThan(0);

    const text = doc(PLAN);
    expect(text).not.toMatch(/nothing in `src\/` calls `host\.instruct`/i);
    expect(text).not.toMatch(/the UI control is not/i);
  });

  it("name §14.5's diff inspection as implemented, and say what it cannot do", () => {
    // Both halves, because either alone is a misleading document: "unimplemented" invites duplicate work, and
    // an unqualified "done" hides that a branchless task has no diff to show.
    const text = doc(HANDOFF);
    expect(text).not.toMatch(/§14\.5 "inspect diffs" is still unimplemented/i);
    expect(text).toMatch(/§14\.5 "inspect diffs" now works/i);
    expect(text).toMatch(/without a branch/i);
  });

  it("say §12 clarification is implemented, and say which vocabulary is *not* used", () => {
    // Two facts, and the document is wrong if either is missing: the feature exists (so "unimplemented"
    // invites building it again), and the `cancellation.ts` events it does not use are named as unused rather
    // than left looking like the mechanism. Derived from the source both ways, so neither can drift.
    const runner = readFileSync(join(root, "src/agent/subagent-runner.ts"), "utf8");
    const tool = readFileSync(join(root, "src/agent/tools/ask-foreground.ts"), "utf8");
    const wiredInSource = runner.includes("askForegroundTool") && tool.includes('name: "ask_foreground"');
    expect(wiredInSource).toBe(true);

    for (const name of [PLAN, HANDOFF]) {
      const text = doc(name);
      expect({ file: name, stale: /clarification requests (?:are \*\*not implemented|are unimplemented)/i.test(text) }).toEqual({
        file: name,
        stale: false,
      });
      expect({ file: name, names: /clarification/i.test(text) }).toEqual({ file: name, names: true });
    }

    // The unused vocabulary is named, because a reader who greps for "clarification-request" would otherwise
    // find it in `cancellation.ts` and conclude that is the implementation.
    expect(doc(PLAN)).toMatch(/`clarification-request`/);
    expect(doc(PLAN)).toMatch(/unused/i);
  });

  it("name every cancellation helper that has no caller, and stop naming one that has gained a caller", () => {
    // The list is derived from the source, so this cannot drift in either direction: a helper that gains a
    // caller must leave the "no caller" sentence, or this test fails.
    const source = readFileSync(join(root, "src/agent/cancellation.ts"), "utf8");
    const exported = [...source.matchAll(/^export function (\w+)/gm)].map((match) => match[1]!);
    expect(exported.length).toBeGreaterThan(4);

    // Every other file under `src/` and `tests/`, concatenated once: 901 lines of module would make a
    // per-helper walk slow, and the question is only "does any other file mention this name".
    // `src` only. A test that imports a helper to test it is not a caller — that is exactly how this check
    // was fooled at first: `tests/cancellation.test.ts` mentions all six, so scanning `tests/` as well made
    // every helper look used and the list came back empty.
    const others = listSources(join(root, "src")).filter((path) => !path.endsWith("cancellation.ts"));
    const haystack = others.map((path) => readFileSync(path, "utf8")).join("\n");

    const uncalled = exported.filter((name) => !new RegExp(`\\b${name}\\b`).test(haystack));
    const handoff = doc(HANDOFF);

    // Both directions, because either one alone is easy to pass by accident.
    //
    // Direction 1: every uncalled helper is named in the paragraph, read from the sentence that claims it —
    // not from anywhere in the file, since the same identifiers appear in prose elsewhere. Two mutations
    // survived an earlier version of this check: renaming one helper in the doc (a substring test still found
    // the old text elsewhere) and adding a caller for one (the set comparison only checked one way).
    // Through to the next bullet, not to the end of the first line. Two ways this went wrong before it worked:
    // the sentence wraps, so a lazy match had to run past the line; and `$` under the `m` flag means *end of a
    // line*, so the terminator that actually ends the string is `(?![\s\S])`. The first version saw no names.
    const paragraph = /^- \*\*\w+ `cancellation\.ts` exports have no caller[\s\S]*?(?=\n- \*\*|(?![\s\S]))/m.exec(
      handoff,
    );
    expect(paragraph).not.toBeNull();
    const named = [...(paragraph?.[0] ?? "").matchAll(/`(\w+)`/g)].map((match) => match[1]!);
    // The count word must match the list, or a reader is told "six" and shown five.
    const counted = { five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 } as Record<string, number>;
    const word = /\*\*([A-Za-z]+) `cancellation\.ts` exports have no caller/.exec(handoff)?.[1]?.toLowerCase() ?? "";
    if (counted[word] !== undefined) {
      expect({ word, named: named.length }).toEqual({ word, named: counted[word] });
    }
    expect(named.slice().sort()).toEqual(uncalled.slice().sort());

    // Direction 2: a helper that *does* have a caller must not be described as uncalled. Implied by the set
    // equality above, and asserted separately so a failure says which of the two is wrong.
    for (const name of exported.filter((candidate) => !uncalled.includes(candidate))) {
      expect({ helper: name, wronglyListed: named.includes(name) }).toEqual({ helper: name, wronglyListed: false });
    }
  });
});

/** Every `.ts`/`.tsx` file under a directory, recursively. */
function listSources(dir: string): string[] {
  // Imported lazily so the module has no top-level `fs` dependency beyond the reads it already does.
  const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return listSources(full);
    return /\.tsx?$/.test(full) ? [full] : [];
  });
}
