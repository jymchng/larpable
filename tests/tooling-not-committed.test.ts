/**
 * `.tooling` must never be committed (PRD 09 §17 resource management, §16 "the workspace remains the
 * authoritative location").
 *
 * The bug this pins, found 2026-12-05: commit `0b68bce` committed `.tooling` as a **symlink** whose
 * target was its own absolute path (`/root/typescript_projects/larpable/.tooling`). `git status`
 * showed it as ` D .tooling` — well, as `D`, and nothing complained, because `.gitignore` said
 * `.tooling/` *with a trailing slash*, which only matches directories. A symlink is not a directory,
 * so the ignore rule never applied to the tracked entry.
 *
 * The damage was deferred: checking the file out in its own checkout replaced the real 30 MiB
 * `fetch:node` install with a link to itself, so `.tooling/node/bin/node` became an ELOOP and every
 * script that re-execs under it (`bun run fetch:node`, `scripts/feasibility.ts`, the guest suites)
 * failed with "Too many levels of symbolic links". The symlink only does damage at checkout time,
 * which is why it survived review.
 *
 * So the guard fires on the two things that were actually wrong, not on "is .tooling ignored":
 *   1. Nothing under `.tooling` is tracked at all — symlink, file or directory.
 *   2. The ignore rule does not use a trailing slash, which is what let the symlink through.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");

function git(args: readonly string[]): string {
  return execFileSync("git", ["-c", `safe.directory=${root}`, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe(".tooling is never tracked", () => {
  it("has no tracked entry under .tooling", () => {
    // `ls-files` lists the index, so this sees a committed symlink as well as committed files.
    const tracked = git(["ls-files", "--", ".tooling"]).trim();
    expect(
      tracked,
      "`.tooling` is tracked in the index. It is a downloaded 30 MiB Node install that must come " +
        "from `bun run fetch:node`; committing it (especially as a symlink to its own absolute path) " +
        "breaks every script that runs under `.tooling/node/bin/node`.",
    ).toBe("");
  });

  it("ignores `.tooling` without a trailing slash, so a symlink is ignored too", () => {
    const gitignore = readFileSync(resolve(root, ".gitignore"), "utf8");
    const lines = gitignore
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("#"));

    // The precise form that matters: `.tooling` alone (matches file, dir and symlink).
    expect(lines).toContain(".tooling");
    // And the precise form that does not: `.tooling/` matches directories only. If both are present
    // the symlink is still ignored by the plain rule, but keeping the slash form implies the
    // directory-only reading is enough, which is how this broke.
    expect(
      lines.includes(".tooling/"),
      "`.gitignore` uses `.tooling/`, which only matches directories. A symlink named `.tooling` " +
        "is then not ignored and can be committed again — that is exactly how 0b68bce happened.",
    ).toBe(false);
  });
});
