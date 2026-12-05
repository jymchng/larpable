/**
 * Mutation harness for the §8.5 tests. Lives outside the test glob (leading dot is not a test file).
 *
 * Each mutation is applied to src/agent/worktree.ts, proven to have applied (grep), the dependency-sharing
 * test file is run, and the result recorded. The file is restored from a copy under /tmp after each.
 *
 * Run: node tests/.mutate-deps.mjs [M1 M2 ...]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WT = "/root/typescript_projects/larpable/.sxh-worktrees/prd09-deps-finish";
const SRC = path.join(WT, "src/agent/worktree.ts");
const BACKUP = "/tmp/worktree.orig.ts";
const NODE = "/root/typescript_projects/larpable/.tooling/node/bin/node";
const VITEST = "/root/typescript_projects/larpable/node_modules/vitest/vitest.mjs";

if (!fs.existsSync(SRC)) throw new Error(`not found: ${SRC}`);
fs.copyFileSync(SRC, BACKUP);
const pristine = fs.readFileSync(BACKUP, "utf8");

/** [id, description, find, replace, probe] — probe must appear in the file after the edit. */
const mutations = [
  ["M1", "allocateWorktree never links (the not-wired defect)", "  const sharing = await provisionDependencies({", "  if (process.env.NEVER === undefined) return planned;\n  const sharing = await provisionDependencies({", "return planned;"],
  ["M2", "caller-supplied directories ignored", "  if (input.directories !== undefined) {", "  if (false as boolean) {", "if (false as boolean) {"],
  ["M3", "links resolve against workspaceRoot instead of git top-level", 'repoRoot: root.stdout.trim() === "" ? input.workspaceRoot : root.stdout.trim(),', "repoRoot: input.workspaceRoot,", "repoRoot: input.workspaceRoot,"],
  ["M4", "skips dropped from the outcome", "const allSkipped: DependencySkip[] = [...skipped];", "const allSkipped: DependencySkip[] = [];", "const allSkipped: DependencySkip[] = [];"],
  ["M5", "an occupied path is overwritten (never-overwrite guard off)", 'if (occupied === "present") {', 'if (occupied === ("present" as string) && false) {', "&& false) {"],
  ["M6", "an exists() throw escapes instead of becoming a skip", "    } catch (error) {\n      allSkipped.push({", "    } catch (error) {\n      throw error;\n      allSkipped.push({", "      throw error;"],
  ["M7", "a failed symlink is counted as linked", "    if (!made.ok) {", "    if (!made.ok && false) {", "made.ok && false"],
  ["M8", "the abort check is removed (cancelled run still links)", "    if (input.signal?.aborted === true) {", "    if (input.signal?.aborted === true && false) {", "=== true && false) {"],
  ["M9", "`none` is never reported", "  if (directories.length === 0) {", "  if (directories.length === 0 && false) {", "=== 0 && false) {"],
  ["M10", "output directories become shareable", "  if (OUTPUT_DIRECTORIES.includes(leaf)) {", "  if (OUTPUT_DIRECTORIES.includes(leaf) && false) {", "includes(leaf) && false) {"],
  ["M11", ".git/.worktrees become shareable", "  if (forbidden !== undefined) {", "  if (forbidden !== undefined && false) {", "!== undefined && false) {"],
  ["M12", "ignored files are treated as dependency directories", '    if (!path.endsWith("/")) continue;', '    if (!path.endsWith("/") && false) continue;', 'endsWith("/") && false) continue'],
  ["M13", "discovery failure reported as an empty success", "  if (result.code !== 0) {", "  if (result.code !== 0 && false) {", "!== 0 && false) {"],
  ["M14", "an unshared outcome is described as if the tools were there", '  if (sharing.status !== "shared") {', '  if (sharing.status !== ("shared" as string) && false) {', '&& false) {'],
  ["M15", "skips omitted from the findings", "  for (const skip of sharing.skipped) {", "  for (const skip of [] as readonly DependencySkip[]) {", "for (const skip of [] as"],
  ["M16", "`ln` without -T (silent wrong-path link into a directory)", 'environment.executeArgv("ln", ["-sT", target, link], {})', 'environment.executeArgv("ln", ["-s", target, link], {})', '["-s", target, link]'],
  ["M17", "probe without -L (a dangling link reads absent)", 'if [ -e "$1" ] || [ -L "$1" ]; then printf present; else printf absent; fi', 'if [ -e "$1" ]; then printf present; else printf absent; fi', 'if [ -e "$1" ]; then printf present'],
  ["M18", "an unreadable probe is treated as absent", 'return result.stdout.trim() === "absent" ? "absent" : "present";', 'return result.stdout.trim() === "absent" ? "present" : "absent";', '=== "absent" ? "present" : "absent"'],
  ["M19", "a portless call proceeds as if it had a port", "  if (input.port === null || input.port === undefined) {\n    return unavailable(", "  if ((input.port === null || input.port === undefined) && false) {\n    return unavailable(", "(input.port === null || input.port === undefined) && false"],
  ["M20", "a relative repository root is accepted", '  if (!root.startsWith("/")) return { ok: false, reason: `Repository root', '  if (!root.startsWith("/") && false) return { ok: false, reason: `Repository root', '&& false) return { ok: false, reason: `Repository root'],
  ["M21", "dependency discovery runs before the worktree exists", "  const created = await git.run(planned.worktree.command, {", '  await discoverSharedDependencies(git, root.stdout.trim() || input.workspaceRoot, input.signal);\n  const created = await git.run(planned.worktree.command, {', "  await discoverSharedDependencies(git, root.stdout.trim()"],
  ["M22", "every discovered directory is shared, whatever classify says", "    const verdict = classifyShareable(clean);", "    const verdict = null as string | null;", "const verdict = null as"],
  ["M23", "repoRoot is git's stdout even when empty (links at the guest root)", 'repoRoot: root.stdout.trim() === "" ? input.workspaceRoot : root.stdout.trim(),', "repoRoot: root.stdout.trim(),", "repoRoot: root.stdout.trim(),"],
];

