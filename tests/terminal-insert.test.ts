import { describe, expect, it } from "vitest";

import {
  absoluteWorkspacePaths,
  pathsForShell,
  quoteForShell,
} from "../src/ui/terminal-insert";

describe("quoteForShell – paths that need no quoting", () => {
  it("leaves ordinary absolute and relative paths untouched", () => {
    expect(quoteForShell("/workspace/src/App.tsx")).toBe("/workspace/src/App.tsx");
    expect(quoteForShell("src/ui/terminal-insert.ts")).toBe("src/ui/terminal-insert.ts");
    expect(quoteForShell("./a-b_c@d+e.ts")).toBe("./a-b_c@d+e.ts");
  });

  it("does not wrap a safe path in quotes of either kind", () => {
    // Kills "quote everything unconditionally", which is the easy over-correction:
    // the user must see their own path at the prompt.
    const out = quoteForShell("/workspace/src/App.tsx");
    expect(out).not.toContain("'");
    expect(out).not.toContain('"');
    expect(out).toBe("/workspace/src/App.tsx");
  });
});

describe("quoteForShell – whitespace and shell metacharacters", () => {
  it("quotes a path containing a space as one word", () => {
    expect(quoteForShell("/workspace/my file.txt")).toBe("'/workspace/my file.txt'");
  });

  it("quotes a path containing a tab", () => {
    expect(quoteForShell("a\tb")).toBe("'a\tb'");
  });

  it("quotes $VAR so the shell cannot expand it", () => {
    // With double quotes this would still be `"$HOME/file"` and would expand.
    expect(quoteForShell("$HOME/file")).toBe("'$HOME/file'");
    expect(quoteForShell("a$b")).toBe("'a$b'");
  });

  it("quotes backticks so command substitution cannot run", () => {
    expect(quoteForShell("`id`.txt")).toBe("'`id`.txt'");
  });

  it("quotes an embedded double quote and uses single-quote delimiters", () => {
    // The load-bearing double-quote discriminator: double quoting would emit
    // `"we"ird"`, which is three words and a syntax error.
    expect(quoteForShell('we"ird.txt')).toBe("'we\"ird.txt'");
  });

  it("survives an embedded single quote with the '\\'' idiom", () => {
    expect(quoteForShell("it's.txt")).toBe("'it'\\''s.txt'");
    expect(quoteForShell("'")).toBe("''\\'''");
  });

  it("quotes backslashes so they are not escapes", () => {
    expect(quoteForShell("a\\b")).toBe("'a\\b'");
    expect(quoteForShell("a\\$b")).toBe("'a\\$b'");
  });

  it("quotes ! so history expansion cannot fire", () => {
    expect(quoteForShell("wow!.txt")).toBe("'wow!.txt'");
  });

  it("quotes glob characters so no expansion or globbing happens", () => {
    expect(quoteForShell("*.ts")).toBe("'*.ts'");
    expect(quoteForShell("a?b")).toBe("'a?b'");
    expect(quoteForShell("a[0-9]b")).toBe("'a[0-9]b'");
  });

  it("quotes a leading # so it is not read as a comment", () => {
    expect(quoteForShell("#notes.txt")).toBe("'#notes.txt'");
  });

  it("quotes a leading - so it is not read as an option", () => {
    expect(quoteForShell("-rf")).toBe("'-rf'");
    expect(quoteForShell("--help")).toBe("'--help'");
    expect(quoteForShell("-")).toBe("'-'");
  });

  it("quotes a leading ~ so tilde expansion does not happen", () => {
    expect(quoteForShell("~")).toBe("'~'");
    expect(quoteForShell("~/secrets.txt")).toBe("'~/secrets.txt'");
  });

  it("quotes a path that is only safe characters but starts with an ignored prefix", () => {
    // `-a+b` and `~x` are allowlisted bodies; only the prefix rules force quoting.
    expect(quoteForShell("-a+b")).toBe("'-a+b'");
    expect(quoteForShell("~x.ts")).toBe("'~x.ts'");
  });

  it("quotes control operators and grouping characters", () => {
    expect(quoteForShell("a&b")).toBe("'a&b'");
    expect(quoteForShell("a;b")).toBe("'a;b'");
    expect(quoteForShell("a|b")).toBe("'a|b'");
    expect(quoteForShell("a<b")).toBe("'a<b'");
    expect(quoteForShell("a>b")).toBe("'a>b'");
    expect(quoteForShell("(a)")).toBe("'(a)'");
  });

  it("returns '' for the empty string so it cannot silently vanish", () => {
    expect(quoteForShell("")).toBe("''");
  });

  it("contains a newline inside the quotes instead of emitting a bare one", () => {
    // Contained rather than replaced by a space: a space would silently name a
    // different file. Inside single quotes the shell stays in the quoted word
    // across the line break, so this is still exactly one argument.
    const out = quoteForShell("a\nb");
    expect(out).toBe("'a\nb'");
    expect(out.startsWith("'")).toBe(true);
    expect(out.endsWith("'")).toBe(true);
  });
});

