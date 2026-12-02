/**
 * Workspace search: name/path over the bounded listing, content through rg → grep → a bounded
 * primitive scan, with every bound reported as `complete: false`.
 */

import { describe, expect, it } from "vitest";

import { ExecutionTimeoutError } from "@/env/environment-errors";
import type { ExecutionOptions } from "@/env/execution";
import type { FakeCommandResult } from "@/env/fake-environment";
import { DEFAULT_SEARCH_LIMITS, previewOf, searchWorkspace } from "@/workspace/search";
import { createWorkspaceService } from "@/workspace/service";

import { readyEnvironment } from "./guest-emulator";

const TREE = {
  "package.json": "{ \"name\": \"demo\" }",
  "src/App.tsx": "export default function App() {\n  return <Hero />;\n}\n",
  "src/components/Hero.tsx": "export function Hero() { return null; }\n",
  "src/styles/hero.css": ".hero { color: red; }\n",
  "node_modules/hero/index.js": "module.exports = 'hero';\n",
  "README.md": "# Hero demo\n",
};

type Handler = (command: string, options: ExecutionOptions) => FakeCommandResult | null;

async function setup(handler?: Handler, limits = {}) {
  const commands: string[] = [];
  const environment = await readyEnvironment({
    tree: TREE,
    fallback: (command, options) => {
      commands.push(command);
      return handler?.(command, options) ?? { exitCode: 127 };
    },
  });
  const service = createWorkspaceService(environment, { search: limits });
  return { environment, service, commands };
}

const rgMatch = (path: string, line: number, text: string, start: number) =>
  JSON.stringify({ type: "match", data: { path: { text: path }, lines: { text: `${text}\n` }, line_number: line, submatches: [{ match: { text: "x" }, start, end: start + 1 }] } });

