/**
 * A bounded parser for `git diff`, so §14.5's "inspect diffs" has something real to render (PRD 09 §14.5).
 *
 * ## Why this is a parser and not a component
 *
 * The panel must not decide what a diff means: it receives text from the guest and has to *show it faithfully*.
 * So the parsing lives here, pure and testable, and the panel renders `DiffFile[]`. The split also keeps the
 * dangerous part — trusting model- and repository-derived text — in one place with its own tests.
 *
 * ## What is deliberately not done
 *
 * - **No re-diffing.** The hunks git computed are rendered as git wrote them. Reconstructing a diff from two
 *   file bodies would show a *different* diff from the one the subagent's changes produce (renames, mode
 *   changes, binary files, and whatever `diff` algorithm git chose), which is precisely the class of "looks
 *   right, is not the thing" bug this PRD keeps finding.
 * - **No line-number invention.** Hunk headers carry the numbers; keeping them means a reviewer can jump to the
 *   line in the editor.
 * - **Nothing is silently dropped.** A truncated diff says it was truncated, a binary file says it is binary,
 *   and an unparseable line is kept as context rather than discarded. §14.5 is a review aid; a review aid that
 *   quietly hides the part it could not read is worse than none.
 */

/** One line of a hunk, classified so the UI can colour it without re-parsing text. */
export type DiffLineKind = "context" | "added" | "removed" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** 1-based number in the old file, or null for an added line. */
  oldLine: number | null;
  /** 1-based number in the new file, or null for a removed line. */
  newLine: number | null;
}

export interface DiffHunk {
  /** The raw `@@ -a,b +c,d @@` header, kept verbatim so nothing about it is lost in translation. */
  header: string;
  /** Whatever git put after the closing `@@` (a function name, often). */
  section: string;
  lines: readonly DiffLine[];
}

export interface DiffFile {
  /** The path as git named it. For a rename this is the *new* path, which is where the file is now. */
  path: string;
  /** The old path, when git reported a rename or copy. */
  oldPath: string | null;
  /** `new`, `deleted`, `modified`, `renamed`… as git's own word, lowercased. */
  change: string;
  /** True when git refused to diff the contents (binary, or a mode-only change with no hunks). */
  binary: boolean;
  hunks: readonly DiffHunk[];
  /** Lines git said were added and removed, taken from the headers rather than counted from the body. */
  added: number;
  removed: number;
}

export interface ParsedDiff {
  files: readonly DiffFile[];
  /**
   * True when the input was cut short by the caller's byte bound.
   *
   * Carried explicitly because a bounded read that does not say it is bounded turns a truncated diff into a
   * claim that the change is smaller than it is — the reviewer then approves an unreviewed part.
   */
  truncated: boolean;
}

/**
 * Parse `git diff` output.
 *
 * `truncated` is the caller's own honesty about its byte bound: this module cannot know whether the text it
 * received was cut, so it is told rather than guessing.
 */
