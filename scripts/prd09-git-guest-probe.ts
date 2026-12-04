/**
 * Does the REAL guest's git make PRD 09's git code work? Measured, not asserted from fixtures.
 *
 * ## The claim this settles
 *
 * `src/agent/subagent-runner.ts` exports `environmentGitPort(environment)` and
 * `environmentIntegrationProbe({git, parentRoot, host, baseCommitOf, generatedPaths})`;
 * `src/agent/subagent-host.ts` runs `resolveCommit`'s `git rev-parse --verify <ref>^{commit}`; and
 * `collectGitFacts` runs `git status --porcelain`, `git diff --name-only <base> <branch>` and
 * `git log --format=%H <base>..<branch>`. Every one of those had only ever been run against a fake
 * `GitPort`: `tests/subagent-runner.test.ts`, `tests/prd09-end-to-end.test.ts` and the host's tests
 * all hand back strings this repository wrote itself.
 *
 * A parser written against strings we wrote is tested against our own idea of git's output. The
 * ways real git differs are exactly the ways that break parsers: a path with a space or a tab
 * arrives **quoted**, a non-ASCII path arrives as **octal escapes**, a rename is **two paths on
 * one line**, and a rename whose *destination* itself contains ` -> ` is two arrows on one line.
 *
 * So this script imports the module **unmodified** (through the dev server, so the browser runs the
 * source of truth), points its functions at a repository it builds *inside the real Linux guest*,
 * and compares what the module's own parsers return with what the guest's git actually means. An
 * expected value is either (a) the name this script asked the guest to create, or (b) an
 * independent reading of the same fact (`git ... -z`, NUL-separated, which git never quotes). No
 * expected value is a constant copied out of a test file.
 *
 * ## Order of operations, and why
 *
 * 1. Boot the real Debian guest through `createBrowserEnvironment` (the app's own factory) on a
 *    dev-only harness page, and assert the environment reports `ready` **before** saying anything
 *    about git. A failed boot is printed with the environment's own error and exits 2: that is a
 *    finding, not a test failure, and it must not be reported as "git is broken".
 * 2. Make sure the guest has a `git` binary. The image does not ship one (`docs/evidence/guest-git.md`),
 *    so this installs it with `apt-get` inside the guest and reports how long that took. A
 *    **persistent browser profile** (`--profile-dir`, default `/tmp/prd09-git-probe-profile`) keeps
 *    the guest's persisted data disk, so a second run finds git already installed; without the flag
 *    every run pays the install (~11 minutes over the Wisp proxy).
 * 3. Build the repository and run the commands, all in one live guest (a guest does not survive a
 *    reload, and the data disk's `/workspace` is per profile).
 * 4. Print every command's raw stdout, then run the checks.
 *
 * ## Exit codes
 *
 *   0  every check passed
 *   1  a check failed — the report names which, with the raw output
 *   2  nothing was measured: the guest never booted, or it has no git and could not install one
 *
 * A non-zero exit from a *parser* check is a product finding, not a broken test: the module's own
 * parser got real git output wrong.
 *
 * Evidence: `docs/evidence/prd09-guest-git.md` (rewritten every run, pass or fail).
 *
 *   bun scripts/prd09-git-guest-probe.ts
 *   bun scripts/prd09-git-guest-probe.ts --url http://127.0.0.1:5292 --profile-dir /tmp/x
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const evidencePath = join(root, "docs", "evidence", "prd09-guest-git.md");

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : process.argv[index + 1];
  return value !== undefined && !value.startsWith("--") ? value : fallback;
}

const baseUrl = arg(
  "url",
  process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5291",
).replace(/\/+$/, "");
/** Persistent, so the guest's data disk (and therefore an apt-installed git) survives runs. */
const profileDir = arg("profile-dir", "/tmp/prd09-git-probe-profile");
/** Measured on this box: ~35 s to boot, ~11 min to install git with apt over the Wisp proxy. */
const BOOT_TIMEOUT_MS = 300_000;
const GIT_INSTALL_TIMEOUT_MS = 25 * 60_000;
/** The dev-only harness document this probe boots the guest on. Not linked from the app. */
const HARNESS_HTML = "/.sxh-probe/prd09-git-harness.html";

/* ================================================================================================
 * The fixture: names chosen to break naive parsers
 * ============================================================================================== */

const REPO = "/workspace/git-probe";
const WORKTREE = "/workspace/git-probe-worktrees/probe";
const BRANCH = "agent/probe-guest-git";

/** Files in the base commit. Every name is one a naive parser gets wrong. */
const BASE_FILES = [
  { path: "docs/ lead.txt", why: "leading space (git quotes it)" },
  { path: "docs/trail .txt", why: "trailing space (git quotes it)" },
  { path: "docs/tab\tname.txt", why: "a tab (git writes \\t inside quotes)" },
  { path: "src/naïve ü.txt", why: "non-ASCII UTF-8 (git octal-escapes it: \\303\\257)" },
  { path: 'src/he said "hi".txt', why: "a double quote (git writes \\\" inside quotes)" },
  { path: "src/plain.txt", why: "source of a plain rename" },
  { path: "src/arrow source.txt", why: "source of a rename whose destination contains ' -> '" },
];

/** Committed renames on the branch: what `git diff --name-only <base> <branch>` must report. */
const COMMITTED_RENAMES = [
  { from: "src/plain.txt", to: "src/renamed with space.txt" },
  { from: "src/naïve ü.txt", to: "src/naïve ü renamed.txt" },
  { from: "src/arrow source.txt", to: "src/arrow -> destination.txt" },
];

/** Uncommitted work left in the worktree: what `git status --porcelain` must report. */
const STAGED_RENAME = { from: 'src/he said "hi".txt', to: 'src/he said "hi" -> moved.txt' };
const MODIFIED = "docs/ lead.txt";
const DELETED = "docs/tab\tname.txt";
const UNTRACKED = "src/untracked file.txt";
/**
 * An ordinary untracked file whose *name* contains ` -> `. Not a rename at all.
 *
 * It is here because `parsePorcelainChanges` finds the rename arrow with `lastIndexOf(" -> ")` on
 * the already-unquoted rest of the line: on this line that finds the arrow inside the filename and
 * reports `untracked.txt`, a path that does not exist. A rename test alone would not have shown how
 * bad the failure is, because a rename at least ends up pointing somewhere real.
 */
const UNTRACKED_WITH_ARROW = "src/weird -> untracked.txt";

/**
 * The paths `parsePorcelainChanges` should return for the worktree status, with the rename
 * reported as its destination (which is what the module documents: "a rename reports where the
 * file is now"). These are the names this script asked the guest to create — not a re-parse of
 * git's output.
 */
const EXPECTED_PORCELAIN = [STAGED_RENAME.to, MODIFIED, DELETED, UNTRACKED, UNTRACKED_WITH_ARROW];

/**
 * The paths `parseNameList` should return for `git diff --name-only <base> <branch>`.
 *
 * With rename detection on (git's default) a committed rename appears once, as its destination;
 * the branch's own commit also edits `docs/ lead.txt`. Nothing else in the base commit changes on
 * the branch, so nothing else is expected. `src/parent-only.txt` is deliberately NOT here: it is
 * committed on the *parent* after the branch was cut, so it is the staleness case, not a branch
 * change — a diff of the *branch* must not mention it.
 */
const EXPECTED_DIFF = [...new Set([...COMMITTED_RENAMES.map((rename) => rename.to), MODIFIED])];

/* ================================================================================================
 * Report shapes
 * ============================================================================================== */

/**
 * What a check is about.
 *
 * `plumbing` — did the real guest's git run the exact command and exit 0? A failure here is
 *    environmental (no git, not a repo, wrong cwd).
 * `parser`   — did the module's own parser read that real output correctly? A failure here is a
 *    **product defect**: the module returns paths that do not exist.
 * `probe`    — did `collectGitFacts` / `environmentIntegrationProbe` assemble the right answer?
 */
type CheckCategory = "plumbing" | "parser" | "probe";

interface Check {
  name: string;
  category: CheckCategory;
  ok: boolean;
  detail: string;
}