describe("pathsForShell – joining, de-duplication and trailing newline", () => {
  it("returns an empty string for an empty list", () => {
    expect(pathsForShell([])).toBe("");
    expect(pathsForShell([], { trailingNewline: true })).toBe("");
  });

  it("joins one quoted path per line with no trailing newline by default", () => {
    const out = pathsForShell(["/a/one.ts", "/a/two.ts"]);
    expect(out).toBe("/a/one.ts\n/a/two.ts");
    expect(out.endsWith("\n")).toBe(false);
  });

  it("appends exactly one trailing newline when asked", () => {
    expect(pathsForShell(["/a/one.ts"], { trailingNewline: true })).toBe("/a/one.ts\n");
    expect(pathsForShell(["/a/one.ts", "/a/two.ts"], { trailingNewline: true })).toBe(
      "/a/one.ts\n/a/two.ts\n",
    );
  });

  it("collapses duplicates, preserving first-seen order", () => {
    expect(pathsForShell(["/b", "/a", "/b", "/a", "/c"])).toBe("/b\n/a\n/c");
    expect(pathsForShell(["/b", "/b"], { trailingNewline: true })).toBe("/b\n");
  });

  it("keeps distinct paths that differ only by quoting needs", () => {
    expect(pathsForShell(["a b", "a", "a b"])).toBe("'a b'\na");
  });

  it("produces output that never uses double quotes as delimiters", () => {
    // Guards the whole pipeline against a double-quote implementation.
    const out = pathsForShell(['$HOME/x', 'we"ird', "it's", "/plain/path.ts"]);
    const lines = out.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("'$HOME/x'");
    expect(lines[1]).toBe("'we\"ird'");
    expect(lines[2]).toBe("'it'\\''s'");
    expect(lines[3]).toBe("/plain/path.ts");
  });
});

describe("absoluteWorkspacePaths", () => {
  it("prefixes the workspace root, because the shell may be in some other directory", () => {
    expect(absoluteWorkspacePaths(["README.md"], "/workspace")).toEqual(["/workspace/README.md"]);
  });

  it("leaves an already-absolute path alone", () => {
    expect(absoluteWorkspacePaths(["/workspace/src/App.tsx"], "/workspace")).toEqual(["/workspace/src/App.tsx"]);
  });

  it("does not double the slash when the root already ends with one", () => {
    expect(absoluteWorkspacePaths(["a.ts"], "/workspace/")).toEqual(["/workspace/a.ts"]);
  });

  it("keeps spaces intact, leaving the quoting to pathsForShell", () => {
    expect(pathsForShell(absoluteWorkspacePaths(["my file.txt"], "/workspace"))).toBe("'/workspace/my file.txt'");
  });

  it("maps an empty list to an empty list", () => {
    expect(absoluteWorkspacePaths([], "/workspace")).toEqual([]);
  });
});
