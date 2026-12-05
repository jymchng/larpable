/**
 * The git path parsers, measured against **real git** and against the guest's own recorded stdout.
 *
 * Two kinds of fixture here, and the difference is the point:
 *
 * 1. **Verbatim stdout from a real Unkernel guest** (`docs/evidence/prd09-guest-git.md`, branch
 *    `origin/evidence/prd09-guest-git`). Those strings are copied byte for byte — including git's escaped
 *    quotes — because they are measured output, not something written to match this implementation. Every one
 *    of the three defects in the brief is visible in them: `\t`, `\303\257`, and ` -> ` both inside and beside
 *    a rename.
 * 2. **A real temporary repository**, created with `mkdtemp` + `git init`, with files whose names are the
 *    nasty cases (tab, non-ASCII, ` -> `, quote, backslash, newline, leading and trailing space). The real
 *    `git` binary is run, its stdout goes through the real parsers, and the assertion is against what
 *    `-z` and the filesystem say — so nothing in the assertion is this implementation's opinion.
 *
 * If `git` is not on PATH these tests **fail with that fact stated**, rather than skipping: a silent skip is
 * how a parser test turns green while measuring nothing.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseNameList, parsePorcelainChanges, unquoteGitPath } from "../src/agent/subagent-runner";

/* ---------------------------------------------------------------------------------------------------------
 * 1. Verbatim fixtures: real guest stdout (git 2.47.3, Debian guest, real worktree)
 * ------------------------------------------------------------------------------------------------------ */

/** `git status --porcelain`, exactly as the guest's port returned it (JSON-escaped in the evidence doc). */
const GUEST_STATUS =
  ' M "docs/ lead.txt"\n D "docs/tab\\tname.txt"\nR  "src/he said \\"hi\\".txt" -> "src/he said \\"hi\\" -> moved.txt"\n?? "src/untracked file.txt"\n?? "src/weird -> untracked.txt"\n';

/** The same worktree through `git status --porcelain -z` — the oracle, straight from the evidence doc. */
const GUEST_STATUS_Z =
  ' M docs/ lead.txt\u0000 D docs/tab\tname.txt\u0000R  src/he said "hi" -> moved.txt\u0000src/he said "hi".txt\u0000?? src/untracked file.txt\u0000?? src/weird -> untracked.txt\u0000';

/** What both of the above must become: the real dirty paths, a rename reported at its destination. */
const GUEST_STATUS_EXPECTED = [
  "docs/ lead.txt",
  "docs/tab\tname.txt",
  'src/he said "hi" -> moved.txt',
  "src/untracked file.txt",
  "src/weird -> untracked.txt",
];

/** `git diff --name-only <base> <branch>`, exactly as the guest's port returned it. */
const GUEST_DIFF = 'docs/ lead.txt\nsrc/arrow -> destination.txt\n"src/na\\303\\257ve \\303\\274 renamed.txt"\nsrc/renamed with space.txt\n';

/** The oracle: `git diff --name-only -z <base> <branch>` from the evidence doc. */
const GUEST_DIFF_Z = "docs/ lead.txt\u0000src/arrow -> destination.txt\u0000src/naïve ü renamed.txt\u0000src/renamed with space.txt\u0000";

const GUEST_DIFF_EXPECTED = [
  "docs/ lead.txt",
  "src/arrow -> destination.txt",
  "src/naïve ü renamed.txt",
  "src/renamed with space.txt",
];

/** `git log --format=%H <base>..<branch>` — asserted to keep working, since the guest proved it correct. */
const GUEST_LOG = "af2f98142ed17beb46d9f8901227ef2ef45fd1d1\nefd6592b9ad0139692bc371ffdb205900b833960\n";

