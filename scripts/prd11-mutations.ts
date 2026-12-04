/**
 * Mutation harness for `src/agent/integration.ts` — evidence, not a test.
 *
 * ## Why this file exists in the repo
 *
 * The rule here is that a test nobody has seen fail is decoration. This script applies each mutation to the
 * implementation, runs `tests/integration.test.ts`, and reports which mutations survived. It is committed so
 * the claim "28/28 mutations caught" is reproducible instead of being a sentence in a commit message — the
 * repository has a documented history of claims like that turning out to have never been run.
 *
 * Run it with:
 *   ./.tooling/node/bin/node --experimental-strip-types scripts/prd11-mutations.ts
 *
 * It edits the source file in place and restores it from an in-memory copy after every mutation, so it must
 * not be run while something else is editing that file. An interrupted run (Ctrl-C, or a hanging mutation)
 * leaves the file mutated: the recovery step is `git checkout -- src/agent/integration.ts`.
 */

import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const FILE = "src/agent/integration.ts";
const original = readFileSync(FILE, "utf8");

type Mutation = { name: string; from: string; to: string };

const mutations: Mutation[] = [
  {
    name: "M1 missing generatedPaths becomes an empty set (check silently 'runs')",
    from: "  if (facts.generatedPaths === undefined) return undefined;",
    to: "  if (facts.generatedPaths === undefined) return new Set<string>();",
  },
  {
    name: "M2 single task touching a generated file is not flagged",
    from: "      generatedConflicts.push({ kind: \"shared-generated-files\", file, tasks });",
    to: "      if (tasks.length > 1) generatedConflicts.push({ kind: \"shared-generated-files\", file, tasks });",
  },
  {
    name: "M3 generated file also reported as an overlapping file (no supersession)",
    from: "    .filter(([file, tasks]) => tasks.length > 1 && !(generated?.has(file) ?? false))",
    to: "    .filter(([, tasks]) => tasks.length > 1)",
  },
  {
    name: "M4 unknown base commit reported as up to date",
    from: "  if (base === null) {\n    return {\n      kind: \"unknown\",",
    to: "  if (base === null) {\n    return {\n      kind: \"up-to-date\",",
  },
  {
    name: "M5 missing ancestry measurement reported as stale",
    from: "  if (facts.ancestorsOfHead === undefined) {\n    return {\n      kind: \"unknown\",",
    to: "  if (facts.ancestorsOfHead === undefined) {\n    return {\n      kind: \"stale\",",
  },
  {
    name: "M6 verdict returns clean despite skipped checks",
    from: "  if (report.notPerformed.length > 0) return \"incomplete\";",
    to: "  if (report.notPerformed.length > 999) return \"incomplete\";",
  },
  {
    name: "M7 merge order ignores overlap count",
    from: "    const difference = (counts.get(a.result.taskId) ?? 0) - (counts.get(b.result.taskId) ?? 0);",
    to: "    const difference = 0;",
  },
  {
    name: "M8 plan merges an unapproved task",
    from: "    if (entry.approved) {",
    to: "    if (true) {",
  },
  {
    name: "M9 no §10 gate: non-completed results enter the order",
    from: "  const integratable = facts.candidates.filter((candidate) => isReadyToIntegrate(candidate.result));",
    to: "  const integratable = facts.candidates.filter((candidate) => candidate.result.status !== \"failed\");",
  },
  {
    name: "M10 review-diff step dropped (bare merge possible)",
    from: "    steps.push({\n      kind: \"review-diff\",",
    to: "    if (false) steps.push({\n      kind: \"review-diff\",",
  },
  {
    name: "M11 run-tests step dropped",
    from: "    steps.push({\n      kind: \"run-tests\",",
    to: "    if (false) steps.push({\n      kind: \"run-tests\",",
  },
  {
    name: "M12 verify-combined dropped",
    from: "  if (merges > 0) {",
    to: "  if (merges > 999) {",
  },
  {
    name: "M13 per-task dedupe guard removed (task overlaps itself)",
    from: "      else if (!existing.includes(candidate.result.taskId)) existing.push(candidate.result.taskId);",
    to: "      else existing.push(candidate.result.taskId);",
  },
  {
    name: "M14 manual-attention placed after the merge",
    from: "    if (generatedFiles.length > 0) {",
    to: "    if (generatedFiles.length > 0 && entry.approved === false) {",
  },
  {
    name: "M15 overlappingWithEarlier never recorded",
    from: "      .filter((file) => mergedFiles.has(file))",
    to: "      .filter(() => false)",
  },
  {
    name: "M16 duplicate task ids not reported",
    from: "    if (seenTaskIds.has(taskId)) {",
    to: "    if (seenTaskIds.has(taskId) && false) {",
  },
  {
    name: "M17 merge-conflicts / conflicting-commits silently omitted from notPerformed",
    from: "    check: \"merge-conflicts\",",
    to: "    check: \"overlapping-files\",",
  },
  {
    name: "M18 hold steps dropped",
    from: "    steps.push({\n      kind: \"hold\",",
    to: "    if (false) steps.push({\n      kind: \"hold\",",
  },
  {
    name: "M19 rebase-before-merge dropped",
    from: "    if (stale !== undefined && stale.kind === \"stale\") {",
    to: "    if (stale !== undefined && stale.kind === \"stale\" && false) {",
  },
  {
    name: "M20 stale-base conflict not surfaced in conflicts",
    from: "    .filter((verdict): verdict is Extract<StalenessVerdict, { kind: \"stale\" }> => verdict.kind === \"stale\")",
    to: "    .filter((verdict): verdict is Extract<StalenessVerdict, { kind: \"stale\" }> => verdict.kind === \"stale\" && false)",
  },
  {
    name: "M21 single-task generated wording replaced by the plural wording",
    from: "          conflict.tasks.length === 1\n            ?",
    to: "          conflict.tasks.length === 999\n            ?",
  },
  {
    name: "M22 noFileOverlap always empty (independent branches not identified)",
    from: "    .filter(([, count]) => count === 0)",
    to: "    .filter(() => false)",
  },
  {
    name: "M23 task-id tiebreak removed",
    from: "    return byTaskId(a.result.taskId, b.result.taskId);\n  });",
    to: "    return 0;\n  });",
  },
  {
    name: "M24 files-with-an-earlier-task reported before the merge rather than after",
    from: "      if (entry.overlappingWithEarlier.length > 0) {",
    to: "      if (entry.overlappingWithEarlier.length > 0 && false) {",
  },
  {
    name: "M25 summary omits the 'completing does not integrate' sentence",
    from: "    pieces.push(\n      `Waiting for your decision:",
    to: "    if (false) pieces.push(\n      `Waiting for your decision:",
  },
  {
    name: "M26 staleness verdicts not sorted by task id",
    from: "    .map((candidate) => judgeStaleness(candidate, facts))\n    .sort((a, b) => byTaskId(a.taskId, b.taskId));",
    to: "    .map((candidate) => judgeStaleness(candidate, facts))\n    .reverse();",
  },
  {
    name: "M27 mergedFiles pre-seeded with every candidate's files (first task looks overlapping)",
    from: "  const mergedFiles = new Set<string>();",
    to: "  const mergedFiles = new Set<string>(ordered.flatMap((item) => [...item.result.changedFiles]));",
  },
  {
    name: "M28 overlap counted per owner instead of per distinct file",
    from: "    for (const taskId of tasks) counts.set(taskId, (counts.get(taskId) ?? 0) + 1);",
    to: "    for (const taskId of tasks) counts.set(taskId, Math.max(1, counts.get(taskId) ?? 0));",
  },
];

