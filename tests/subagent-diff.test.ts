/**
 * §14.5 "inspect diffs": the parser behind it (PRD 09 §14.5).
 *
 * The oracle is **real `git diff`**, not a hand-written string. Every fixture below is produced by running git
 * in a scratch repository, because the failure mode this whole PRD keeps finding is a parser that agrees with
 * a memory of git's format rather than with git. The shapes that matter and are exercised here:
 *
 *   - a modified file, with context/added/removed lines and correct line numbers;
 *   - a new file, where the old side is `/dev/null` and the first line is `+`;
 *   - a deleted file;
 *   - a rename, which must be reported as a rename rather than a delete plus an add;
 *   - a binary file, which must say so rather than show mojibake;
 *   - a path containing a space, which git quotes;
 *   - a path containing non-ASCII bytes, which git quotes with octal escapes;
 *   - a truncated read, which must say it was truncated.
 *
 * A few assertions deliberately use a *different* line-number source from the parser's own counters (counting
 * the rendered lines) so a systematic off-by-one in the parser cannot make both sides agree.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { diffCommand, parseUnifiedDiff } from "../src/ui/subagent-diff";

/** Run git in `dir` and return stdout. Throws if git is absent, which is the honest failure for this file. */
function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" });
}

/** A scratch repository with one commit, returned with the helper that diffs against it. */
function repo(): { dir: string; diff: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), "prd09-diff-"));
  git(dir, "init", "-q", ".");
  git(dir, "config", "user.email", "a@b");
  git(dir, "config", "user.name", "a");
  git(dir, "config", "core.autocrlf", "false");
  return { dir, diff: (...args: string[]) => git(dir, "diff", ...args) };
}