interface CommandRecord {
  /** The exact argv, as the module built it. */
  argv: string[];
  /** Where it ran, in the guest. */
  cwd: string;
  code: number;
  stdout: string;
  stderr: string;
  /** Which module function ran it. */
  ranBy: string;
}

interface ParserRecord {
  command: string;
  parser: string;
  raw: string;
  parsed: string[];
  /** The independent reading of the same fact, or the literal expected names. */
  oracle: string[];
  oracleKind: string;
}

interface Measurements {
  url: string;
  startedAt: string;
  profile: string;
  browser: string;
  guest: {
    status: string;
    distro: string | null;
    cpus: number | null;
    memoryMiB: number | null;
    error: string | null;
    crossOriginIsolated: boolean;
    bootMs: number;
  } | null;
  git: { version: string; installedByThisRun: boolean; installMs: number | null; installTail: string } | null;
  fixture: {
    repo: string;
    worktree: string;
    branch: string;
    baseCommit: string;
    branchTip: string;
    parentHead: string;
    parentsOfBranchTip: number;
    /** The branch the host allocated for the probe's own task; null when it allocated none. */
    hostBranch: string | null;
  } | null;
  commands: CommandRecord[];
  parsers: ParserRecord[];
  /** Raw NUL-separated reads, printed so a reader can check the oracle itself. */
  nulReads: Record<string, string>;
  collectGitFacts: unknown;
  probeFacts: unknown;
  crlf: { input: string; parsed: string[] | null } | null;
}

/* ================================================================================================
 * Chromium (the lookup the other acceptance scripts use)
 * ============================================================================================== */

function findChromium(): string {
  const explicit = process.env.LARPABLE_CHROMIUM?.trim();
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`LARPABLE_CHROMIUM does not exist: ${explicit}`);
    return explicit;
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) {
    throw new Error(`no Playwright browser cache at ${cache}; set LARPABLE_CHROMIUM to a chromium binary`);
  }
  const revisions = readdirSync(cache)
    .filter((name) => name.startsWith("chromium-"))
    .map((name) => ({ name, revision: Number(name.slice("chromium-".length)) }))
    .filter((entry) => Number.isFinite(entry.revision))
    .sort((a, b) => b.revision - a.revision);
  for (const entry of revisions) {
    for (const layout of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const candidate = join(cache, entry.name, layout);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(`no Chromium binary under ${cache}; set LARPABLE_CHROMIUM to one`);
}

/* ================================================================================================
 * Boot, then git
 * ============================================================================================== */

async function bootGuest(page: Page, timeoutMs: number): Promise<Measurements["guest"]> {
  await page.goto(`${baseUrl}${HARNESS_HTML}`, { waitUntil: "load" });

  const isolated = await page.evaluate(() => globalThis.crossOriginIsolated === true);
  if (!isolated) {
    // No cross-origin isolation means no SharedArrayBuffer and no JSPI, so no kernel can start.
    // Saying this plainly is the difference between "the probe is pointed at the wrong server" and
    // "Linux failed to boot".
    throw new Error(
      `the page at ${baseUrl} is not cross-origin isolated (crossOriginIsolated=false), so no guest can boot there; is this the Larpable dev server, and does it serve ${HARNESS_HTML}?`,
    );
  }

  const startedAt = Date.now();
  const booted = await page.evaluate(
    async (limit: number) => {
      const holder = globalThis as unknown as { __prd09?: { env: unknown; log: string[] } };
      holder.__prd09 = { env: null, log: [] };
      // A URL path, not a module specifier `tsc` can resolve: Vite resolves it in the browser.
      const bootUrl = "/src/env/boot.ts";
      const boot = (await import(/* @vite-ignore */ bootUrl)) as {
        createBrowserEnvironment(options?: object): Promise<{
          initialize(options?: { onStage?: (stage: string, detail: string) => void }): Promise<void>;
          snapshot(): unknown;
        }>;
      };
      const log: string[] = [];
      try {
        const environment = await boot.createBrowserEnvironment({});
        holder.__prd09.env = environment;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const expired = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`initialize() did not finish within ${String(limit)} ms`)),
            limit,
          );
        });
        await Promise.race([
          environment.initialize({ onStage: (stage, detail) => log.push(`${stage}: ${detail}`) }),
          expired,
        ]);
        if (timer !== null) clearTimeout(timer);
        holder.__prd09.log = log;
        return { ok: true as const, snapshot: environment.snapshot() };
      } catch (error) {
        holder.__prd09.log = log;
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
      }
    },
    timeoutMs,
  );

  const stages = await page.evaluate(
    () => (globalThis as unknown as { __prd09?: { log?: string[] } }).__prd09?.log ?? [],
  );

  if (!booted.ok) {
    throw new Error(
      `the guest did not boot: ${booted.error}\nlast initialize() stages: ${stages.slice(-8).join(" | ") || "(none)"}`,
    );
  }

  const snapshot = booted.snapshot as {
    status: string;
    distro: string | null;
    cpus: number | null;
    memoryMiB: number | null;
    error: string | null;
  };
  if (snapshot.status !== "ready") {
    throw new Error(
      `initialize() resolved but the environment reports "${snapshot.status}": ${String(snapshot.error)}`,
    );
  }

  return { ...snapshot, crossOriginIsolated: isolated, bootMs: Date.now() - startedAt };
}

/** Run a shell command in the guest and record it, for the transcript. */
async function guestShell(
  page: Page,
  command: string,
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return page.evaluate(
    async (input: { command: string; timeoutMs: number }) => {
      const holder = globalThis as unknown as {
        __prd09: {
          env: {
            execute(c: string, o?: object): Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
          };
        };
      };
      return holder.__prd09.env.execute(input.command, { timeoutMs: input.timeoutMs });
    },
    { command, timeoutMs },
  );
}

async function ensureGit(page: Page, timeoutMs: number): Promise<Measurements["git"]> {
  const before = await guestShell(page, "command -v git; git --version");
  const beforeText = `${before.stdout}${before.stderr}`;
  if (before.exitCode === 0 && /\d+\.\d+\.\d+/.test(before.stdout)) {
    const version = before.stdout.trim().split("\n").pop() ?? before.stdout.trim();
    console.log(`[probe] git in the guest: ${version}`);
    return { version, installedByThisRun: false, installMs: null, installTail: "" };
  }
  console.log(`[probe] guest has no usable git (${JSON.stringify(beforeText.trim())}); installing with apt`);

  const startedAt = Date.now();
  await guestShell(
    page,
    "nohup sh -c 'sudo -n apt-get update >/tmp/prd09-git-install.log 2>&1; sudo -n apt-get install -y git >>/tmp/prd09-git-install.log 2>&1; echo PRD09_INSTALL_DONE >>/tmp/prd09-git-install.log' >/dev/null 2>&1 & echo started",
  );

  let tail = "";
  while (Date.now() - startedAt < timeoutMs) {
    await page.waitForTimeout(20_000);
    const poll = await guestShell(
      page,
      "wc -c </tmp/prd09-git-install.log 2>/dev/null; tail -c 200 /tmp/prd09-git-install.log",
    );
    tail = poll.stdout ?? "";
    const done = tail.includes("PRD09_INSTALL_DONE");
    console.log(
      `[probe] t=${((Date.now() - startedAt) / 60_000).toFixed(1)}m install ${done ? "DONE" : JSON.stringify(tail.slice(0, 90))}`,
    );
    if (done) break;
  }

  const installMs = Date.now() - startedAt;
  const after = await guestShell(page, "command -v git; git --version");
  if (!/\d+\.\d+\.\d+/.test(after.stdout)) {
    throw new Error(
      `the guest has no git and installing one failed after ${String(Math.round(installMs / 1000))} s; last install log: ${tail.slice(-400)}`,
    );
  }
  const version = after.stdout.trim().split("\n").pop() ?? after.stdout.trim();
  console.log(`[probe] git installed in ${(installMs / 1000).toFixed(0)} s: ${version}`);
  return { version, installedByThisRun: true, installMs, installTail: tail.slice(-600) };
}

/* ================================================================================================
 * The fixture and the measurements, all inside the guest
 * ============================================================================================== */