function runTests(): { ok: boolean; summary: string } {
  try {
    const out = execSync(
      "NODE_OPTIONS=--localstorage-file=/tmp/ls.prd11 ./.tooling/node/bin/node ./node_modules/vitest/vitest.mjs run tests/integration.test.ts",
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 },
    );
    const line = out.split("\n").find((l: string) => l.includes("Tests")) ?? "";
    return { ok: true, summary: line.trim() };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string };
    const text = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
    const failed = [...text.matchAll(/×\s+(.+?)(?:\d+ms)?$/gm)].map((m) => m[1]?.trim() ?? "");
    const line = (err.stdout ?? "").split("\n").find((l) => l.includes("Tests")) ?? "";
    return { ok: false, summary: `${line.trim()} | failing: ${[...new Set(failed)].slice(0, 4).join(" ; ")}` };
  }
}

const results: Array<{ name: string; verdict: string; detail: string }> = [];
for (const mutation of mutations) {
  if (!original.includes(mutation.from)) {
    results.push({ name: mutation.name, verdict: "PATCH-FAILED", detail: "source text not found" });
    continue;
  }
  writeFileSync(FILE, original.replace(mutation.from, mutation.to));
  const outcome = runTests();
  writeFileSync(FILE, original);
  results.push({ name: mutation.name, verdict: outcome.ok ? "SURVIVED" : "caught", detail: outcome.summary });
}

writeFileSync(FILE, original);
const survivors = results.filter((r) => r.verdict !== "caught");
for (const r of results) console.log(`[${r.verdict}] ${r.name}\n    ${r.detail}`);
console.log(`\n${String(results.length - survivors.length)}/${String(results.length)} caught; survivors: ${String(survivors.length)}`);