export function parseUnifiedDiff(text: string, options: { truncated?: boolean } = {}): ParsedDiff {
  const files: DiffFile[] = [];
  let current: {
    path: string;
    oldPath: string | null;
    change: string;
    binary: boolean;
    hunks: DiffHunk[];
    added: number;
    removed: number;
  } | null = null;
  /** Every finished file, with the raw `diff --git` remainder, so a nameless one can be named at the end. */
  const named: { file: DiffFile; gitLine: string }[] = [];
  let gitLine = "";
  let hunk: { header: string; section: string; lines: DiffLine[] } | null = null;
  let oldLine = 0;
  let newLine = 0;

  const finishHunk = (): void => {
    if (hunk !== null && current !== null) current.hunks.push(hunk);
    hunk = null;
  };
  const finishFile = (): void => {
    finishHunk();
    if (current !== null) {
      files.push(current);
      named.push({ file: current, gitLine });
    }
    current = null;
  };

  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");

    if (line.startsWith("diff --git ")) {
      finishFile();
      // `diff --git a/x b/y` is ambiguous when a path contains " b/", so the path is taken from the more
      // specific headers below (`+++`, `rename to`) when they exist. They do **not** exist for a binary file —
      // measured: git emits only `Binary files /dev/null and b/blob.bin differ` — so this line is kept as the
      // fallback rather than discarded, or such a file would be reported as "(unnamed)".
      current = {
        path: "",
        oldPath: null,
        change: "modified",
        binary: false,
        hunks: [],
        added: 0,
        removed: 0,
      };
      gitLine = line.slice("diff --git ".length);
      continue;
    }
    if (current === null) continue; // Text before the first `diff --git` is git's own preamble.

    if (line.startsWith("new file mode")) {
      current.change = "new";
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      current.change = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.oldPath = line.slice("rename from ".length);
      current.change = "renamed";
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.path = line.slice("rename to ".length);
      current.change = "renamed";
      continue;
    }
    if (line.startsWith("Binary files ")) {
      current.binary = true;
      // `Binary files a/x and b/y differ` — the destination is the only path git gives for a binary diff that
      // has no `+++` header. Taking it here is what makes the file nameable at all.
      const match = /^Binary files (.+) and (.+) differ$/.exec(line);
      if (match !== null) {
        current.path = stripPrefix(match[2]!);
        const from = stripPrefix(match[1]!);
        if (from !== "/dev/null" && from !== current.path) current.oldPath = from;
      }
      continue;
    }
    if (line === "GIT binary patch") {
      current.binary = true;
      continue;
    }
    if (line.startsWith("--- ")) {
      // `--- /dev/null` for a new file; otherwise `--- a/<path>` with the prefix stripped.
      const value = line.slice(4);
      if (value !== "/dev/null" && current.oldPath === null) current.oldPath = stripPrefix(value);
      continue;
    }
    if (line.startsWith("+++ ")) {
      const value = line.slice(4);
      if (value !== "/dev/null") current.path = stripPrefix(value);
      continue;
    }
    if (line.startsWith("@@")) {
      finishHunk();
      const parsed = parseHunkHeader(line);
      hunk = { header: line, section: parsed.section, lines: [] };
      oldLine = parsed.oldStart;
      newLine = parsed.newStart;
      // The +/− totals are counted from the body lines below, not taken from the hunk header. Measured bug:
      // the header form (`oldCount === 0 ? …`) only worked for a hunk that *creates* or *deletes* the whole
      // file, so an ordinary `@@ -1,2 +1,2 @@` modification reported +0 −0 for a one-line change. Counting the
      // lines git actually printed cannot disagree with what the panel renders below them.
      continue;
    }

    if (hunk === null) continue; // File-level metadata with no hunk yet.

    // A completely empty line is not hunk body. Git writes a context line as a space followed by its text,
    // so an empty context line is `" "`, never `""` — a bare `""` here is only the artifact of the trailing
    // newline in `split("\n")`. Measured bug: it used to be accepted as context, so every diff gained a
    // phantom line at the end and one hunk reported one more line than git did.
    if (line === "") continue;

    // A hunk body line's first character is its kind. Anything else (a `\ No newline at end of file` marker)
    // is kept as meta rather than dropped.
    const marker = line[0];
    if (marker === "+") {
      hunk.lines.push({ kind: "added", text: line.slice(1), oldLine: null, newLine });
      current.added += 1;
      newLine += 1;
    } else if (marker === "-") {
      hunk.lines.push({ kind: "removed", text: line.slice(1), oldLine, newLine: null });
      current.removed += 1;
      oldLine += 1;
    } else if (marker === " ") {
      hunk.lines.push({ kind: "context", text: line.slice(1), oldLine, newLine });
      oldLine += 1;
      newLine += 1;
    } else {
      hunk.lines.push({ kind: "meta", text: line, oldLine: null, newLine: null });
    }
  }
  finishFile();

  // A `diff --git` with no `+++` header (a binary file, a pure mode change) still needs a name.
  for (const pending of named) {
    if (pending.file.path !== "") continue;
    const fromGitLine = pathFromGitLine(pending.gitLine);
    pending.file.path = fromGitLine ?? pending.file.oldPath ?? "(unnamed)";
  }

  return { files, truncated: options.truncated === true };
}

