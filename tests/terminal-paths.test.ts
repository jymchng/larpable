/**
 * Paths in terminal output (PRD 08 §8).
 *
 * The tests spend most of their effort on what must **not** become a link. A linkifier that guesses
 * turns the terminal into a minefield where clicking a word opens the wrong file, so the negatives
 * are the product decision, not an edge case.
 */

import { describe, expect, it } from "vitest";

import {
  LINKS_PER_LINE,
  PATH_TOKEN_LIMIT,
  describeTerminalPath,
  findTerminalPaths,
  normaliseWorkspacePath,
} from "../src/ui/terminal-paths";

const DIRS = new Set(["src", "docs", "tests"]);

describe("normaliseWorkspacePath", () => {
  it("keeps a plain relative path", () => {
    expect(normaliseWorkspacePath("src/App.tsx")).toBe("src/App.tsx");
  });

  it("strips a leading ./", () => {
    expect(normaliseWorkspacePath("./src/App.tsx")).toBe("src/App.tsx");
  });

  it("collapses duplicate separators", () => {
    expect(normaliseWorkspacePath("src//ui///x.ts")).toBe("src/ui/x.ts");
  });

  it("resolves .. inside the workspace", () => {
    expect(normaliseWorkspacePath("src/ui/../App.tsx")).toBe("src/App.tsx");
  });

  it("refuses to climb out of the workspace", () => {
    // §8's last line: this pane must not pretend to own a filesystem the guest has and the
    // workspace does not. `../../etc/passwd` is not a workspace file however readable it looks.
    expect(normaliseWorkspacePath("../../etc/passwd")).toBeNull();
    expect(normaliseWorkspacePath("../outside")).toBeNull();
  });

  it("accepts an absolute path only under /workspace", () => {
    expect(normaliseWorkspacePath("/workspace/src/App.tsx")).toBe("src/App.tsx");
    expect(normaliseWorkspacePath("/etc/passwd")).toBeNull();
    expect(normaliseWorkspacePath("/home/user/x")).toBeNull();
  });

  it("refuses the workspace root itself, which is not a file to open", () => {
    expect(normaliseWorkspacePath("/workspace")).toBeNull();
    expect(normaliseWorkspacePath(".")).toBeNull();
    expect(normaliseWorkspacePath("")).toBeNull();
  });

  it("refuses globs and other shell syntax", () => {
    expect(normaliseWorkspacePath("src/*.ts")).toBeNull();
    expect(normaliseWorkspacePath("src/[a].ts")).toBeNull();
  });

  it("refuses an absurdly long token", () => {
    expect(normaliseWorkspacePath(`src/${"a".repeat(PATH_TOKEN_LIMIT)}`)).toBeNull();
  });
});

describe("findTerminalPaths", () => {
  it("finds an explicit relative path", () => {
    const matches = findTerminalPaths("created ./src/new.ts today");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.path).toBe("src/new.ts");
    // The range covers the token as written, which is what xterm needs to underline it.
    expect("created ./src/new.ts today".slice(matches[0]!.start, matches[0]!.end)).toBe("./src/new.ts");
  });

  it("finds a path under /workspace", () => {
    const matches = findTerminalPaths("wrote /workspace/docs/guide.md");
    expect(matches[0]?.path).toBe("docs/guide.md");
  });

  it("links a bare relative path only when its first segment is a real directory", () => {
    // This is what keeps prose like "and/or" out of the link set.
    expect(findTerminalPaths("edited src/App.tsx", DIRS)[0]?.path).toBe("src/App.tsx");
    expect(findTerminalPaths("edited widget/thing.tsx", DIRS)).toHaveLength(0);
  });

  it("links nothing bare when the caller knows no directories", () => {
    // The safe default: fewer links, never a wrong one.
    expect(findTerminalPaths("edited src/App.tsx")).toHaveLength(0);
    expect(findTerminalPaths("edited ./src/App.tsx")).toHaveLength(1);
  });

  it("does not link a URL, which is the preview's business", () => {
    expect(findTerminalPaths("GET http://localhost:3000/src/App.tsx 200", DIRS)).toHaveLength(0);
    expect(findTerminalPaths("see https://example.com/docs/x.md", DIRS)).toHaveLength(0);
  });

  it("does not link a host path", () => {
    expect(findTerminalPaths("reading /etc/passwd", DIRS)).toHaveLength(0);
  });

  it("does not link a climb out of the workspace", () => {
    expect(findTerminalPaths("cat ../../secrets.env", DIRS)).toHaveLength(0);
  });

  it("finds several paths on one line", () => {
    const matches = findTerminalPaths("cp ./src/a.ts ./src/b.ts", DIRS);
    expect(matches.map((match) => match.path)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("stops at the per-line cap, so `find` output cannot produce thousands of ranges", () => {
    const line = Array.from({ length: 50 }, (_unused, index) => `./src/f${String(index)}.ts`).join(" ");
    expect(findTerminalPaths(line, DIRS)).toHaveLength(LINKS_PER_LINE);
  });

  it("ignores a token that is only separators", () => {
    expect(findTerminalPaths("a / b // c", DIRS)).toHaveLength(0);
  });

  it("is not confused by ANSI escapes in the middle of a word", () => {
    // xterm hands the provider text with escapes intact; a `\u001B[32m` inside a token must split it
    // rather than become part of a path.
    const matches = findTerminalPaths("\u001B[32msrc/App.tsx\u001B[0m", DIRS);
    expect(matches[0]?.path).toBe("src/App.tsx");
  });

  it("reports an empty line as nothing, quickly", () => {
    expect(findTerminalPaths("", DIRS)).toHaveLength(0);
  });
});

describe("describeTerminalPath", () => {
  it("says where the click goes", () => {
    expect(describeTerminalPath("src/App.tsx")).toContain("in the workspace");
    expect(describeTerminalPath("src/App.tsx")).toContain("src/App.tsx");
  });
});
