import { describe, expect, it } from "vitest";

import { diffLines, diffStats, splitLines, withContext, type DiffLine } from "@/ui/explorer/line-diff";

/** Rebuild both sides from a diff: the core correctness property. */
function sides(lines: readonly DiffLine[]): { old: string[]; next: string[] } {
  const old: string[] = [];
  const next: string[] = [];
  for (const line of lines) {
    if (line.type !== "added") old.push(line.text);
    if (line.type !== "removed") next.push(line.text);
  }
  return { old, next };
}

describe("line diff", () => {
  it("splits lines without a phantom trailing line", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });

  it("diffs identical text as all same", () => {
    const lines = diffLines("a\nb", "a\nb");
    expect(lines).toEqual([
      { type: "same", text: "a", oldLine: 1, newLine: 1 },
      { type: "same", text: "b", oldLine: 2, newLine: 2 },
    ]);
    expect(diffStats(lines!)).toEqual({ added: 0, removed: 0 });
  });

  it("finds a changed middle line with correct line numbers", () => {
    const lines = diffLines("a\nb\nc", "a\nB\nc")!;
    expect(lines).toEqual([
      { type: "same", text: "a", oldLine: 1, newLine: 1 },
      { type: "added", text: "B", newLine: 2 },
      { type: "removed", text: "b", oldLine: 2 },
      { type: "same", text: "c", oldLine: 3, newLine: 3 },
    ]);
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 });
  });

  it("handles insertions, deletions and empty sides", () => {
    expect(diffLines("", "x\ny")).toEqual([
      { type: "added", text: "x", newLine: 1 },
      { type: "added", text: "y", newLine: 2 },
    ]);
    expect(diffLines("x", "")).toEqual([{ type: "removed", text: "x", oldLine: 1 }]);
    const inserted = diffLines("a\nc", "a\nb\nc")!;
    expect(inserted.filter((line) => line.type !== "same")).toEqual([{ type: "added", text: "b", newLine: 2 }]);
    expect(inserted.at(-1)).toEqual({ type: "same", text: "c", oldLine: 2, newLine: 3 });
  });

  it("reconstructs both sides for an interleaved edit (LCS)", () => {
    const a = "1\n2\n3\n4\n5\n6\n7";
    const b = "0\n2\n3\nx\n5\n7\n8";
    const lines = diffLines(a, b)!;
    expect(sides(lines)).toEqual({ old: a.split("\n"), next: b.split("\n") });
    // LCS of the two is 2,3,5,7 → 4 same lines.
    expect(lines.filter((line) => line.type === "same")).toHaveLength(4);
  });

  it("returns null past its bounds", () => {
    expect(diffLines("a\nb\nc", "x", { maxLines: 2 })).toBeNull();
    expect(diffLines("a\nb\nc", "x\ny\nz", { maxCells: 4 })).toBeNull();
    // Trimming the common prefix/suffix keeps big but similar files in bounds.
    const big = Array.from({ length: 1000 }, (_, i) => `line ${String(i)}`).join("\n");
    const edited = big.replace("line 500", "LINE 500");
    expect(diffStats(diffLines(big, edited, { maxCells: 10 })!)).toEqual({ added: 1, removed: 1 });
  });

  it("collapses unchanged runs into gaps", () => {
    const big = Array.from({ length: 20 }, (_, i) => String(i)).join("\n");
    const lines = diffLines(big, big.replace("\n10\n", "\nten\n"))!;
    const hunks = withContext(lines, 2);
    expect(hunks[0]).toEqual({ type: "gap", count: 8 });
    expect(hunks.at(-1)).toEqual({ type: "gap", count: 7 });
    expect(hunks.filter((hunk) => hunk.type !== "gap")).toHaveLength(6);
    expect(withContext(diffLines("a", "a")!)).toEqual([{ type: "gap", count: 1 }]);
    expect(withContext([])).toEqual([]);
  });
});