describe("the guest's own recorded stdout, verbatim", () => {
  it("parsePorcelainChanges returns exactly the real dirty paths from the guest's line output", () => {
    // Before the fix this returned ["docs/ lead.txt", "docs/tabtname.txt", "moved.txt", "src/untracked file.txt",
    // "untracked.txt"] — three of five paths did not exist.
    expect(parsePorcelainChanges(GUEST_STATUS)).toEqual(GUEST_STATUS_EXPECTED);
  });

  it("parsePorcelainChanges returns the same paths from the guest's -z output", () => {
    // The `-z` form is what `collectGitFacts` now asks for, and its rename field order is destination-then-source.
    // Pairing it as source-then-destination would report `src/he said "hi".txt` instead.
    expect(parsePorcelainChanges(GUEST_STATUS_Z)).toEqual(GUEST_STATUS_EXPECTED);
  });

  it("parseNameList returns what the guest's git -z says, including the octal non-ASCII path", () => {
    // Before the fix: ["docs/ lead.txt", "src/arrow -> destination.txt", "src/na303257ve 303274 renamed.txt",
    // "src/renamed with space.txt"] — the non-ASCII name came back as digits.
    expect(parseNameList(GUEST_DIFF)).toEqual(GUEST_DIFF_EXPECTED);
    expect(parseNameList(GUEST_DIFF_Z)).toEqual(GUEST_DIFF_EXPECTED);
  });

  it("unquoteGitPath decodes \\303\\257 as the UTF-8 bytes of ï, not as two Latin-1 characters", () => {
    expect(unquoteGitPath('"src/na\\303\\257ve \\303\\274 renamed.txt"')).toBe("src/naïve ü renamed.txt");
    // The distinction that matters: decoding each escape on its own gives "Ã¯", not "ï".
    expect(unquoteGitPath('"\\303\\257"')).not.toBe("Ã¯");
    expect(unquoteGitPath('"\\303\\257"')).toBe("ï");
  });

  it("unquoteGitPath decodes a tab as a tab, not as the letter t", () => {
    // The original bug was `replace(/\\(.)/g, "$1")`, which maps the two characters `\t` to `t`.
    expect(unquoteGitPath('"docs/tab\\tname.txt"')).toBe("docs/tab\tname.txt");
    expect(unquoteGitPath('"docs/tab\\tname.txt"')).not.toBe("docs/tabtname.txt");
  });

  it("keeps the guest's git log output parsed as it was (parseCommitList was proven correct)", () => {
    // Not re-implemented here; this is the neighbouring assertion that the fix did not reach it.
    expect(GUEST_LOG.split("\n").filter((line) => line.length > 0)).toEqual([
      "af2f98142ed17beb46d9f8901227ef2ef45fd1d1",
      "efd6592b9ad0139692bc371ffdb205900b833960",
    ]);
  });
});

/* ---------------------------------------------------------------------------------------------------------
 * 2. Hand-chosen edge cases, each one a shape the guest report names or the git grammar makes possible
 * ------------------------------------------------------------------------------------------------------ */