interface FixtureResult {
  ok: boolean;
  error?: string;
  setup?: string[];
  repo?: string;
  worktree?: string;
  branch?: string;
  baseCommit?: string;
  branchTip?: string;
  parentHead?: string;
  parentsOfBranchTip?: number;
  commands?: CommandRecord[];
  parsers?: ParserRecord[];
  nulReads?: Record<string, string>;
  collectGitFacts?: unknown;
  probeFacts?: unknown;
  /** The branch the host itself allocated for its task (§8.2), which the probe must report. */
  hostBranch?: string;
  crlf?: { input: string; parsed: string[] | null };
}

async function buildAndMeasure(page: Page): Promise<FixtureResult> {
  return page.evaluate(
    async (names: {
      repo: string;
      worktree: string;
      branch: string;
      baseFiles: string[];
      committedRenames: { from: string; to: string }[];
      stagedRename: { from: string; to: string };
      modified: string;
      deleted: string;
      untracked: string;
      untrackedWithArrow: string;
    }): Promise<FixtureResult> => {
      const holder = globalThis as unknown as {
        __prd09: {
          env: {
            execute(c: string, o?: object): Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
            executeArgv(
              f: string,
              a?: string[],
              o?: object,
            ): Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
          };
        };
      };
      const env = holder.__prd09.env;
      const setup: string[] = [];

      /** Quote a guest path for `sh`, so a tab, a quote and a leading space survive the shell. */
      const q = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
      const sh = async (command: string, timeoutMs = 120_000) => {
        const result = await env.execute(command, { timeoutMs });
        setup.push(`$ ${command}\n[exit ${String(result.exitCode)}]${result.stdout ? ` ${result.stdout.trimEnd()}` : ""}${result.stderr ? `\n[stderr] ${result.stderr.trimEnd()}` : ""}`);
        return result;
      };

      try {
        const runnerUrl = "/src/agent/subagent-runner.ts";
        const runner = (await import(/* @vite-ignore */ runnerUrl)) as {
          environmentGitPort(environment: unknown): {
            run(
              args: readonly string[],
              options: { cwd: string },
            ): Promise<{ code: number; stdout: string; stderr: string }>;
          };
          environmentIntegrationProbe(input: Record<string, unknown>): (
            taskIds: readonly string[],
          ) => Promise<unknown>;
          collectGitFacts(input: Record<string, unknown>): Promise<unknown>;
          parsePorcelainChanges(stdout: string): string[];
          parseNameList(stdout: string): string[];
          parseCommitList(stdout: string): string[];
        };
        const hostUrl = "/src/agent/subagent-host.ts";
        const hostModule = (await import(/* @vite-ignore */ hostUrl)) as {
          createSubagentHost(options: Record<string, unknown>): {
            submit(parentId: string | null, specs: readonly { id: string; prompt: string; slug?: string }[]): unknown;
            tree(): readonly { id: string; result: unknown }[];
            settled(): Promise<void>;
          };
        };

        // ---- 0. a clean repository with the identity git insists on for a commit
        await sh(`rm -rf ${q(names.repo)} ${q(names.worktree)} ${q("/workspace/git-probe-worktrees")}`);
        await sh(`mkdir -p ${q(names.repo)}`);
        await sh(
          `cd ${q(names.repo)} && git init -q . && git config user.email probe@example.invalid && git config user.name "git probe" && git config core.quotepath true`,
        );

        // ---- 1. the base commit, with the names that break parsers
        for (const file of names.baseFiles) {
          // `printf %s > 'name'` with single quotes: the *name* is the assertion, so the shell must
          // not touch a tab, a space, a quote or a non-ASCII byte on the way in.
          const directory = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
          await sh(
            `cd ${q(names.repo)} && mkdir -p ${q(directory)} && printf %s 'seed' > ${q(file)}`,
          );
        }
        await sh(`cd ${q(names.repo)} && git add -A && git commit -qm "base commit"`);
        const baseCommit = (await sh(`cd ${q(names.repo)} && git rev-parse HEAD`)).stdout.trim();

        // ---- 2. the worktree the runner would use (§8), cut from the BASE commit. Its own HEAD is
        //         therefore the branch, which is the case `collectGitFacts` documents.
        await sh(`mkdir -p ${q("/workspace/git-probe-worktrees")}`);
        const added = await sh(
          `cd ${q(names.repo)} && git worktree add -q -b ${names.branch} ${q(names.worktree)} ${baseCommit}`,
        );
        if (added.exitCode !== 0) throw new Error(`git worktree add failed: ${added.stderr || added.stdout}`);

        // ---- 3. real commits ON the branch, made inside the worktree: these are what
        //         `git diff --name-only <base> <branch>` and `git log --format=%H <base>..<branch>`
        //         must find. With rename detection on, each rename shows once, as its destination.
        for (const rename of names.committedRenames) {
          const moved = await sh(`cd ${q(names.worktree)} && git mv ${q(rename.from)} ${q(rename.to)}`);
          if (moved.exitCode !== 0) throw new Error(`git mv ${rename.from} failed: ${moved.stderr}`);
        }
        await sh(`cd ${q(names.worktree)} && git commit -qm "rename commit"`);
        await sh(`cd ${q(names.worktree)} && printf %s ' edited' >> ${q(names.modified)} && git add -A && git commit -qm "edit commit"`);
        const branchTip = (await sh(`cd ${q(names.worktree)} && git rev-parse HEAD`)).stdout.trim();
        const parentsOfBranchTip = Number(
          (await sh(`cd ${q(names.worktree)} && git rev-list --count $(git rev-parse HEAD)`)).stdout.trim(),
        );

        // ---- 4. the parent repository moves on AFTER the branch was cut: the staleness case
        //         `environmentIntegrationProbe` exists to report.
        await sh(`cd ${q(names.repo)} && printf %s 'parent' > 'src/parent-only.txt' && git add -A && git commit -qm "parent advances"`);
        const parentHead = (await sh(`cd ${q(names.repo)} && git rev-parse HEAD`)).stdout.trim();

        // ---- 5. uncommitted work in the worktree: a STAGED rename whose destination itself
        //         contains " -> ", a modification, a deletion, and an untracked file. This is what
        //         `git status --porcelain` must report, and the rename line has two paths.
        const staged = await sh(
          `cd ${q(names.worktree)} && git mv ${q(names.stagedRename.from)} ${q(names.stagedRename.to)}`,
        );
        if (staged.exitCode !== 0) throw new Error(`staged git mv failed: ${staged.stderr}`);
        await sh(`cd ${q(names.worktree)} && printf %s 'uncommitted' >> ${q(names.modified)}`);
        await sh(`cd ${q(names.worktree)} && rm ${q(names.deleted)}`);
        await sh(`cd ${q(names.worktree)} && printf %s 'new' > ${q(names.untracked)}`);
        await sh(`cd ${q(names.worktree)} && printf %s 'not a rename' > ${q(names.untrackedWithArrow)}`);

        // ---- 6. the module's own port, built exactly as the session builds it
        const git = runner.environmentGitPort(env);
        const commands: CommandRecord[] = [];
        const runPort = async (argv: readonly string[], cwd: string, ranBy: string) => {
          const result = await git.run(argv, { cwd });
          commands.push({ argv: [...argv], cwd, code: result.code, stdout: result.stdout, stderr: result.stderr, ranBy });
          return result;
        };

        // `resolveCommit` (subagent-host.ts): the base commit the host records at allocation.
        const resolved = await runPort(["rev-parse", "--verify", `${baseCommit}^{commit}`], names.repo, "subagent-host resolveCommit");

        // `collectGitFacts`: status INSIDE the worktree, diff and log against the PARENT repo.
        const status = await runPort(["status", "--porcelain"], names.worktree, "collectGitFacts → environmentGitPort");
        const diff = await runPort(
          ["diff", "--name-only", baseCommit, names.branch],
          names.repo,
          "collectGitFacts → environmentGitPort",
        );
        const log = await runPort(
          ["log", "--format=%H", `${baseCommit}..${names.branch}`],
          names.repo,
          "collectGitFacts → environmentGitPort",
        );

        // The module's own collector, so the assembled result is measured too.
        let collectGitFacts: unknown;
        try {
          collectGitFacts = await runner.collectGitFacts({
            git,
            parentRoot: names.repo,
            worktree: { path: names.worktree, branch: names.branch, baseRef: baseCommit, command: [] },
            baseRef: baseCommit,
          });
        } catch (error) {
          collectGitFacts = { error: error instanceof Error ? error.message : String(error) };
        }

        // ---- 7. the independent oracle: the same facts NUL-separated (`-z`), which git never
        //         quotes, read with `executeArgv` so no shell re-quotes them either.
        const nulArgv = async (args: readonly string[], cwd: string) => {
          const result = await env.executeArgv("git", [...args], { cwd, timeoutMs: 60_000 });
          return result.stdout;
        };
        const nulReads: Record<string, string> = {
          "git status --porcelain -z (worktree)": await nulArgv(["status", "--porcelain", "-z"], names.worktree),
          "git diff --name-only -z <base> <branch>": await nulArgv(
            ["diff", "--name-only", "-z", baseCommit, names.branch],
            names.repo,
          ),
          "git log --format=%H <base>..<branch>": await nulArgv(
            ["log", "--format=%H", `${baseCommit}..${names.branch}`],
            names.repo,
          ),
          "git rev-list HEAD (parent)": await nulArgv(["rev-list", "HEAD"], names.repo),
          "git ls-tree -r --name-only -z <branch>": await nulArgv(
            ["ls-tree", "-r", "--name-only", "-z", names.branch],
            names.repo,
          ),
        };

        /**
         * Decode `git status --porcelain -z` independently.
         *
         * An independent implementation on purpose: every record after a two-character status and a
         * space is a literal path (no quoting, no escapes), and for a rename or copy the record
         * *after* the destination is the source. A rename therefore produces two records, and the
         * path the module documents it reports is the destination.
         */
        const decodePorcelainZ = (raw: string): string[] => {
          const records = raw.split("\0");
          const out: string[] = [];
          for (let index = 0; index < records.length; index += 1) {
            const record = records[index];
            if (record === undefined || record.length === 0) continue;
            const statusChars = record.slice(0, 2);
            const path = record.slice(3);
            out.push(path);
            if (statusChars.startsWith("R") || statusChars.startsWith("C")) index += 1;
          }
          return out;
        };

        const diffOracle = nulReads["git diff --name-only -z <base> <branch>"]?.split("\0").filter((entry) => entry.length > 0) ?? [];
        const logOracle = nulReads["git log --format=%H <base>..<branch>"]
          ?.split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length > 0) ?? [];

        const parsers: ParserRecord[] = [
          {
            command: "git status --porcelain",
            parser: "parsePorcelainChanges",
            raw: status.stdout,
            parsed: runner.parsePorcelainChanges(status.stdout),
            oracle: decodePorcelainZ(nulReads["git status --porcelain -z (worktree)"] ?? ""),
            oracleKind: "decoded from git status --porcelain -z (NUL-separated, never quoted)",
          },
          {
            command: "git diff --name-only <base> <branch>",
            parser: "parseNameList",
            raw: diff.stdout,
            parsed: runner.parseNameList(diff.stdout),
            oracle: diffOracle,
            oracleKind: "decoded from git diff --name-only -z (NUL-separated, never quoted)",
          },
          {
            command: "git log --format=%H <base>..<branch>",
            parser: "parseCommitList",
            raw: log.stdout,
            parsed: runner.parseCommitList(log.stdout),
            oracle: logOracle,
            oracleKind: "decoded from git log --format=%H (one hash per line)",
          },
        ];

        // ---- 8. `environmentIntegrationProbe`, against a real host holding a real branch.
        // The runner is never called: this probe only reads `tree()`/`branches()`/`baseCommitOf`,
        // and the task is what makes a candidate exist. Nothing here runs an agent loop.
        let probeFacts: unknown;
        let hostBranch: string | undefined;
        try {
          const probeHost = hostModule.createSubagentHost({
            // A runner that produces a fixed outcome and touches nothing. The integration probe only
            // reads `tree()`/`branches()`/`baseCommitOf`, and the host only records a branch for a task
            // that settled with a result — a runner that threw would leave `candidates` empty and the
            // probe's own candidate path unmeasured.
            runner: {
              async run() {
                return {
                  summary: "The probe's task, so the host records a branch for the integration review.",
                  changedFiles: ["src/renamed with space.txt"],
                  commits: [branchTip],
                  tests: { executed: [], passed: 0, failed: 0 },
                  findings: [],
                  blockers: [],
                  suggestedIntegration: "None: this task exists only so the probe has a branch.",
                };
              },
            },
            worktrees: { workspaceRoot: names.repo, baseRef: baseCommit, git },
            maxConcurrent: 1,
          });
          probeHost.submit(null, [
            { id: "t-guest-git", prompt: "a task the integration probe only needs a branch for", slug: "guest-git" },
          ]);
          await probeHost.settled();
          const taskId = probeHost.tree()[0]?.id ?? "t-guest-git";

          const probe = runner.environmentIntegrationProbe({
            git,
            parentRoot: names.repo,
            host: probeHost,
            baseCommitOf: () => baseCommit,
            generatedPaths: ["package-lock.json"],
          });
          probeFacts = await probe([taskId]);
          hostBranch = (probeHost as unknown as { branches(): ReadonlyMap<string, string> }).branches().get(taskId);
        } catch (error) {
          probeFacts = { error: error instanceof Error ? error.message : String(error) };
        }
        // The probe's own two commands, run through the same port so the report can show them
        // verbatim (the probe does not expose the stdout it read).
        await runPort(["rev-parse", "HEAD"], names.repo, "environmentIntegrationProbe");
        await runPort(["rev-list", parentHead], names.repo, "environmentIntegrationProbe");

        return {
          ok: true,
          hostBranch,
          setup,
          repo: names.repo,
          worktree: names.worktree,
          branch: names.branch,
          baseCommit,
          branchTip,
          parentHead,
          parentsOfBranchTip,
          commands,
          parsers,
          nulReads,
          collectGitFacts,
          probeFacts,
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), setup };
      }
    },
    {
      repo: REPO,
      worktree: WORKTREE,
      branch: BRANCH,
      baseFiles: BASE_FILES.map((file) => file.path),
      committedRenames: COMMITTED_RENAMES,
      stagedRename: STAGED_RENAME,
      modified: MODIFIED,
      deleted: DELETED,
      untracked: UNTRACKED,
      untrackedWithArrow: UNTRACKED_WITH_ARROW,
    },
  );
}