describe("name and path search", () => {
  it("matches file names, skipping ignored folders, case-insensitively by default", async () => {
    const { service } = await setup();
    const outcome = await service.search("hero");
    expect(outcome).toEqual({ results: [{ path: "src/components/Hero.tsx" }, { path: "src/styles/hero.css" }], complete: true, engine: "listing" });
    expect((await service.search("hero", { caseSensitive: true })).results).toEqual([{ path: "src/styles/hero.css" }]);
  });

  it("matches whole paths, within a directory and by extension", async () => {
    const { service } = await setup();
    expect((await service.search("components/", { mode: "path" })).results).toEqual([{ path: "src/components/Hero.tsx" }]);
    expect((await service.search("e", { directory: "src/styles" })).results).toEqual([{ path: "src/styles/hero.css" }]);
    expect((await service.search("hero", { extensions: [".css"] })).results).toEqual([{ path: "src/styles/hero.css" }]);
    expect((await service.search("a", { ignore: ["src"] })).results).toEqual([{ path: "package.json" }, { path: "README.md" }].sort((a, b) => a.path.localeCompare(b.path)));
    expect((await service.search("index", { ignore: [] })).results).toEqual([]);
  });

  it("reports a capped result list and a capped listing as incomplete", async () => {
    const { service } = await setup(undefined, { maxNodes: 3 });
    const capped = await service.search("e", { maxResults: 1 });
    expect(capped.complete).toBe(false);
    expect(capped.results).toHaveLength(1);
    expect(capped.note).toMatch(/Stopped after listing 3 entries/);
  });

  it("matches a regex request as plain text, and says so", async () => {
    const { service } = await setup();
    const outcome = await service.search("hero.*", { regex: true });
    expect(outcome.results).toEqual([]);
    expect(outcome.note).toMatch(/content search only/);
  });

  it("treats an empty query as no results, and rejects absurd input", async () => {
    const { service } = await setup();
    expect(await service.search("")).toEqual({ results: [], complete: true, engine: "listing" });
    expect(await service.search("", { mode: "content" })).toEqual({ results: [], complete: true, engine: "grep" });
    await expect(service.search("x".repeat(1_001))).rejects.toMatchObject({ code: "TOO_LARGE" });
    await expect(service.search("x", { extensions: ["t s"] })).rejects.toMatchObject({ code: "INVALID_PATH" });
    await expect(service.search("x", { directory: "../etc" })).rejects.toMatchObject({ code: "INVALID_PATH" });
  });

  it("reports unlistable folders and a missing scope", async () => {
    const { service, environment } = await setup();
    const list = environment.listFiles.bind(environment);
    environment.listFiles = async (path) => {
      if (path.endsWith("/components")) throw new Error("denied");
      return list(path);
    };
    const outcome = await service.search("hero");
    expect(outcome.complete).toBe(false);
    expect(outcome.note).toMatch(/could not be listed/);
    await expect(service.search("x", { directory: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("content search with rg", () => {
  it("parses rg --json with lines, columns and previews, and passes argv safely", async () => {
    const { service, commands } = await setup((command) =>
      command.startsWith("rg ")
        ? {
            stdout: [
              JSON.stringify({ type: "begin", data: { path: { text: "/workspace/src/App.tsx" } } }),
              rgMatch("/workspace/src/App.tsx", 2, "  return <Hero />;", 10),
              rgMatch("/workspace/src/components/Hero.tsx", 1, "é Hero", 3),
              rgMatch("/etc/passwd", 1, "root", 0),
              "not json",
              JSON.stringify({ type: "summary", data: {} }),
              "",
            ].join("\n"),
          }
        : null,
    );
    const outcome = await service.search("Hero; rm -rf /", { mode: "content", extensions: ["tsx"], ignore: ["*.log"] });
    expect(outcome.engine).toBe("rg");
    expect(outcome.complete).toBe(true);
    expect(outcome.results).toEqual([
      { path: "src/App.tsx", line: 2, column: 11, preview: "return <Hero />;" },
      { path: "src/components/Hero.tsx", line: 1, column: 3, preview: "é Hero" },
    ]);
    const rg = commands.find((command) => command.startsWith("rg "))!;
    expect(rg).toContain("--fixed-strings");
    expect(rg).toContain("--ignore-case");
    expect(rg).toContain("--glob !node_modules");
    expect(rg).toContain("--glob !*.log");
    expect(rg).toContain("--glob *.tsx");
    expect(rg).toContain("--regexp Hero; rm -rf / -- /workspace");
  });

  it("honours a bounded regex and case sensitivity", async () => {
    const { service, commands } = await setup((command) => (command.startsWith("rg ") ? { exitCode: 1 } : null));
    const outcome = await service.search("He.o", { mode: "content", regex: true, caseSensitive: true, directory: "src" });
    expect(outcome).toEqual({ results: [], complete: true, engine: "rg" });
    const rg = commands[0]!;
    expect(rg).not.toContain("--fixed-strings");
    expect(rg).toContain("--case-sensitive");
    expect(rg.endsWith("-- /workspace/src")).toBe(true);

    const long = await service.search(`${"a".repeat(300)}`, { mode: "content", regex: true });
    expect(commands.at(-1)).toContain("--fixed-strings");
    expect(long.note).toMatch(/plain text/);
  });

  it("reports a rejected pattern", async () => {
    const { service } = await setup((command) => (command.startsWith("rg ") ? { exitCode: 2, stderr: "regex parse error" } : null));
    await expect(service.search("(", { mode: "content", regex: true })).rejects.toMatchObject({ code: "IO_ERROR", message: expect.stringContaining("regex parse error") });
  });

  it("is incomplete when capped, truncated, partially failed or timed out", async () => {
    const lines = Array.from({ length: 5 }, (_, index) => rgMatch(`/workspace/f${String(index)}.ts`, 1, "hit", 0)).join("\n");
    const capped = await setup((command) => (command.startsWith("rg ") ? { stdout: `${lines}\n` } : null));
    const outcome = await capped.service.search("hit", { mode: "content", maxResults: 3 });
    expect(outcome.results).toHaveLength(3);
    expect(outcome.complete).toBe(false);
    expect(outcome.note).toMatch(/first 3 matches/);

    const perFile = await setup((command) => (command.startsWith("rg ") ? { stdout: `${rgMatch("/workspace/a.ts", 1, "hit", 0)}\n${rgMatch("/workspace/a.ts", 2, "hit", 0)}\n` } : null));
    expect((await perFile.service.search("hit", { mode: "content", maxResults: 2 })).complete).toBe(false);

    const partial = await setup((command) => (command.startsWith("rg ") ? { exitCode: 2, stdout: `${rgMatch("/workspace/a.ts", 1, "hit", 0)}\n` } : null));
    const partialOutcome = await partial.service.search("hit", { mode: "content" });
    expect(partialOutcome.complete).toBe(false);
    expect(partialOutcome.note).toMatch(/could not be searched/);

    const timeout = await setup((command) => {
      if (!command.startsWith("rg ")) return null;
      throw new ExecutionTimeoutError(5, { command, argv: [], stdout: `${rgMatch("/workspace/a.ts", 1, "hit", 0)}\n{"type":"mat`, stderr: "", exitCode: null, signal: 9, durationMs: 5, truncated: false });
    });
    const timedOut = await timeout.service.search("hit", { mode: "content" });
    expect(timedOut).toMatchObject({ engine: "rg", complete: false, results: [{ path: "a.ts", line: 1 }] });
    expect(timedOut.note).toMatch(/timed out/);
  });

  it("marks truncated output incomplete", async () => {
    const environment = await readyEnvironment({ tree: TREE });
    environment.executeArgv = async (file, args) => ({
      command: file,
      argv: [file, ...(args ?? [])],
      stdout: `${rgMatch("/workspace/a.ts", 1, "hit", 0)}\n{"type":"match","da`,
      stderr: "",
      exitCode: null,
      signal: 9,
      durationMs: 1,
      truncated: true,
    });
    const outcome = await searchWorkspace(environment, "hit", { mode: "content" }, DEFAULT_SEARCH_LIMITS);
    expect(outcome).toMatchObject({ engine: "rg", complete: false, results: [{ path: "a.ts" }] });
    expect(outcome.note).toMatch(/too much output/);
  });

  it("cancels", async () => {
    const controller = new AbortController();
    const { service } = await setup((command) => {
      if (command.startsWith("rg ")) controller.abort();
      return { stdout: "" };
    });
    await expect(service.search("x", { mode: "content", signal: controller.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  });
});

describe("content search with grep", () => {
  it("falls back to grep when rg is missing, with excludes and includes as argv", async () => {
    const { service, commands } = await setup((command) =>
      command.startsWith("grep ")
        ? { stdout: "/workspace/src/App.tsx:2:  return <Hero />;\n/workspace/a:b.ts:7:x Hero\nnoise\n/elsewhere/x:1:Hero\n" }
        : null,
    );
    const outcome = await service.search("hero", { mode: "content", extensions: ["tsx", "ts"] });
    expect(outcome.engine).toBe("grep");
    expect(outcome.results).toEqual([
      { path: "src/App.tsx", line: 2, column: 11, preview: "return <Hero />;" },
      { path: "a:b.ts", line: 7, column: 3, preview: "x Hero" },
    ]);
    const grep = commands.find((command) => command.startsWith("grep "))!;
    expect(grep).toContain("-r -I -n -s -i -F -m 200");
    expect(grep).toContain("--exclude-dir=node_modules");
    expect(grep).toContain("--include=*.tsx");
    expect(grep).toContain("-e hero -- /workspace");
  });

  it("uses -E for regex, without a column", async () => {
    const { service, commands } = await setup((command) => (command.startsWith("grep ") ? { stdout: "/workspace/x.ts:1:Hero\n" } : null));
    const outcome = await service.search("H.ro", { mode: "content", regex: true, caseSensitive: true });
    expect(outcome.results).toEqual([{ path: "x.ts", line: 1, preview: "Hero" }]);
    expect(commands.at(-1)).toContain(" -E ");
    expect(commands.at(-1)).not.toContain(" -i ");
  });

  it("falls through a broken grep to the primitive scan", async () => {
    const { service } = await setup((command) => (command.startsWith("grep ") ? { exitCode: 2, stderr: "grep: unknown option" } : null));
    expect((await service.search("hero", { mode: "content" })).engine).toBe("listing");
  });

  it("falls back when rg cannot be spawned", async () => {
    const { service } = await setup((command) => {
      if (command.startsWith("rg ")) throw Object.assign(new Error("spawn failed"), { code: "spawn" });
      if (command.startsWith("grep ")) return { exitCode: 1 };
      return null;
    });
    expect(await service.search("zzz", { mode: "content" })).toEqual({ results: [], complete: true, engine: "grep" });
  });
});

describe("content search without guest tools", () => {
  it("scans through readFile, skipping ignored, binary and large files", async () => {
    const { service, environment } = await setup();
    environment.workspace().writeFile("/bin.dat", new Uint8Array([104, 101, 114, 111, 0]));
    environment.workspace().writeFile("/big.txt", "hero ".repeat(100));
    const limited = createWorkspaceService(environment, { search: { maxFileBytes: 100 } });
    const outcome = await limited.search("HERO", { mode: "content" });
    expect(outcome.engine).toBe("listing");
    expect(outcome.complete).toBe(true);
    expect(outcome.note).toMatch(/without rg or grep/);
    expect(outcome.results).toEqual([
      { path: "README.md", line: 1, column: 3, preview: "# Hero demo" },
      { path: "src/App.tsx", line: 2, column: 11, preview: "return <Hero />;" },
      { path: "src/components/Hero.tsx", line: 1, column: 17, preview: "export function Hero() { return null; }" },
      { path: "src/styles/hero.css", line: 1, column: 2, preview: ".hero { color: red; }" },
    ]);
    expect((await service.search("Hero", { mode: "content", caseSensitive: true, extensions: ["css"] })).results).toEqual([]);
  });

  it("says when regex, the result cap or the byte budget limited it", async () => {
    const { environment } = await setup();
    const service = createWorkspaceService(environment, { search: { maxScanBytes: 60 } });
    const outcome = await service.search("e", { mode: "content", regex: true, maxResults: 50 });
    expect(outcome.complete).toBe(false);
    expect(outcome.note).toMatch(/matched as plain text/);
    expect(outcome.note).toMatch(/scan budget/);
    const capped = await createWorkspaceService(environment).search("e", { mode: "content", maxResults: 2 });
    expect(capped).toMatchObject({ complete: false, results: [{}, {}] });
  });

  it("skips unreadable files as incomplete, and cancels between files", async () => {
    const { service, environment } = await setup();
    const read = environment.readFile.bind(environment);
    environment.readFile = async (path) => {
      if (path.endsWith("README.md")) throw new Error("EIO");
      return read(path);
    };
    expect((await service.search("hero", { mode: "content" })).complete).toBe(false);

    const controller = new AbortController();
    environment.readFile = async (path) => {
      controller.abort();
      return read(path);
    };
    await expect(service.search("hero", { mode: "content", signal: controller.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  });

  it("is incomplete when the listing was capped", async () => {
    const { environment } = await setup();
    const service = createWorkspaceService(environment, { search: { maxNodes: 2 } });
    expect((await service.search("hero", { mode: "content" })).complete).toBe(false);
  });
});

describe("previews", () => {
  it("are single-line plain text and bounded", () => {
    expect(previewOf("\t a\u0001b \r\n")).toBe("ab");
    expect(previewOf("x".repeat(500))).toHaveLength(200);
  });
});