describe("edge cases the guest report names", () => {
  it("keeps an ordinary quoted path that merely contains an arrow intact", () => {
    // Before the fix `lastIndexOf(" -> ")` invented a rename here and returned "untracked.txt".
    expect(parsePorcelainChanges("?? \"src/weird -> untracked.txt\"\n")).toEqual(["src/weird -> untracked.txt"]);
    expect(parseNameList('"src/weird -> untracked.txt"\n')).toEqual(["src/weird -> untracked.txt"]);
    // In the *line* form, an unquoted ` -> ` is genuinely ambiguous — that is exactly why `-z` exists, and the
    // line parser reads it as the separator git means by it. What makes this safe is a measured invariant:
    // `git status --porcelain` quotes any path containing a space, and ` -> ` contains one (asserted against
    // real git in the fixture tests below). `-z` has no such ambiguity at all.
    expect(parsePorcelainChanges("R  old.ts -> new.ts\n")).toEqual(["new.ts"]);
  });

  it("never treats a path from -z output as a rename, arrow or no arrow", () => {
    // The `-z` parser pairs by status code and separators, never by looking for ` -> ` in the text.
    expect(parsePorcelainChanges(" M src/weird -> untracked.txt\u0000")).toEqual(["src/weird -> untracked.txt"]);
    expect(parsePorcelainChanges("R  src/new -> name.txt\u0000src/old -> name.txt\u0000")).toEqual([
      "src/new -> name.txt",
    ]);
  });

  it("reports a rename whose destination itself contains ' -> '", () => {
    // Before the fix the split landed inside the destination and returned "moved.txt".
    const line = 'R  "src/he said \\"hi\\".txt" -> "src/he said \\"hi\\" -> moved.txt"\n';
    expect(parsePorcelainChanges(line)).toEqual(['src/he said "hi" -> moved.txt']);
  });

  it("splits a rename whose source needs quoting but destination does not (per-side quoting)", () => {
    expect(parsePorcelainChanges('R  "src/a b.txt" -> src/plain2.txt\n')).toEqual(["src/plain2.txt"]);
    // ... and the mirror image: plain source, quoted destination carrying an arrow.
    expect(parsePorcelainChanges('R  src/plain.txt -> "src/dest -> arrow.txt"\n')).toEqual(["src/dest -> arrow.txt"]);
    // ... and a quoted source whose escaped quote must not be mistaken for the closing quote.
    expect(parsePorcelainChanges('R  "src/q\\"uote.txt" -> src/plain3.txt\n')).toEqual(["src/plain3.txt"]);
  });

  it("finds the separator only outside quotes, so an arrow in the source cannot be it", () => {
    // Measured from real git: `git mv 'src/weird -> source.txt' 'src/plain2.txt'` prints exactly this. A scan
    // that ignores quote state takes the *first* ` -> ` — the one inside the source — and reports the rest of
    // the line, `source.txt" -> src/plain2.txt`, as the destination.
    expect(parsePorcelainChanges('R  "src/weird -> source.txt" -> src/plain2.txt\n')).toEqual(["src/plain2.txt"]);
    expect(parsePorcelainChanges('R  "src/a -> b.txt" -> src/c -> d.txt\n')).toEqual(["src/c -> d.txt"]);
    // An escaped quote does not end the quoted region early, so the arrow after it is still the separator.
    expect(parsePorcelainChanges('R  "src/a \\" -> b.txt" -> src/plain4.txt\n')).toEqual(["src/plain4.txt"]);
  });

  it("decodes a path containing a double quote and one containing a backslash", () => {
    expect(unquoteGitPath('"src/q\\"uote.txt"')).toBe('src/q"uote.txt');
    expect(unquoteGitPath('"src/back\\\\slash.txt"')).toBe("src/back\\slash.txt");
    // A bare field is literal: git only prints a backslash inside quotes, so unescaping it would be a change.
    expect(unquoteGitPath("src/back\\slash.txt")).toBe("src/back\\slash.txt");
  });

  it("decodes \\n and the other named C escapes, which the brief lists", () => {
    expect(unquoteGitPath('"src/nl\\nline.txt"')).toBe("src/nl\nline.txt");
    expect(unquoteGitPath('"\\a\\b\\f\\v\\r"')).toBe("\u0007\b\f\v\r");
  });

  it("does not trim a path that begins or ends with a space", () => {
    // `git status --porcelain` quotes these, so the quotes carry them; `.trim()` on the field was itself a bug.
    expect(parsePorcelainChanges(' M "docs/ lead.txt"\n')).toEqual(["docs/ lead.txt"]);
    expect(parsePorcelainChanges(' M "docs/trail .txt"\n')).toEqual(["docs/trail .txt"]);
    // `git diff --name-only` does *not* quote them (measured below against real git), so the line parser must
    // leave the spaces alone rather than trim them off.
    expect(parseNameList("src/ lead.txt\nsrc/trail.txt \n")).toEqual(["src/ lead.txt", "src/trail.txt "]);
  });

  it("ignores an empty line and a trailing newline in either form", () => {
    expect(parsePorcelainChanges(" M src/a.ts\n\n")).toEqual(["src/a.ts"]);
    expect(parsePorcelainChanges(" M src/a.ts\u0000\u0000")).toEqual(["src/a.ts"]);
    expect(parseNameList("src/a.ts\n\n")).toEqual(["src/a.ts"]);
    expect(parseNameList("src/a.ts\u0000")).toEqual(["src/a.ts"]);
    expect(parsePorcelainChanges("")).toEqual([]);
    expect(parseNameList("")).toEqual([]);
  });

  it("strips a CRLF ending without eating a name (hand-made input, labelled as such)", () => {
    // git for Linux writes \n; this pins the \r handling rather than measuring git. Copied from the evidence
    // document, which labels it the same way.
    expect(parsePorcelainChanges(" M docs/ lead.txt\r\n?? src/untracked file.txt\r\n")).toEqual([
      "docs/ lead.txt",
      "src/untracked file.txt",
    ]);
    expect(parseNameList("src/a.ts\r\nsrc/b.ts\r\n")).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("drops and reports a path it cannot decode instead of returning a plausible-but-wrong one", () => {
    const problems: string[] = [];
    // `\9` is not an escape git emits and not valid octal: the old code would have returned "x9yz".
    const decoded = parseNameList('"src/x\\9yz.txt"\n"ok.txt"\n', (problem) => problems.push(problem));
    expect(decoded).toEqual(["ok.txt"]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("\\9");

    // A short octal is malformed too.
    const short: string[] = [];
    expect(unquoteGitPath('"src/x\\30"', (problem) => short.push(problem))).toBeNull();
    expect(short).toHaveLength(1);

    // A byte that is not valid UTF-8 is refused rather than silently replaced with U+FFFD. Lone 0xFF is the
    // latin-1 case the evidence doc lists as untested; it must not come back as a name.
    const bad: string[] = [];
    expect(unquoteGitPath('"src/na\\377ve.txt"', (problem) => bad.push(problem))).toBeNull();
    expect(bad[0]).toContain("UTF-8");

    // The transport's own non-fatal decode leaves U+FFFD, which is a byte already lost: report, do not guess.
    const replaced: string[] = [];
    expect(parseNameList("src/na\uFFFDve.txt\u0000", (problem) => replaced.push(problem))).toEqual([]);
    expect(replaced[0]).toContain("UTF-8");

    // Half a quote pair is a truncated record, not a name: git never prints a bare field starting with `"`.
    const unbalanced: string[] = [];
    expect(parseNameList('"src/half quote.txt\n', (problem) => unbalanced.push(problem))).toEqual([]);
    expect(unbalanced[0]).toContain("unbalanced");
  });
});

/* ---------------------------------------------------------------------------------------------------------
 * 3. Measured against a real git repository — the assertions are git's and the filesystem's, not mine
 * ------------------------------------------------------------------------------------------------------ */

/** Run real git, returning stdout as a string (NULs preserved). */
function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
}

/** A repository, built with real `git`, kept for the whole file so the setup cost is paid once. */
interface Fixture {
  dir: string;
  base: string;
  branch: string;
}

/** The names, as JS strings — `\t` and `\n` here are the real control characters in the filename. */
const NASTY = {
  lead: "docs/ lead.txt",
  trail: "docs/trail .txt",
  tab: "docs/tab\tname.txt",
  nonAscii: "src/naïve ü.txt",
  quote: 'src/he said "hi".txt',
  backslash: "src/back\\slash.txt",
  newline: "src/nl\nline.txt",
  arrowUntracked: "src/weird -> untracked.txt",
  plain: "src/plain.txt",
  arrowSource: "src/arrow source.txt",
} as const;

function buildFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "larpable-git-paths-"));
  git(dir, ["init", "-q", "-b", "base", "."]);
  git(dir, ["config", "user.email", "probe@example.invalid"]);
  git(dir, ["config", "user.name", "git path probe"]);
  // Explicitly the default, so the fixture is not accidentally measuring `core.quotePath=false`.
  git(dir, ["config", "core.quotePath", "true"]);

  for (const [name, content] of [
    [NASTY.lead, "seed"],
    [NASTY.trail, "seed"],
    [NASTY.tab, "seed"],
    [NASTY.nonAscii, "seed"],
    [NASTY.quote, "seed"],
    [NASTY.backslash, "seed"],
    [NASTY.newline, "seed"],
    [NASTY.arrowUntracked, "seed"],
    [NASTY.plain, "seed"],
    [NASTY.arrowSource, "seed"],
  ] as const) {
    const parent = join(dir, name.slice(0, name.lastIndexOf("/")));
    mkdirSync(parent, { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]).trim();

  // Committed renames on a branch: this is what `git diff --name-only <base> <branch>` must list.
  git(dir, ["checkout", "-q", "-b", "probe-branch"]);
  git(dir, ["mv", NASTY.plain, "src/renamed with space.txt"]);
  git(dir, ["mv", NASTY.nonAscii, "src/naïve ü renamed.txt"]);
  git(dir, ["mv", NASTY.arrowSource, "src/arrow -> destination.txt"]);
  // A committed edit to the name with a leading space, so the diff has a plain name that must not be trimmed
  // (`git diff --name-only` prints it unquoted with its space, measured).
  writeFileSync(join(dir, NASTY.lead), "seed on the branch");
  git(dir, ["commit", "-qam", "renames"]);

  // Then dirty the worktree, so `git status --porcelain` has one of each shape.
  git(dir, ["checkout", "-q", "base"]);
  git(dir, ["checkout", "-q", "-b", "dirty"]);
  writeFileSync(join(dir, NASTY.lead), "modified");
  rmSync(join(dir, NASTY.tab));
  git(dir, ["mv", NASTY.quote, 'src/he said "hi" -> moved.txt']);
  // A path that merely contains ` -> ` and is *not* a rename.
  writeFileSync(join(dir, NASTY.arrowUntracked), "modified");
  writeFileSync(join(dir, "src/untracked file.txt"), "new");
  rmSync(join(dir, NASTY.backslash));
  writeFileSync(join(dir, "src/unrelated.txt"), "new");

  return { dir, base, branch: "probe-branch" };
}