const wanted = new Set(process.argv.slice(2));
const results = [];
for (const [id, description, find, replace, probe] of mutations) {
  if (wanted.size > 0 && !wanted.has(id)) continue;
  if (!pristine.includes(find)) {
    results.push([id, "APPLY-FAILED(find missing)", description]);
    continue;
  }
  fs.writeFileSync(SRC, pristine.replace(find, replace));
  const applied = fs.readFileSync(SRC, "utf8");
  if (!applied.includes(probe)) {
    results.push([id, "APPLY-FAILED(probe missing)", description]);
    fs.writeFileSync(SRC, pristine);
    continue;
  }
  let outcome;
  try {
    const out = execFileSync(NODE, [VITEST, "run", "tests/worktree-dependency-sharing.test.ts"], {
      cwd: WT,
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: "--localstorage-file=/tmp/ls-mut.db" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const summary = /Tests\s+(\d+) failed/.exec(out);
    outcome = summary === null ? "SURVIVED" : `PARTIAL(${summary[1]})`;
  } catch (error) {
    const text = `${error.stdout ?? ""}${error.stderr ?? ""}`;
    outcome = /Tests\s+\d+ failed/.test(text) ? "KILLED" : `ERROR(${errors(text)})`;
  }
  results.push([id, outcome, description]);
  fs.writeFileSync(SRC, pristine);
  console.log(`${id.padEnd(4)} ${outcome.padEnd(26)} ${description}`);
}

function errors(text) {
  return (text.split("\n").find((line) => line.includes("error")) ?? "no output").slice(0, 120);
}

fs.writeFileSync(SRC, pristine);
console.log("\n=== summary");
for (const [id, outcome, description] of results) console.log(`${id} ${outcome} — ${description}`);
console.log(`killed: ${results.filter(([, o]) => o === "KILLED").length} / ${results.length}`);