/* ================================================================================================
 * Checks
 * ============================================================================================== */

const checks: Check[] = [];

function check(category: CheckCategory, name: string, ok: boolean, detail: string): void {
  checks.push({ name, category, ok, detail });
}

function sameSet(actual: readonly string[], expected: readonly string[]): boolean {
  const a = [...new Set(actual)].sort();
  const b = [...new Set(expected)].sort();
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

function describeSet(values: readonly string[]): string {
  return `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;
}

function missingFrom(actual: readonly string[], expected: readonly string[]): string[] {
  return expected.filter((entry) => !actual.includes(entry));
}

function runChecks(measurements: Measurements): void {
  const guest = measurements.guest;
  check(
    "plumbing",
        "the guest reached Ready and Linux answered",
    guest !== null && guest.status === "ready",
    guest === null
      ? "no snapshot at all"
      : `status=${guest.status}, distro=${guest.distro}, ${String(guest.cpus)} CPUs, ${String(guest.memoryMiB)} MiB, boot ${String(guest.bootMs)} ms on ${baseUrl}`,
  );

  const git = measurements.git;
  check(
    "plumbing",
        "the guest has a working git binary",
    git !== null && /\d+\.\d+\.\d+/.test(git.version),
    git === null
      ? "git never answered"
      : `${git.version}${git.installedByThisRun ? ` — installed by this run with apt-get in ${String(Math.round((git.installMs ?? 0) / 1000))} s` : " — already present in the guest"}`,
  );

  const fixture = measurements.fixture;
  check(
    "plumbing",
        "the fixture repository was built inside the guest",
    fixture !== null && /^[0-9a-f]{40}$/.test(fixture.baseCommit) && /^[0-9a-f]{40}$/.test(fixture.branchTip),
    fixture === null
      ? "no fixture"
      : `${fixture.repo} (base ${fixture.baseCommit.slice(0, 12)}), worktree ${fixture.worktree} on ${fixture.branch} (tip ${fixture.branchTip.slice(0, 12)}, ${String(fixture.parentsOfBranchTip)} commit(s) deep), parent HEAD ${fixture.parentHead.slice(0, 12)}`,
  );

  const findCommand = (predicate: (record: CommandRecord) => boolean): CommandRecord | undefined =>
    measurements.commands.find(predicate);

  /* ---- the commands themselves: did each run and exit 0? --------------------------------- */

  const resolveCommand = findCommand(
    (record) => record.argv[0] === "rev-parse" && record.argv[1] === "--verify",
  );
  check(
    "plumbing",
        "`git rev-parse --verify <ref>^{commit}` (resolveCommit) exits 0 and prints a bare commit",
    resolveCommand !== undefined && resolveCommand.code === 0 && /^[0-9a-f]{40}\n?$/.test(resolveCommand.stdout),
    resolveCommand === undefined
      ? "the command never ran"
      : `exit ${String(resolveCommand.code)}, stdout ${JSON.stringify(resolveCommand.stdout)}, stderr ${JSON.stringify(resolveCommand.stderr)}`,
  );

  const statusCommand = findCommand((record) => record.argv.join(" ") === "status --porcelain");
  check(
    "plumbing",
        "`git status --porcelain` (collectGitFacts) exits 0 in the worktree",
    statusCommand !== undefined && statusCommand.code === 0,
    statusCommand === undefined
      ? "the command never ran"
      : `cwd ${statusCommand.cwd}, exit ${String(statusCommand.code)}, stdout ${JSON.stringify(statusCommand.stdout)}`,
  );

  const diffCommand = findCommand(
    (record) => record.argv[0] === "diff" && record.argv[1] === "--name-only" && record.argv.length === 4,
  );
  check(
    "plumbing",
        "`git diff --name-only <baseRef> <branch>` (collectGitFacts) exits 0 against the parent repository",
    diffCommand !== undefined && diffCommand.code === 0 && diffCommand.cwd === fixture?.repo,
    diffCommand === undefined
      ? "the command never ran"
      : `cwd ${diffCommand.cwd}, exit ${String(diffCommand.code)}, stdout ${JSON.stringify(diffCommand.stdout)}`,
  );

  const logCommand = findCommand((record) => record.argv[0] === "log" && record.argv[1] === "--format=%H");
  check(
    "plumbing",
        "`git log --format=%H <baseRef>..<branch>` (collectGitFacts) exits 0 against the parent repository",
    logCommand !== undefined && logCommand.code === 0 && logCommand.cwd === fixture?.repo,
    logCommand === undefined
      ? "the command never ran"
      : `cwd ${logCommand.cwd}, exit ${String(logCommand.code)}, stdout ${JSON.stringify(logCommand.stdout)}`,
  );

  const headCommand = findCommand((record) => record.argv.join(" ") === "rev-parse HEAD");
  check(
    "plumbing",
        "`git rev-parse HEAD` (environmentIntegrationProbe) exits 0 and prints the parent's head",
    headCommand !== undefined && headCommand.code === 0 && headCommand.stdout.trim() === fixture?.parentHead,
    headCommand === undefined
      ? "the command never ran"
      : `exit ${String(headCommand.code)}, stdout ${JSON.stringify(headCommand.stdout)}, fixture parent HEAD ${fixture?.parentHead ?? "?"}`,
  );

  const revListCommand = findCommand(
    (record) =>
      record.argv[0] === "rev-list" && record.argv.length === 2 && record.argv[1]?.includes("..") !== true,
  );
  check(
    "plumbing",
        "`git rev-list <head>` (environmentIntegrationProbe) exits 0 and lists more than one commit",
    revListCommand !== undefined &&
      revListCommand.code === 0 &&
      revListCommand.stdout.trim().split("\n").length >= 2,
    revListCommand === undefined
      ? "the command never ran"
      : `exit ${String(revListCommand.code)}, ${String(revListCommand.stdout.trim().split("\n").length)} commit(s)`,
  );

  /* ---- the parsers against that real output ---------------------------------------------- */

  const statusParser = measurements.parsers.find((record) => record.parser === "parsePorcelainChanges");
  check(
    "parser",
        "`parsePorcelainChanges` returns exactly the real dirty paths, with a rename reported as its destination",
    statusParser !== undefined && sameSet(statusParser.parsed, EXPECTED_PORCELAIN),
    statusParser === undefined
      ? "the parser never ran"
      : `expected ${describeSet(EXPECTED_PORCELAIN)}; missing ${describeSet(missingFrom(statusParser.parsed, EXPECTED_PORCELAIN))}; returned ${describeSet(statusParser.parsed)} from ${JSON.stringify(statusParser.raw)}`,
  );
  // Necessary, not sufficient: this passes on the corrupted paths too, because the outer quotes are
  // stripped. It is here so a reader can see *which* part of unquoting works.
  check(
    "parser",
        "`parsePorcelainChanges` strips git's outer quotes (necessary, not sufficient)",
    statusParser !== undefined && !statusParser.parsed.some((path) => path.startsWith('"')),
    statusParser === undefined ? "the parser never ran" : describeSet(statusParser.parsed),
  );

  const diffParser = measurements.parsers.find((record) => record.parser === "parseNameList");
  check(
    "parser",
        "`parseNameList` returns exactly what `git diff --name-only -z` lists for the same range",
    diffParser !== undefined && sameSet(diffParser.parsed, diffParser.oracle),
    diffParser === undefined
      ? "the parser never ran"
      : `returned ${describeSet(diffParser.parsed)}; git -z says ${describeSet(diffParser.oracle)}; missing ${describeSet(missingFrom(diffParser.parsed, diffParser.oracle))}`,
  );
  check(
    "parser",
        "`parseNameList` handles the real diff output for the committed renames and the edit",
    diffParser !== undefined && EXPECTED_DIFF.every((path) => diffParser.parsed.includes(path)),
    diffParser === undefined
      ? "the parser never ran"
      : `expected to include ${describeSet(EXPECTED_DIFF)}; returned ${describeSet(diffParser.parsed)}`,
  );

  // The octal-escape bug, stated on its own because a path that cannot exist on any filesystem is a
  // different failure from a rename pointing at the wrong half.
  const octalRaw = diffParser?.raw.split("\n").find((line) => line.includes("\\303")) ?? null;
  check(
    "parser",
        "`unquoteGitPath` decodes git's octal escapes to the real UTF-8 path (\\303\\257 is ï)",
    octalRaw === null
      ? false
      : (diffParser?.parsed ?? []).some((path) => path === "src/naïve ü renamed.txt"),
    octalRaw === null
      ? "git printed no octal-escaped path, so this case is unmeasured"
      : `git printed ${JSON.stringify(octalRaw)}; the parser returned ${describeSet((diffParser?.parsed ?? []).filter((path) => path.includes("ve"))) }`,
  );

  const logParser = measurements.parsers.find((record) => record.parser === "parseCommitList");
  check(
    "parser",
        "`parseCommitList` returns exactly the commits `git log --format=%H` printed, in order",
    logParser !== undefined &&
      logParser.parsed.length === logParser.oracle.length &&
      logParser.parsed.every((hash, index) => hash === logParser.oracle[index]) &&
      (logParser.oracle.length >= 2),
    logParser === undefined
      ? "the parser never ran"
      : `returned ${describeSet(logParser.parsed)}; git printed ${describeSet(logParser.oracle)}`,
  );

  /* ---- collectGitFacts, the assembled result --------------------------------------------- */

  const facts = measurements.collectGitFacts as
    | { changedFiles?: string[]; commits?: string[]; findings?: string[]; error?: string }
    | null
    | undefined;
  check(
    "probe",
        "`collectGitFacts` returned real changed files and commits, with no failure finding",
    facts !== null &&
      facts !== undefined &&
      Array.isArray(facts.changedFiles) &&
      Array.isArray(facts.commits) &&
      (facts.findings ?? []).length === 0 &&
      (facts.commits ?? []).length === (logParser?.oracle.length ?? -1),
    JSON.stringify(facts),
  );
  const expectedChanged = [...new Set([...EXPECTED_PORCELAIN, ...EXPECTED_DIFF])].sort();
  check(
    "probe",
        "`collectGitFacts`' changedFiles contain every real path (worktree status plus branch diff)",
    facts !== null &&
      facts !== undefined &&
      Array.isArray(facts.changedFiles) &&
      expectedChanged.every((path) => facts.changedFiles!.includes(path)),
    `expected to include ${describeSet(expectedChanged)}; got ${describeSet(facts?.changedFiles ?? [])}`,
  );

  /* ---- environmentIntegrationProbe ------------------------------------------------------- */

  const probe = measurements.probeFacts as
    | {
        headCommit?: string;
        ancestorsOfHead?: string[];
        candidates?: { branch?: string; baseCommit?: string | null; result?: unknown }[];
        generatedPaths?: string[];
        error?: string;
      }
    | null
    | undefined;
  const probeFailed = probe !== null && probe !== undefined && typeof probe.error === "string";
  check(
    "probe",
        "`environmentIntegrationProbe` returned the parent's real head commit",
    !probeFailed && probe?.headCommit === fixture?.parentHead && /^[0-9a-f]{40}$/.test(probe?.headCommit ?? ""),
    probeFailed
      ? `it failed: ${String(probe?.error)}`
      : `headCommit ${JSON.stringify(probe?.headCommit)} vs parent HEAD ${JSON.stringify(fixture?.parentHead)}`,
  );
  const revListOracle =
    measurements.nulReads["git rev-list HEAD (parent)"]?.split("\n").map((line) => line.trim()).filter(Boolean) ??
    [];
  check(
    "probe",
        "`environmentIntegrationProbe`'s ancestorsOfHead is exactly `git rev-list HEAD`, 40-hex only",
    !probeFailed &&
      Array.isArray(probe?.ancestorsOfHead) &&
      sameSet(probe.ancestorsOfHead, revListOracle) &&
      probe.ancestorsOfHead.every((hash) => /^[0-9a-f]{40}$/.test(hash)),
    probeFailed
      ? `it failed: ${String(probe?.error)}`
      : `probe ${describeSet(probe?.ancestorsOfHead ?? [])} vs rev-list ${describeSet(revListOracle)}`,
  );
  const hostBranch = fixture?.hostBranch ?? null;
  check(
    "probe",
        "`environmentIntegrationProbe` carried the host's branch, the real base commit and generatedPaths through",
    !probeFailed &&
      hostBranch !== null &&
      (probe?.candidates ?? []).some(
        (candidate) => candidate.branch === hostBranch && candidate.baseCommit === fixture?.baseCommit,
      ) &&
      sameSet(probe?.generatedPaths ?? [], ["package-lock.json"]),
    probeFailed
      ? `it failed: ${String(probe?.error)}`
      : `host branch ${JSON.stringify(hostBranch)}, base ${JSON.stringify(fixture?.baseCommit)}, candidates ${JSON.stringify(probe?.candidates ?? null)}, generatedPaths ${JSON.stringify(probe?.generatedPaths ?? null)}`,
  );

  /* ---- the specific shapes a fixture never showed ---------------------------------------- */

  const renameLine = statusCommand?.stdout
    .split("\n")
    .find((line) => line.trimStart().startsWith("R")) ?? null;
  check(
    "plumbing",
        "the real worktree status contained a rename line with two paths",
    renameLine !== null,
    renameLine === null
      ? "no rename line in the worktree status — the fixture did not produce one, so the rename path is unmeasured"
      : JSON.stringify(renameLine),
  );
  check(
    "parser",
        "`parsePorcelainChanges` keeps a non-rename path that contains ' -> ' intact",
    statusParser !== undefined && statusParser.parsed.includes(UNTRACKED_WITH_ARROW),
    statusParser === undefined
      ? "the parser never ran"
      : `expected ${JSON.stringify(UNTRACKED_WITH_ARROW)}; returned ${describeSet(statusParser.parsed)} from ${JSON.stringify(statusParser.raw)}`,
  );
  if (renameLine !== null && statusParser !== undefined) {
    check(
    "parser",
          "`parsePorcelainChanges` reports a rename whose destination itself contains ' -> '",
      statusParser.parsed.includes(STAGED_RENAME.to),
      `destination ${JSON.stringify(STAGED_RENAME.to)}; returned ${describeSet(statusParser.parsed)}`,
    );
  }

  const crlf = measurements.crlf;
  check(
    "parser",
        "`parsePorcelainChanges` strips a CRLF line ending (hand-made input, labelled as such)",
    crlf !== null && crlf.parsed !== null && crlf.parsed.length === 2 && !crlf.parsed.some((path) => path.includes("\r")),
    crlf === null ? "the parser could not be called" : `input ${JSON.stringify(crlf.input)} → ${describeSet(crlf.parsed ?? [])}`,
  );
}

/* ================================================================================================
 * Report
 * ============================================================================================== */

function trim(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… (${String(text.length - limit)} more characters)`;
}

function codeBlock(text: string, limit = 1600): string {
  return ["```", trim(text.replace(/\n$/, ""), limit) || "(no output)", "```"].join("\n");
}

function render(measurements: Measurements, failure: string | null, exitCode: number): string {
  const passed = checks.filter((entry) => entry.ok).length;
  const failed = checks.filter((entry) => !entry.ok);
  const countOf = (category: CheckCategory): { passed: number; total: number } => {
    const entries = checks.filter((entry) => entry.category === category);
    return { passed: entries.filter((entry) => entry.ok).length, total: entries.length };
  };
  const plumbing = countOf("plumbing");
  const parser = countOf("parser");
  const probeGroup = countOf("probe");
  /** The parser checks that failed. These are product defects, not a broken test. */
  const parserDefects = failed.filter((entry) => entry.category === "parser");

  const lines: string[] = [
    "# PRD 09: does the real guest's git make `environmentGitPort` / `environmentIntegrationProbe` work?",
    "",
    "Generated by `scripts/prd09-git-guest-probe.ts`. Every value below was produced by a real Debian",
    "guest booted in Chromium through `createBrowserEnvironment` (the app's own factory), and every",
    "path was read back out of that guest. The module's exported functions are imported **unmodified**",
    "through the dev server and pointed at a repository this run built inside Linux — nothing here is",
    "asserted from a constant or from a hand-written fixture.",
    "",
    `**Verdict: ${failed.length === 0 && failure === null ? "PASS" : "FAIL"}** — ${String(passed)}/${String(checks.length)} checks passed.`,
    "",
    "| Group | Passed | What a failure there means |",
    "| --- | --- | --- |",
    `| The git commands themselves | ${String(plumbing.passed)}/${String(plumbing.total)} | the guest could not run the command the module runs: no git, not a repository, wrong cwd |`,
    `| The module's parsers on real output | ${String(parser.passed)}/${String(parser.total)} | **a product defect**: the module returns paths that do not exist |`,
    `| \`collectGitFacts\` / \`environmentIntegrationProbe\` | ${String(probeGroup.passed)}/${String(probeGroup.total)} | the assembled answer is wrong even where the pieces are right |`,
    "",
  ];

  if (failure !== null) {
    lines.push("## Failure", "", codeBlock(failure), "");
  }
  if (parserDefects.length > 0) {
    lines.push(
      "## Product defects: the module's parsers on real git output",
      "",
      "The git commands below all exited 0 — the plumbing works. What fails is the reading of what",
      "git printed, and the result is `changedFiles` entries that name files which do not exist. A",
      "parent agent reading those would review the wrong files, and a worktree cleanup decision keyed",
      "on them would be wrong too.",
      "",
      ...parserDefects.map((entry) => `- **${entry.name}** — ${entry.detail}`),
      "",
      "Root cause, read from `src/agent/subagent-runner.ts` at the commit this run measured:",
      "",
      "- `unquoteGitPath` decodes an escape as `path.replace(/\\\\(.)/g, \"$1\")`, which maps the",
      "  two-character sequence `\\t` to the single letter `t`. git writes a tab inside a quoted path",
      "  as `\\t`, so `docs/tab<TAB>name.txt` comes back as `docs/tabtname.txt`.",
      "- The same line does not decode octal escapes at all: `\\303\\257` (the UTF-8 bytes of `ï`)",
      "  becomes the literal characters `303257`. Every non-ASCII path in `git status`/`git diff`",
      "  output is returned as digits.",
      "- `parsePorcelainChanges` finds the rename arrow with `rest.lastIndexOf(\" -> \")` on the",
      "  **already-unquoted** rest of the line. That is wrong in both directions: a rename whose",
      "  destination contains ` -> ` is split at the wrong arrow (`\"src/he said \\\"hi\\\" -> moved.txt\"`",
      "  becomes `moved.txt`), and an ordinary path that merely contains ` -> ` is treated as a",
      "  rename (`src/weird -> untracked.txt` becomes `untracked.txt`).",
      "",
    );
  }
  if (failed.length > 0) {
    lines.push(
      "## All failed checks",
      "",
      ...failed.map((entry) => `- **${entry.name}** (${entry.category}) — ${entry.detail}`),
      "",
    );
  }

  lines.push(
    "## Session",
    "",
    "| Field | Value |",
    "| --- | --- |",
    `| Page | ${measurements.url} |`,
    `| Started | ${measurements.startedAt} |`,
    `| Browser | ${measurements.browser} |`,
    `| Chromium profile | \`${measurements.profile}\` (persistent, so the guest's data disk keeps apt's work) |`,
    `| crossOriginIsolated | ${String(measurements.guest?.crossOriginIsolated ?? false)} |`,
    `| Boot to Ready | ${String(measurements.guest?.bootMs ?? 0)} ms |`,
    `| Guest status | ${measurements.guest?.status ?? "(never booted)"} on ${measurements.guest?.distro ?? "?"}, ${String(measurements.guest?.cpus ?? "?")} CPUs, ${String(measurements.guest?.memoryMiB ?? "?")} MiB |`,
    `| Guest boot error | ${measurements.guest?.error ?? "(none)"} |`,
    `| git | ${measurements.git?.version ?? "(never answered)"}${measurements.git?.installedByThisRun === true ? ` — installed by this run with \`apt-get\` in ${String(Math.round((measurements.git.installMs ?? 0) / 1000))} s` : " — already in the guest"} |`,
    "",
  );

  if (measurements.fixture !== null) {
    const f = measurements.fixture;
    lines.push(
      "## The repository this run built, inside the guest",
      "",
      "| Field | Value |",
      "| --- | --- |",
      `| Parent repository | \`${f.repo}\` |`,
      `| Worktree (\`git worktree add\`) | \`${f.worktree}\` |`,
      `| Branch | \`${f.branch}\` |`,
      `| Base commit (what the worktree was cut from) | \`${f.baseCommit}\` |`,
      `| Branch tip | \`${f.branchTip}\` (${String(f.parentsOfBranchTip)} commits from the root) |`,
      `| Parent \`HEAD\` after the branch was cut | \`${f.parentHead}\` |`,
      `| Branch the HOST allocated for the probe's task | \`${f.hostBranch ?? "(none)"}\` |`,
      "",
      "Files in the base commit, and why each name is here:",
      "",
      "| Path | Why |",
      "| --- | --- |",
      ...BASE_FILES.map((file) => `| \`${JSON.stringify(file.path).slice(1, -1)}\` | ${file.why} |`),
      "",
      `Committed renames on the branch (what \`git diff --name-only <base> <branch>\` must see): ${COMMITTED_RENAMES.map((rename) => `\`${rename.from}\` → \`${rename.to}\``).join(", ")}`,
      "",
      `Left uncommitted in the worktree: staged rename \`${STAGED_RENAME.from}\` → \`${STAGED_RENAME.to}\` (note the \` -> \` in the destination), modified \`${MODIFIED}\`, deleted \`${DELETED}\`, untracked \`${UNTRACKED}\`.`,
      "",
      "The parent's `HEAD` advanced **after** the branch was cut, which is the exact case",
      "`environmentIntegrationProbe` exists to report: the branch is behind the foreground.",
      "",
    );
  }

  lines.push("## The commands, run in the real guest", "");
  for (const command of measurements.commands) {
    lines.push(
      `### \`git ${command.argv.join(" ")}\``,
      "",
      `Run by **${command.ranBy}**, in \`${command.cwd}\`, exit **${String(command.code)}**.`,
      "",
      "stdout, exactly as the port returned it (JSON so whitespace and quotes are visible):",
      "",
      codeBlock(JSON.stringify(command.stdout)),
      "",
    );
    if (command.stderr.trim().length > 0) {
      lines.push("stderr:", "", codeBlock(command.stderr), "");
    }
  }

  lines.push(
    "## The module's own parsers, against that real output",
    "",
    "Each parser below is the exported function, called with the stdout printed in the previous",
    "section. The comparison column is an independent reading of the same fact: `git ... -z` where",
    "such a form exists (NUL-separated, so git never quotes a path), and git's own line format",
    "otherwise.",
    "",
  );
  for (const parser of measurements.parsers) {
    const missing = missingFrom(parser.parsed, parser.oracle);
    const extra = missingFrom(parser.oracle, parser.parsed);
    const verdict =
      parser.parser === "parsePorcelainChanges"
        ? sameSet(parser.parsed, EXPECTED_PORCELAIN)
          ? "PASS"
          : "FAIL"
        : sameSet(parser.parsed, parser.oracle)
          ? "PASS"
          : "FAIL";
    lines.push(
      `### \`${parser.parser}\` on \`${parser.command}\` — **${verdict}**`,
      "",
      "| | Paths |",
      "| --- | --- |",
      `| Raw input | \`${JSON.stringify(parser.raw).replace(/\|/g, "\\|")}\` |`,
      `| \`${parser.parser}\` returned | ${describeSet(parser.parsed).replace(/\|/g, "\\|")} |`,
      `| Independent reading (${parser.oracleKind}) | ${describeSet(parser.oracle).replace(/\|/g, "\\|")} |`,
      `| Missing from the parser's answer | ${describeSet(missing).replace(/\|/g, "\\|")} |`,
      `| Extra in the parser's answer | ${describeSet(extra).replace(/\|/g, "\\|")} |`,
      "",
    );
  }

  lines.push(
    "## Raw NUL-separated reads (the oracle itself)",
    "",
    "Printed so this report can be checked without re-running it. `\\u0000` is git's `-z` separator.",
    "",
    "| Read | Raw stdout |",
    "| --- | --- |",
    ...Object.entries(measurements.nulReads).map(
      ([name, raw]) => `| \`${name}\` | \`${JSON.stringify(raw).replace(/\|/g, "\\|")}\` |`,
    ),
    "",
  );

  lines.push("## `environmentIntegrationProbe` returned", "");
  const probe = measurements.probeFacts;
  if (probe !== null && typeof probe === "object" && typeof (probe as { error?: string }).error === "string") {
    lines.push("It failed:", "", codeBlock(String((probe as { error: string }).error)), "");
  } else {
    const facts = probe as {
      headCommit?: string;
      ancestorsOfHead?: string[];
      candidates?: unknown;
      generatedPaths?: string[];
    } | null;
    lines.push(
      codeBlock(JSON.stringify(facts, null, 2), 2000),
      "",
      `\`headCommit\` is the parent's \`HEAD\` (\`${facts?.headCommit ?? "absent"}\`), \`ancestorsOfHead\` has ${String(facts?.ancestorsOfHead?.length ?? 0)} entries all matching \`/^[0-9a-f]{40}$/\`: **${String((facts?.ancestorsOfHead ?? []).every((hash) => /^[0-9a-f]{40}$/.test(hash)))}**.`,
      "",
    );
  }

  lines.push("## `collectGitFacts` returned", "", codeBlock(JSON.stringify(measurements.collectGitFacts, null, 2), 2500), "");

  if (measurements.crlf !== null) {
    lines.push(
      "## CRLF, hand-made (not from this git)",
      "",
      "git for Linux writes `\\n`, so this input is constructed and labelled: it pins the claim",
      "`parsePorcelainChanges`' `replace(/\\r$/, \"\")` makes, rather than measuring git.",
      "",
      codeBlock(`input:  ${JSON.stringify(measurements.crlf.input)}\noutput: ${JSON.stringify(measurements.crlf.parsed)}`),
      "",
    );
  }

  lines.push("## Every check", "", "| Group | Check | Result | Detail |", "| --- | --- | --- | --- |");
  for (const entry of checks) {
    lines.push(
      `| ${entry.category} | ${entry.name.replace(/\|/g, "\\|")} | ${entry.ok ? "PASS" : "FAIL"} | ${entry.detail.replace(/\|/g, "\\|").slice(0, 500)} |`,
    );
  }
  lines.push("");

  lines.push(
    "## What this does not prove",
    "",
    "- **That a fresh guest can run these functions at all.** The image ships no `git` binary",
    "  (`docs/evidence/guest-git.md`, measured again here before installing). This run installs one",
    "  with `apt-get` and takes minutes over the Wisp proxy; the claim proved is \"the guest's git,",
    "  once present, makes these functions work\", not \"a guest has git\". Whether to bake git into",
    "  the image or install it lazily is a product decision this probe does not make.",
    "- **That the whole subagent runner works.** No model was called. `environmentGitPort`,",
    "  `collectGitFacts` and `environmentIntegrationProbe` were exercised directly against a real",
    "  worktree, and the host only as the source of `tree()`/`branches()`/`baseCommitOf`. Nothing",
    "  here proves `runAgentLoop`, the narrowed tool set, or a real subagent's diff.",
    "- **`resolveCommit` itself.** It is not exported; the command it builds was run through the",
    "  module's port and asserted to resolve, but the function's own null/empty handling was not",
    "  reached.",
    "- **`git diff --name-only` rename semantics as a *product* question.** With rename detection on",
    "  (git's default) a renamed file appears once, as its destination. Whether `collectGitFacts`",
    "  should report a branch's renames as destinations, as both paths, or as `R` records is a",
    "  decision, not a measurement; this report only records what git actually printed.",
    "- **`.git` surviving a page reload mid-run.** The guest's root lives on a persisted data disk,",
    "  but a fresh browser profile gets a fresh disk (measured: a new profile found no git). This run",
    "  reused one profile deliberately; a reload during an agent run was not measured.",
    "- **Non-UTF-8 filenames.** Every name here is valid UTF-8. git's `core.quotepath` octal escapes",
    "  for a genuinely invalid byte sequence (e.g. latin-1 `\\xE9`) decode to lone surrogates and were",
    "  not tested.",
    "- **A CRLF repository.** git for Linux writes `\\n`; the CRLF check uses hand-made input.",
    "- **Whether a fix to these parsers would be enough.** This probe measured the parsers as they",
    "  are. It did not test a replacement, and it did not exhaust git's quoting grammar: a leading or",
    "  trailing space, a tab, a quote, a non-ASCII byte and an embedded ` -> ` are covered, but a",
    "  newline in a filename, a backslash, and a genuinely non-UTF-8 byte are not.",
    "",
    "## Reproducing",
    "",
    "```sh",
    "# A dev server for THIS worktree. A plain `vite` in a worktree 403s unkernel.wasm and the guest",
    "# never boots, so the server needs server.fs widened — see .sxh-worktrees/*/vite.worktree.config.ts.",
    "../../.tooling/node/bin/node ../../node_modules/vite/bin/vite.js \\",
    "  --config vite.worktree.config.ts --port 5292 --strictPort",
    "",
    "bun scripts/prd09-git-guest-probe.ts --url http://127.0.0.1:5292",
    "```",
    "",
    "The guest's `git` is installed by the run itself when it is missing. A persistent Chromium",
    "profile (`--profile-dir`) keeps apt's work between runs; without one, every run pays ~11 minutes.",
    "",
  );

  return lines.join("\n");
}