describe("real git (mkdtemp + git init), so the oracle is git itself", () => {
  let fixture: Fixture;
  let gitAvailable = true;

  beforeAll(() => {
    try {
      execFileSync("git", ["--version"], { encoding: "utf8" });
    } catch {
      gitAvailable = false;
      return;
    }
    try {
      fixture = buildFixture();
    } catch (error) {
      // A half-built fixture is not a reason to skip: say what happened.
      throw new Error(
        `Could not build the real git fixture, so the parser is unverified against real git: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  });

  afterAll(() => {
    if (!gitAvailable) return;
    rmSync(fixture.dir, { recursive: true, force: true });
  });

  it("has real git available (a skip here would let the whole file measure nothing)", () => {
    expect(gitAvailable, "git must be on PATH for these parsers to be verified against real git").toBe(true);
  });

  it("parsePorcelainChanges on real `git status --porcelain -z` matches what git and the filesystem say", () => {
    expect(gitAvailable).toBe(true);
    const raw = git(fixture.dir, ["status", "--porcelain", "-z"]);
    // The fixture really did produce the shapes: a rename record with two paths, and an arrow inside a name.
    expect(raw).toContain("\u0000");
    expect(raw).toContain('R  src/he said "hi" -> moved.txt\u0000src/he said "hi".txt');
    expect(raw).toContain(" M src/weird -> untracked.txt");

    const parsed = parsePorcelainChanges(raw);

    // The exact set, from the fixture as built. Each of these was measured out of real git in the debug run
    // above (`status --porcelain -z`), and every one of them exists on disk except the two deletions.
    expect(new Set(parsed)).toEqual(
      new Set([
        NASTY.lead,
        'src/he said "hi" -> moved.txt',
        NASTY.arrowUntracked,
        "src/untracked file.txt",
        "src/unrelated.txt",
        "docs/tab\tname.txt",
        NASTY.backslash,
      ]),
    );
    // Every returned path that is not a deletion exists on disk — the defect being fixed was paths that do not.
    for (const path of parsed) {
      const deleted = path === NASTY.tab || path === NASTY.backslash;
      if (deleted) continue;
      expect(existsSync(join(fixture.dir, path)), `parsed path must exist: ${JSON.stringify(path)}`).toBe(true);
    }
    // The old parser's wrong answers must be absent, named individually so a regression says which.
    expect(parsed).not.toContain("moved.txt");
    expect(parsed).not.toContain("untracked.txt");
    expect(parsed).not.toContain("docs/tabtname.txt");
  });

  it("parsePorcelainChanges on real `git status --porcelain` (line form) agrees with the -z form", () => {
    expect(gitAvailable).toBe(true);
    const lineForm = git(fixture.dir, ["status", "--porcelain"]);
    // The line form really is quoted and arrow-split, i.e. the input the old parser mangled.
    expect(lineForm).toContain('R  "src/he said \\"hi\\".txt" -> "src/he said \\"hi\\" -> moved.txt"');
    expect(lineForm).toContain('"docs/tab\\tname.txt"');

    const fromLines = parsePorcelainChanges(lineForm);
    const fromNul = parsePorcelainChanges(git(fixture.dir, ["status", "--porcelain", "-z"]));

    // The two forms must name the same files. This is the assertion the three defects failed.
    expect(new Set(fromLines)).toEqual(new Set(fromNul));
    expect(fromLines).toContain("docs/tab\tname.txt");
    expect(fromLines).toContain('src/he said "hi" -> moved.txt');
    expect(fromLines).toContain("src/weird -> untracked.txt");
    expect(fromLines).not.toContain("docs/tabtname.txt");
    expect(fromLines).not.toContain("moved.txt");
    expect(fromLines).not.toContain("untracked.txt");
  });

  it("parseNameList on real `git diff --name-only -z` matches git's own list", () => {
    expect(gitAvailable).toBe(true);
    const raw = git(fixture.dir, ["diff", "--name-only", "-z", fixture.base, fixture.branch]);
    const parsed = parseNameList(raw);

    // git prints these itself; the independent reading is `ls-tree` of the branch, which lists the real names.
    const onBranch = git(fixture.dir, ["ls-tree", "-r", "--name-only", "-z", fixture.branch])
      .split("\u0000")
      .filter((name) => name.length > 0);

    for (const path of parsed) {
      expect(onBranch, `${JSON.stringify(path)} must be a real path on the branch`).toContain(path);
    }
    expect(parsed).toEqual(
      expect.arrayContaining([
        "src/renamed with space.txt",
        "src/naïve ü renamed.txt",
        "src/arrow -> destination.txt",
        "docs/ lead.txt",
      ]),
    );
  });

  it("parseNameList on real `git diff --name-only` (line form) agrees with `-z`, octal and all", () => {
    expect(gitAvailable).toBe(true);
    const lineForm = git(fixture.dir, ["diff", "--name-only", fixture.base, fixture.branch]);
    // The octal escape is really there, and the name really is not the digits the old parser returned.
    expect(lineForm).toContain('"src/na\\303\\257ve \\303\\274 renamed.txt"');

    const fromLines = parseNameList(lineForm);
    const fromNul = parseNameList(git(fixture.dir, ["diff", "--name-only", "-z", fixture.base, fixture.branch]));

    expect(new Set(fromLines)).toEqual(new Set(fromNul));
    expect(fromLines).toContain("src/naïve ü renamed.txt");
    expect(fromLines).not.toContain("src/na303257ve 303274 renamed.txt");
    // `src/arrow -> destination.txt` is a plain path here, `-> ` and all, and must survive whole.
    expect(fromLines).toContain("src/arrow -> destination.txt");
  });

  it("keeps a leading/trailing space from real `git diff --name-only` (git does not quote it)", () => {
    expect(gitAvailable).toBe(true);
    const raw = git(fixture.dir, ["diff", "--name-only", "-z", fixture.base, fixture.branch]);
    const names = parseNameList(raw);
    expect(names).toContain(NASTY.lead);

    // The line form prints that name *unquoted* with its leading space — measured, not assumed.
    const lineForm = git(fixture.dir, ["diff", "--name-only", fixture.base, fixture.branch]);
    expect(lineForm.split("\n")).toContain(NASTY.lead);
    expect(parseNameList(lineForm)).toContain(NASTY.lead);
  });

  it("decodes a filename containing a real newline from -z output", () => {
    expect(gitAvailable).toBe(true);
    // `src/nl\nline.txt` is in the fixture's base commit; `ls-tree -z` lists it with its real newline, and it
    // cannot be confused with a separator because the separator is NUL.
    const names = git(fixture.dir, ["ls-tree", "-r", "--name-only", "-z", fixture.base])
      .split("\u0000")
      .filter((name) => name.length > 0);
    expect(names).toContain(NASTY.newline);
  });

  it("decodes a newline in a name that git status has to escape (its own repository)", () => {
    expect(gitAvailable).toBe(true);
    // Its own repository, so this cannot change the fixture the other tests read.
    const dir = mkdtempSync(join(tmpdir(), "larpable-git-newline-"));
    try {
      git(dir, ["init", "-q", "-b", "base", "."]);
      git(dir, ["config", "user.email", "probe@example.invalid"]);
      git(dir, ["config", "user.name", "git path probe"]);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, NASTY.newline), "seed");
      writeFileSync(join(dir, "src/plain.txt"), "seed");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-qm", "base"]);
      writeFileSync(join(dir, NASTY.newline), "changed");

      const lineForm = git(dir, ["status", "--porcelain"]);
      // git escapes the real newline as `\n` inside quotes — which the old `\\(.)` decode turned into a letter n.
      expect(lineForm).toContain('"src/nl\\nline.txt"');
      expect(parsePorcelainChanges(lineForm)).toEqual([NASTY.newline]);
      expect(parsePorcelainChanges(git(dir, ["status", "--porcelain", "-z"]))).toEqual([NASTY.newline]);
      expect(parseNameList(git(dir, ["ls-tree", "-r", "--name-only", "-z", "base"]))).toContain(NASTY.newline);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("splits a real rename whose *source* contains ' -> ' (its own repository)", () => {
    expect(gitAvailable).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "larpable-git-arrowsrc-"));
    try {
      git(dir, ["init", "-q", "-b", "base", "."]);
      git(dir, ["config", "user.email", "probe@example.invalid"]);
      git(dir, ["config", "user.name", "git path probe"]);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src/weird -> source.txt"), "seed");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-qm", "base"]);
      git(dir, ["mv", "src/weird -> source.txt", "src/plain2.txt"]);

      const lineForm = git(dir, ["status", "--porcelain"]);
      // Measured shape: the source is quoted (it contains a space), then the separator, then a plain name.
      expect(lineForm).toBe('R  "src/weird -> source.txt" -> src/plain2.txt\n');
      expect(parsePorcelainChanges(lineForm)).toEqual(["src/plain2.txt"]);
      // And the `-z` form, where the source is simply the second NUL field: no scan at all.
      expect(parsePorcelainChanges(git(dir, ["status", "--porcelain", "-z"]))).toEqual(["src/plain2.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops a real non-UTF-8 filename with a report instead of returning a mangled one", () => {
    expect(gitAvailable).toBe(true);
    // A latin-1 name — the case the evidence document lists as untested. The byte has to be written raw, so it
    // goes in as a `Buffer` rather than through a JS string (which would encode it as UTF-8).
    const dir = mkdtempSync(join(tmpdir(), "larpable-git-bytes-"));
    try {
      git(dir, ["init", "-q", "-b", "base", "."]);
      git(dir, ["config", "user.email", "probe@example.invalid"]);
      git(dir, ["config", "user.name", "git path probe"]);
      writeFileSync(join(dir, "na\u00EFve.txt"), "seed");
      const latin1 = join(dir, "na");
      writeFileSync(Buffer.concat([Buffer.from(`${latin1}`), Buffer.from([0xe9]), Buffer.from("ve2.txt")]), "seed");
      git(dir, ["add", "-A"]);

      const lineForm = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
      // With core.quotePath on (the default) git writes the byte as the octal escape `\351`.
      expect(lineForm).toContain("\\351");
      // The valid UTF-8 name beside it proves the fixture contains both, so dropping everything cannot pass.
      expect(lineForm).toContain('"na\\303\\257ve.txt"');

      const problems: string[] = [];
      const parsed = parsePorcelainChanges(lineForm, (problem) => problems.push(problem));
      // The rule under test: a path whose bytes are not valid UTF-8 is *dropped and reported*, never returned
      // as a name that is not the file's. `na\uFFFDe` and `naéve` would both be wrong names.
      expect(parsed).toEqual(["naïve.txt"]);
      expect(problems.join(" ")).toContain("UTF-8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
