/**
 * Is `git` actually available inside the guest? (PRD 09 §8 prerequisite.)
 *
 * ## Why this exists
 *
 * Three sessions — including mine — recorded PRD 09 §8 (Git worktree isolation) as blocked because
 * "the guest has no git". `docs/prd-queue-status.md` even says the prerequisite is *unverified*, which
 * is an admission that nobody looked. This looks.
 *
 * It matters because the answer changes the work: if git is present, §8 is ordinary implementation; if
 * it is absent, §8 needs a package installed first, which is a different task with a different owner.
 *
 * **This probe answers only "is a git binary in the image".** It answers NO, and that is why it returns 1.
 * It must NOT be read as "git cannot be used in the guest" — see the correction at the end of
 * `docs/evidence/guest-git.md`: the real app's guest is online and `probe-git-install-progress.mjs`
 * installs git at runtime in about five minutes. An absence of a binary is not an absence of a capability,
 * and this file's exit code means only the narrow thing it measured.
 *
 * ## What it checks
 *
 * 1. Is there a `git` binary on PATH? (`command -v git`, and the `--version` string.)
 * 2. Can git actually *work* in the guest's filesystem — `init`, `add`, `commit`? A binary that exists
 *    but cannot write `.git` (read-only mounts, no `TMPDIR`) is not usable.
 * 3. Is `/workspace` a repository already? (If so, worktrees are one command away.)
 *
 * Exits 0 if git is usable, 1 if it is absent or unusable, 2 if the guest could not be booted (i.e.
 * this measured nothing and must not be read as an answer either way).
 *
 * Run: `./.tooling/node/bin/node scripts/probe-guest-git.mjs`
 * Needs the Debian image in `public/distros/` and Node >= 24 (JSPI).
 */

const image = new URL("../public/distros/debian.erofs", import.meta.url).pathname;

let createKernel;
let directBackend;
let MemoryFs;
try {
  ({ createKernel, directBackend, MemoryFs } = await import("unkernel/node"));
} catch (error) {
  console.error(`BLOCKED: could not load unkernel/node — ${String(error)}`);
  process.exit(2);
}

let kernel;
try {
  kernel = await createKernel({
    distro: image,
    network: "direct",
    workspaceFs: new MemoryFs(),
    memoryMiB: 1024,
  });
} catch (error) {
  console.error(`BLOCKED: could not boot the guest — ${String(error)}`);
  console.error("(Is public/distros/debian.erofs present? `bun run fetch:distros`.)");
  process.exit(2);
}

/**
 * Run a command on the guest, returning stdout+stderr together and the end event.
 *
 * The stream shape here is the one `src/env/unkernel-environment.ts` uses: `process.stdout` and
 * `process.stderr` are Web `ReadableStream`s, not Node EventEmitters. My first attempt guessed
 * `proc.on("stdout")` and crashed — worth keeping in mind, because a probe that throws looks a lot like
 * a probe that passed when its exit code is read through a pipe.
 */
async function run(args) {
  const process = await kernel.spawn("/bin/sh", args, { pty: false });
  const decoder = new TextDecoder();
  const read = async (stream) => {
    if (stream === undefined || stream === null) return "";
    const chunks = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) chunks.push(decoder.decode(value, { stream: true }));
    }
    return chunks.join("");
  };
  const [stdout, stderr] = await Promise.all([read(process.stdout), read(process.stderr)]);
  // `ended` is a Promise<KernelEndEvent>, not a promise of an exit code; the code is a field on it.
  const end = await process.ended;
  const output = `${stdout}${stderr}`.trim();
  // `KernelEndEvent` is a union: only the `exit` variant carries a code, and a `closed`/`lost` process
  // has none. Reporting "0" for those would be inventing a success, so they are reported as unknown and
  // the probe relies on the `echo EXIT=$?` markers rather than on the transport's exit status.
  const code = end?.type === "exit" ? end.code : null;
  return { output, code };
}

const findings = {};

// 1. Is the binary on PATH?
findings.whichGit = await run(["-lc", "command -v git || echo MISSING"]);
findings.gitVersion = await run(["-lc", "git --version 2>&1 || true"]);

// 2. Can it actually work? A binary that cannot write a repository is not a usable prerequisite.
findings.canInit = await run(["-lc", "cd /tmp && rm -rf gprobe && mkdir gprobe && cd gprobe && git init -q 2>&1; echo EXIT=$?"]);
findings.canCommit = await run([
  "-lc",
  "cd /tmp/gprobe 2>/dev/null || exit 9; git config user.email p@e.x; git config user.name P; " +
    "echo hi > a.txt; git add a.txt 2>&1; git commit -qm probe 2>&1; echo EXIT=$?",
]);
findings.canWorktree = await run([
  "-lc",
  "cd /tmp/gprobe 2>/dev/null || exit 9; " +
    "git worktree add -q /tmp/gprobe-wt -b probe-branch 2>&1; echo EXIT=$?; " +
    "ls /tmp/gprobe-wt 2>&1 | head -3",
]);

// 3. Is the workspace already a repository?
findings.workspaceIsRepo = await run(["-lc", "cd /workspace 2>/dev/null && git rev-parse --show-toplevel 2>&1; echo EXIT=$?"]);

// 4. What does the image actually carry? (Explains *why*, rather than just reporting absence.)
findings.distro = await run(["-lc", "cat /etc/os-release 2>/dev/null | head -2"]);

console.log(JSON.stringify(findings, null, 2));

const present = !findings.whichGit.output.includes("MISSING") && findings.whichGit.code === 0;
const initOk = findings.canInit.output.includes("EXIT=0");
const commitOk = findings.canCommit.output.includes("EXIT=0");
const worktreeOk = findings.canWorktree.output.includes("EXIT=0");
const usable = present && initOk && commitOk && worktreeOk;

console.log("");
console.log(
  present
    ? `git IS present (${findings.gitVersion.output})`
    : "git is ABSENT from the image — PRD 09 §8 needs it installed into the distro first",
);
console.log(
  `init=${String(initOk)} commit=${String(commitOk)} worktree=${String(worktreeOk)} => ${usable ? "USABLE" : "NOT USABLE"}`,
);
console.log(
  findings.workspaceIsRepo.output.startsWith("EXIT=0") && !findings.workspaceIsRepo.output.includes("not a git repository")
    ? "/workspace is already a repository."
    : "/workspace is NOT a repository.",
);

await kernel.poweroff?.().catch(() => undefined);
process.exit(usable ? 0 : 1);