/** `@@ -12,7 +12,9 @@ section text` -> the numbers, and the section. */
function parseHunkHeader(header: string): {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  section: string;
} {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(header);
  if (match === null) return { oldStart: 0, oldCount: 0, newStart: 0, newCount: 0, section: "" };
  return {
    oldStart: Number(match[1]),
    // An omitted count means exactly one line, which is git's own convention.
    oldCount: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newCount: match[4] === undefined ? 1 : Number(match[4]),
    section: match[5] ?? "",
  };
}

/**
 * The destination path from a `diff --git a/<x> b/<y>` line.
 *
 * Splitting on `" b/"` from the *right* is what makes a path containing ` b/` survive: git's own output is
 * ambiguous here, and the last occurrence is the boundary it meant. Quoted names (a space, a non-ASCII byte)
 * are taken from the quotes instead, because the `b/` inside a quoted name is not a boundary at all.
 */
function pathFromGitLine(rest: string): string | null {
  const quoted = /^("(?:[^"\\]|\\.)*") "((?:[^"\\]|\\.)*)"$/.exec(rest);
  if (quoted !== null) return stripPrefix(quoted[2]!);
  const at = rest.lastIndexOf(" b/");
  if (at === -1) return null;
  return rest.slice(at + 3);
}

/**
 * Strip git's `a/`/`b/` prefix, unquote a quoted path, and drop the trailing tab.
 *
 * The tab is real and measured: for a path containing a space, git writes `+++ b/with space.txt<TAB>` — the tab
 * is a terminator it adds so the path boundary is unambiguous. Leaving it in produced a path that does not
 * exist (`"with space.txt\t"`), which is exactly the class of bug the status parser had.
 */
function stripPrefix(value: string): string {
  const withoutTab = value.endsWith("\t") ? value.slice(0, -1) : value;
  const unquoted = withoutTab.startsWith('"') && withoutTab.endsWith('"') ? unquote(withoutTab) : withoutTab;
  if (unquoted.startsWith("a/") || unquoted.startsWith("b/")) return unquoted.slice(2);
  return unquoted;
}

/**
 * Decode a quoted C-style path.
 *
 * A deliberately small decoder: the octal and named escapes git emits, and nothing clever. `parsePorcelainChanges`
 * in `subagent-runner.ts` is the authority for status output; this exists because a diff header can be quoted
 * too, and leaving `"a/f\303\266o.txt"` undecoded would put a path in the review that does not exist.
 */
function unquote(value: string): string {
  const body = value.slice(1, -1);
  const bytes: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]!;
    if (char !== "\\") {
      bytes.push(...new TextEncoder().encode(char));
      continue;
    }
    const next = body[index + 1];
    if (next === undefined) break;
    const named: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 };
    const octal = /^[0-7]{3}$/.exec(body.slice(index + 1, index + 4));
    if (octal !== null) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += 3;
    } else if (named[next] !== undefined) {
      bytes.push(named[next]!);
      index += 1;
    } else {
      bytes.push(...new TextEncoder().encode(next));
      index += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** A `git diff` command for one task's branch, as the shell tool would run it. */
export function diffCommand(input: { baseRef: string; branch: string; path?: string }): string[] {
  // `-M` so a rename is reported as a rename instead of a delete plus an add: the reviewer needs to see the
  // file moved, not two unrelated changes that happen to share content.
  const args = ["diff", "-M", "--find-renames", input.baseRef, input.branch];
  if (input.path !== undefined) args.push("--", input.path);
  return args;
}
