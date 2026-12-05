/**
 * No committed symlink may point outside the repository (PRD 09 §17 resource management; the deploy
 * requirement is `package.json`'s `build` script actually running).
 *
 * Found 2026-12-05, and the reason this test is shape-based rather than name-based: commit `0b68bce`
 * committed **three** symlinks whose targets were absolute paths on one developer's machine —
 *
 *     node_modules   -> /root/typescript_projects/larpable/node_modules
 *     .tooling       -> /root/typescript_projects/larpable/.tooling
 *     public/distros -> /root/typescript_projects/larpable/public/distros
 *
 * All three slipped past `.gitignore` for the same reason: the rules were written with a trailing
 * slash (`node_modules/`, `.tooling/`, `public/distros/`), and a trailing slash matches directories
 * only — never a symlink. Fixing the three names by hand would have been the wrong fix: the next
 * `git add -f` of a similar link would be just as invisible. So this asserts the *property*.
 *
 * What each one broke, measured on a fresh `git clone`:
 *   - `node_modules` dangling ⇒ `ls node_modules/` returns ELOOP (errno 40); Netlify cannot install.
 *   - `public/distros` existing as a non-directory ⇒ `fetch:distros` dies with
 *     `EEXIST: mkdir .../public/distros`, because `mkdirSync(recursive: true)` raises EEXIST only
 *     for a symlink-or-file, so `prebuild` fails before a line of app code runs.
 *   - `.tooling` dangling ⇒ every script that re-execs under `.tooling/node/bin/node` fails.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

import { describe, expect, it } from "vitest";

const root = new URL("..", import.meta.url).pathname;

function git(args: readonly string[]): string {
  return execFileSync("git", ["-c", `safe.directory=${root}`, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

/** Every tracked blob whose mode is `120000`, i.e. every committed symlink. */
function trackedSymlinks(): { path: string; target: string }[] {
  const entries = git(["ls-tree", "-r", "HEAD"]).split("\n").filter(Boolean);
  const links: { path: string; target: string }[] = [];
  for (const entry of entries) {
    // "<mode> SP <type> SP <object> TAB <path>"
    const [meta, path] = entry.split("\t");
    // `noUncheckedIndexedAccess`: a line with no tab gives no `meta`, and `meta.split` would throw.
    if (meta === undefined) continue;
    const fields = meta.split(/\s+/);
    if (fields[0] !== "120000" || !path) continue;
    links.push({ path, target: git(["cat-file", "-p", fields[2] as string]).trim() });
  }
  return links;
}

describe("committed symlinks", () => {
  it("none points at an absolute path, which could only exist on the machine that made it", () => {
    const offenders = trackedSymlinks().filter((link) => isAbsolute(link.target));
    expect(
      offenders,
      `Committed symlink(s) with an absolute target:\n${offenders
        .map((link) => `  ${link.path} -> ${link.target}`)
        .join("\n")}\n\n` +
        "These resolve on exactly one machine. Anywhere else — CI, Netlify, a fresh clone by a " +
        "teammate — they dangle, and each one has already broken the build once (see this file's " +
        "header). Untrack them and ignore the path without a trailing slash.",
    ).toEqual([]);
  });

  it("the three paths whose ignore rules used a trailing slash are now ignored without one", () => {
    // Belt and braces: even with no symlink committed today, a rule written `foo/` would let one be
    // committed again. These are the three that happened.
    const rules = readFileSync(new URL("../.gitignore", import.meta.url), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("#"));

    for (const path of ["node_modules", ".tooling", "public/distros"]) {
      expect(rules, `\`.gitignore\` must contain the directory-and-symlink form \`${path}\``).toContain(
        path,
      );
      expect(
        rules.includes(`${path}/`),
        `\`.gitignore\` uses \`${path}/\`, which matches directories only — a symlink of that name ` +
          "is not ignored and can be committed again, which is exactly what happened in 0b68bce.",
      ).toBe(false);
    }
  });
});