/* ================================================================================================
 * Main
 * ============================================================================================== */

async function main(): Promise<void> {
  mkdirSync(join(root, "docs", "evidence"), { recursive: true });

  const measurements: Measurements = {
    url: baseUrl,
    startedAt: new Date().toISOString(),
    profile: profileDir,
    browser: "unknown",
    guest: null,
    git: null,
    fixture: null,
    commands: [],
    parsers: [],
    nulReads: {},
    collectGitFacts: null,
    probeFacts: null,
    crlf: null,
  };

  let failure: string | null = null;
  let exitCode = 1;
  let context: BrowserContext | null = null;

  try {
    const reachable = await fetch(baseUrl, { signal: AbortSignal.timeout(5_000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (!reachable) throw new Error(`no dev server answered on ${baseUrl}; start one and pass --url`);

    context = await chromium.launchPersistentContext(profileDir, {
      executablePath: findChromium(),
      headless: true,
    });
    const browser: Browser | null = context.browser();
    measurements.browser = browser === null ? "chromium (persistent context)" : `Chromium ${browser.version()}`;
    const page = context.pages()[0] ?? (await context.newPage());
    page.on("pageerror", (error) => console.error(`[probe] page error: ${error.message.split("\n")[0] ?? ""}`));

    // Boot first, and say so, before any conclusion about git.
    measurements.guest = await bootGuest(page, BOOT_TIMEOUT_MS);
    console.log(`[probe] guest ready: ${JSON.stringify(measurements.guest)}`);

    measurements.git = await ensureGit(page, GIT_INSTALL_TIMEOUT_MS);

    const fixture = await buildAndMeasure(page);
    if (!fixture.ok) {
      throw new Error(
        `the fixture could not be built in the guest: ${fixture.error ?? "(no reason)"}\n$(the setup transcript is in the report)`,
      );
    }
    measurements.fixture = {
      repo: fixture.repo ?? "",
      worktree: fixture.worktree ?? "",
      branch: fixture.branch ?? "",
      baseCommit: fixture.baseCommit ?? "",
      branchTip: fixture.branchTip ?? "",
      parentHead: fixture.parentHead ?? "",
      parentsOfBranchTip: fixture.parentsOfBranchTip ?? 0,
      hostBranch: fixture.hostBranch ?? null,
    };
    measurements.commands = fixture.commands ?? [];
    measurements.parsers = fixture.parsers ?? [];
    measurements.nulReads = fixture.nulReads ?? {};
    measurements.collectGitFacts = fixture.collectGitFacts ?? null;
    measurements.probeFacts = fixture.probeFacts ?? null;

    // The CRLF case, through the same exported parser instance the page imported.
    const crlfInput = " M docs/ lead.txt\r\n?? src/untracked file.txt\r\n";
    measurements.crlf = {
      input: crlfInput,
      parsed: await page.evaluate(async (input: string) => {
        const runnerUrl = "/src/agent/subagent-runner.ts";
        const runner = (await import(/* @vite-ignore */ runnerUrl)) as {
          parsePorcelainChanges(stdout: string): string[];
        };
        return runner.parsePorcelainChanges(input);
      }, crlfInput),
    };

    // Print the raw transcript before judging anything: a reader must see what git said.
    for (const command of measurements.commands) {
      console.log(`[probe] git ${command.argv.join(" ")}  (${command.ranBy}, ${command.cwd})  exit ${String(command.code)}`);
      console.log(`[probe]   stdout ${JSON.stringify(command.stdout)}`);
      if (command.stderr.trim().length > 0) console.log(`[probe]   stderr ${JSON.stringify(command.stderr)}`);
    }
    for (const parser of measurements.parsers) {
      console.log(`[probe] ${parser.parser}(${JSON.stringify(parser.raw)})`);
      console.log(`[probe]   returned ${JSON.stringify(parser.parsed)}  |  oracle ${JSON.stringify(parser.oracle)}`);
    }

    runChecks(measurements);
    exitCode = checks.every((entry) => entry.ok) ? 0 : 1;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    // Nothing about git was measured when the guest could not be reached.
    exitCode = /did not boot|not cross-origin isolated|no dev server|no git and installing/i.test(failure) ? 2 : 1;
    console.error(`[probe] FAILED: ${failure}`);
  } finally {
    await context?.close().catch(() => undefined);
  }

  writeFileSync(evidencePath, render(measurements, failure, exitCode), "utf8");
  for (const entry of checks) {
    console.log(`[probe] ${entry.ok ? "PASS" : "FAIL"} [${entry.category}] ${entry.name} — ${entry.detail}`);
  }
  console.log(`[probe] evidence: ${evidencePath}`);

  if (exitCode !== 0) console.error(`[probe] exit ${String(exitCode)}${failure === null ? "" : `: ${failure}`}`);
  process.exitCode = exitCode;
}

await main();