describe("parseUnifiedDiff against real git output", () => {
  it("parses a modified file with correct line numbers on both sides", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "a.txt"), "one\nTWO\nthree\nfour\n");

    const parsed = parseUnifiedDiff(diff());
    expect(parsed.files).toHaveLength(1);
    const file = parsed.files[0]!;
    expect(file.path).toBe("a.txt");
    expect(file.change).toBe("modified");
    expect(file.binary).toBe(false);

    const lines = file.hunks.flatMap((hunk) => hunk.lines);
    const removed = lines.find((line) => line.kind === "removed");
    const added = lines.filter((line) => line.kind === "added");
    expect(removed?.text).toBe("two");
    // The old side line numbers come from the header, so this is checked against git's own numbering.
    expect(removed?.oldLine).toBe(2);
    expect(removed?.newLine).toBeNull();
    expect(added.map((line) => line.text)).toEqual(["TWO", "four"]);
    // Counted independently of the parser's own counters: the rendered lines are the oracle here.
    //
    // This assertion used to expect `0` and `0`, with a comment claiming the counters came from git's hunk
    // headers. That was wrong twice over: the counters had been read from `@@ -1,3 +1,4 @@` with a rule that
    // only fired for a hunk that created or deleted the *whole* file, so every ordinary modification reported
    // +0 −0. The test was written to match the broken output, which is why it passed. It is now derived from
    // the lines above it: two additions ("TWO", "four") and one removal ("two").
    expect(file.added).toBe(2);
    expect(file.removed).toBe(1);

    // An added line has a new number and no old number — asserted separately so a swap is visible.
    expect(added[0]!.newLine).toBe(2);
    expect(added[0]!.oldLine).toBeNull();
    // Context lines carry both.
    const context = lines.find((line) => line.kind === "context");
    expect(context?.oldLine).toBe(1);
    expect(context?.newLine).toBe(1);
  });

  it("does not invent a context line from the trailing newline", () => {
    // Measured bug: the hunk body was read from `split("\n")`, whose last element is `""`, and an empty line
    // was accepted as context. Every diff therefore gained a phantom context line, and one hunk reported more
    // lines than git printed. The oracle is git's own hunk header: `@@ -1,3 +1,3 @@` means three lines.
    const { dir, diff } = repo();
    writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "a.txt"), "one\nTWO\nthree\n");

    const file = parseUnifiedDiff(diff()).files[0]!;
    const hunk = file.hunks[0]!;
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header)!;
    const oldCount = Number(header[2] ?? 1);
    const newCount = Number(header[4] ?? 1);
    const oldSide = hunk.lines.filter((line) => line.kind !== "added").length;
    const newSide = hunk.lines.filter((line) => line.kind !== "removed").length;
    // Both sides, counted from what git said the hunk contains rather than from the parser's own counters.
    expect(oldSide).toBe(oldCount);
    expect(newSide).toBe(newCount);
    expect(hunk.lines.at(-1)?.text).not.toBe("");
  });

  it("reports a wholly empty context line as context, because git writes it as a lone space", () => {
    // The other half of the same boundary: a real empty line in a file *is* part of the hunk, as `" "` — so the
    // fix for the phantom line must not have been "ignore empty-looking lines". Without this case, a parser
    // that dropped every blank body line would still pass the test above.
    const { dir, diff } = repo();
    writeFileSync(join(dir, "a.txt"), "one\n\ntwo\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "a.txt"), "one\n\nTWO\n");

    const hunk = parseUnifiedDiff(diff()).files[0]!.hunks[0]!;
    const context = hunk.lines.filter((line) => line.kind === "context");
    // "one" and the empty line: git emits `" "` for the blank one.
    expect(context.map((line) => line.text)).toEqual(["one", ""]);
  });

  it("reports a new file, whose old side is /dev/null", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "keep.txt"), "x\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "fresh.txt"), "hello\n");

    // `--no-index` against /dev/null is how a new *untracked* file is diffed; here the file is added to the
    // index instead, which is the shape a subagent's committed work produces.
    git(dir, "add", "fresh.txt");
    const file = parseUnifiedDiff(diff("--cached")).files[0]!;
    expect(file.path).toBe("fresh.txt");
    expect(file.change).toBe("new");
    expect(file.oldPath).toBeNull();
    expect(file.hunks[0]!.lines.filter((line) => line.kind === "added").map((line) => line.text)).toEqual(["hello"]);
  });

  it("reports a deleted file", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "gone.txt"), "bye\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    git(dir, "rm", "-q", "gone.txt");

    // `git rm` stages the deletion, so it is `--cached` / a HEAD comparison that shows it; a plain `git diff`
    // compares index to worktree and correctly has nothing to say.
    const file = parseUnifiedDiff(diff("--cached")).files[0]!;
    expect(file.path).toBe("gone.txt");
    expect(file.change).toBe("deleted");
  });

  it("reports a rename as a rename, not as a delete plus an add", () => {
    const { dir, diff } = repo();
    // Enough unique content that git's similarity detection reliably calls this a rename.
    writeFileSync(join(dir, "old-name.txt"), Array.from({ length: 20 }, (_, i) => `line ${String(i)}`).join("\n"));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    git(dir, "mv", "old-name.txt", "new-name.txt");

    const parsed = parseUnifiedDiff(diff("-M", "--cached"));
    expect(parsed.files).toHaveLength(1);
    const file = parsed.files[0]!;
    expect(file.change).toBe("renamed");
    expect(file.oldPath).toBe("old-name.txt");
    // The new path is what the parent needs: that is where the file is now.
    expect(file.path).toBe("new-name.txt");
  });

  it("says a binary file is binary instead of rendering bytes", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "keep.txt"), "x\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    // A NUL byte is what makes git treat the file as binary.
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
    git(dir, "add", "blob.bin");

    const output = diff("--cached");
    const parsed = parseUnifiedDiff(output);
    // Measured: a binary diff has **no** `---`/`+++` headers at all, so the path can only come from the
    // `diff --git` line or from `Binary files a/x and b/y differ`. Asserting the name explicitly is what makes
    // this test able to fail: an earlier version only looked up `find(f => f.path === "blob.bin")`, so when
    // neither naming mechanism worked the lookup returned `undefined` and the failure pointed at `.binary`
    // rather than at the missing name — and a mutation that broke one mechanism was masked by the other.
    expect(parsed.files.map((candidate) => candidate.path)).toContain("blob.bin");
    const file = parsed.files.find((candidate) => candidate.path === "blob.bin")!;
    // git's own verdict is the oracle: it prints "Binary files ... differ" (or a GIT binary patch) when it will
    // not diff the content. Asserting `binary: true` unconditionally would encode an assumption about which
    // files git calls binary, and this six-byte file is a case where that assumption is easy to get wrong.
    expect(output).toMatch(/Binary files|GIT binary patch/);
    expect(file.binary).toBe(true);
    expect(file.hunks).toEqual([]);
  });

  it("decodes a quoted path containing a space", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "keep.txt"), "x\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "with space.txt"), "x\n");
    git(dir, "add", "with space.txt");

    const paths = parseUnifiedDiff(diff("--cached")).files.map((file) => file.path);
    expect(paths).toContain("with space.txt");
  });

  it("decodes a quoted path containing octal-escaped non-ASCII bytes", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "keep.txt"), "x\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "na\u00efve.txt"), "x\n");
    git(dir, "add", "na\u00efve.txt");

    const paths = parseUnifiedDiff(diff("--cached")).files.map((file) => file.path);
    // The literal `ï`, not `303257` and not two Latin-1 characters.
    expect(paths).toContain("na\u00efve.txt");
  });

  it("keeps git's hunk header and section text verbatim", () => {
    const { dir, diff } = repo();
    // A file whose content looks like code, so git appends a section heading after the `@@`.
    writeFileSync(join(dir, "code.ts"), "function a() {\n  return 1;\n}\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "code.ts"), "function a() {\n  return 2;\n}\n");

    const hunk = parseUnifiedDiff(diff()).files[0]!.hunks[0]!;
    expect(hunk.header.startsWith("@@")).toBe(true);
    // **Measured, not assumed**: plain `git diff` emitted `@@ -1,3 +1,3 @@` with no section text, even after
    // configuring `diff.ts.xfuncname` through `.gitattributes`. A first version of this test asserted the
    // section text appeared, and that assertion was wrong about git rather than about the parser. What the
    // parser must guarantee is that when git does put text after the closing `@@`, it is preserved verbatim —
    // which is checked here on a header git did emit, plus a direct case below.
    expect(hunk.section).toBe("");
    expect(hunk.header).toBe("@@ -1,3 +1,3 @@");

    // The other half of the contract, where git really does write a section heading (a hunk inside a function,
    // which is what the built-in drivers produce for some languages).
    const withSection = parseUnifiedDiff(
      ["diff --git a/f b/f", "--- a/f", "+++ b/f", "@@ -10,2 +10,3 @@ function outer() {", " a", "+b", " c", ""].join("\n"),
    ).files[0]!.hunks[0]!;
    expect(withSection.section).toBe("function outer() {");
    expect(withSection.header).toContain("function outer() {");
  });

  it("carries the caller's truncation flag rather than guessing", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "a.txt"), "one\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    writeFileSync(join(dir, "a.txt"), "two\n");

    // Not truncated: the caller says so, and the parser believes it. A parser that inferred this from the text
    // could not tell a complete diff from a cut one.
    expect(parseUnifiedDiff(diff()).truncated).toBe(false);
    expect(parseUnifiedDiff(diff(), { truncated: true }).truncated).toBe(true);
  });

  it("parses an empty diff as no files, not as one nameless file", () => {
    const { dir, diff } = repo();
    writeFileSync(join(dir, "a.txt"), "one\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    // Clean tree: git prints nothing at all.
    expect(git(dir, "diff")).toBe("");
    expect(parseUnifiedDiff(diff()).files).toEqual([]);
  });
});

describe("diffCommand", () => {
  it("asks for rename detection, so a move is not two unrelated changes", () => {
    expect(diffCommand({ baseRef: "main", branch: "agent/x" })).toEqual([
      "diff",
      "-M",
      "--find-renames",
      "main",
      "agent/x",
    ]);
  });

  it("narrows to one path with the -- separator, so a path cannot become an option", () => {
    // `--` is what stops a file named `--cached` from changing what git does.
    expect(diffCommand({ baseRef: "main", branch: "agent/x", path: "--cached" })).toEqual([
      "diff",
      "-M",
      "--find-renames",
      "main",
      "agent/x",
      "--",
      "--cached",
    ]);
  });
});
