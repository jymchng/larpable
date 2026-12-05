/**
 * The adapter is only trustworthy if it is driven, so these tests run
 * `UnkernelEnvironment` through a fake kernel that records every call.
 *
 * No WebAssembly, no timers beyond the ones under test, and no network: if one of
 * these fails, the adapter is wrong — not the VM, not the browser, not the machine.
 */

import { describe, expect, it } from "vitest";

import { OSC7_PROMPT_COMMAND, POSIX_SAFE_PROMPT } from "@/env/shell";

import {
  BusyError,
  EnvironmentError,
  ExecutionCancelledError,
  ExecutionTimeoutError,
  FileNotFoundError,
  NotReadyError,
  OutsideWorkspaceError,
} from "@/env/environment-errors";
import type {
  ExecutionResult,
  InitializeStage,
  OutputChunk,
} from "@/env/execution";
import { FakeEnvironment } from "@/env/fake-environment";
import { resolveWorkspacePath } from "@/env/paths";
import { UnkernelEnvironment } from "@/env/unkernel-environment";
import type {
  KernelBootRequest,
  KernelEndEvent,
  KernelLike,
  KernelProcessLike,
  KernelPtyLike,
  KernelPtyOptions,
  KernelSpawnOptions,
} from "@/env/unkernel-kernel";
import { MemoryWorkspace } from "@/env/workspace-fs";

interface ProcessPlan {
  stdout?: string;
  stderr?: string;
  end?: KernelEndEvent;
  /** Never closes or ends until killed: the timeout/cancellation case. */
  hang?: boolean;
  /** Split stdout into chunks of this many bytes, to test streaming decode. */
  chunkBytes?: number;
}

class FakeProcess implements KernelProcessLike {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly ended: Promise<KernelEndEvent>;
  readonly kills: string[] = [];

  #closeStdout: (() => void) | null = null;
  #closeStderr: (() => void) | null = null;
  #resolveEnd: ((end: KernelEndEvent) => void) | null = null;

  constructor(plan: ProcessPlan) {
    const encoder = new TextEncoder();

    this.stdout = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#closeStdout = () => controller.close();
        const bytes = encoder.encode(plan.stdout ?? "");
        const size = plan.chunkBytes ?? Math.max(bytes.byteLength, 1);
        for (let offset = 0; offset < bytes.byteLength; offset += size) {
          controller.enqueue(bytes.slice(offset, offset + size));
        }
        // A hanging program has printed what it printed and then stayed alive, so the
        // stream is left open rather than empty.
        if (!plan.hang) controller.close();
      },
    });

    this.stderr = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#closeStderr = () => controller.close();
        if (plan.stderr) controller.enqueue(encoder.encode(plan.stderr));
        if (!plan.hang) controller.close();
      },
    });

    this.ended = new Promise<KernelEndEvent>((resolve) => {
      this.#resolveEnd = resolve;
      if (!plan.hang) resolve(plan.end ?? { type: "exit", code: 0 });
    });
  }

  kill(signal?: string): void {
    this.kills.push(signal ?? "SIGTERM");
    this.#closeStdout?.();
    this.#closeStderr?.();
    this.#resolveEnd?.({ type: "signal", signal: 9 });
  }

  async close(): Promise<void> {
    this.#closeStdout?.();
    this.#closeStderr?.();
  }
}

class FakeKernel implements KernelLike {
  readonly boots: KernelBootRequest[] = [];
  readonly spawned: Array<{
    file: string;
    args: readonly string[];
    opts: KernelSpawnOptions & { pty: false };
  }> = [];
  readonly processes: FakeProcess[] = [];
  readonly ptys: FakePty[] = [];
  /** Every pty spawn the adapter asked for, successful or not. */
  readonly ptyAttempts: Array<{ file: string; args: readonly string[] }> = [];
  /** Return an error to make that program unspawnable, e.g. a bash that will not exec. */
  ptySpawnFailure: ((file: string) => Error | null) | null = null;
  readonly kills: string[] = [];
  stopped = false;
  memoryMiB = 1024;

  readonly exited: Promise<unknown>;
  #resolveExit: ((value: unknown) => void) | null = null;

  constructor(private readonly respond: (file: string, args: readonly string[]) => ProcessPlan) {
    this.exited = new Promise((resolve) => {
      this.#resolveExit = resolve;
    });
  }

  spawn(
    file: string,
    args: readonly string[] | undefined,
    opts: KernelSpawnOptions & { pty: false },
  ): Promise<KernelProcessLike>;
  spawn(
    file: string,
    args: readonly string[] | undefined,
    opts: KernelPtyOptions,
  ): Promise<KernelPtyLike>;
  async spawn(
    file: string,
    args: readonly string[] | undefined,
    opts: KernelSpawnOptions & { pty?: boolean },
  ): Promise<KernelProcessLike | KernelPtyLike> {
    const argv = args ?? [];
    if (opts.pty) {
      // Every pty attempt is recorded, including one that fails: a fallback chain can
      // only be asserted if the failed attempt left a trace.
      this.ptyAttempts.push({ file, args: argv });
      const failure = this.ptySpawnFailure?.(file);
      if (failure) throw failure;
      const pty = new FakePty({ file, args: argv, opts: opts as KernelPtyOptions });
      this.ptys.push(pty);
      return pty;
    }
    this.spawned.push({ file, args: argv, opts: opts as KernelSpawnOptions & { pty: false } });
    const process = new FakeProcess(this.respond(file, argv));
    const originalKill = process.kill.bind(process);
    process.kill = (signal?: string) => {
      this.kills.push(signal ?? "SIGTERM");
      originalKill(signal);
    };
    // `poweroff` really does halt the guest, so the fake kernel exits with it: that is
    // what makes `shutdown()` a clean halt instead of a timeout.
    if (argv.join(" ").includes("poweroff")) {
      this.#resolveExit?.({ code: 0, reason: "poweroff", kind: "exit" });
    }
    this.processes.push(process);
    return process;
  }

  async stop(): Promise<unknown> {
    this.stopped = true;
    this.#resolveExit?.({ code: 0, reason: "stopped", kind: "stopped" });
    return { code: 0, reason: "stopped", kind: "stopped" };
  }
}

/** A kernel that answers the boot probes and nothing else. */
function bootableKernel(options: { bash?: string | null } = {}): FakeKernel {
  // The boot probe answers two things at once; `bash` here is what `command -v bash`
  // said, exactly as the real probe reports it. Debian has bash, so that is the default.
  const bash = options.bash === null ? "none" : (options.bash ?? "/usr/bin/bash");
  return new FakeKernel((file, args) => {
    const command = args.join(" ");
    if (command.includes("larpable-ok")) {
      return { stdout: `larpable-ok ${bash}`, end: { type: "exit", code: 0 } };
    }
    if (command.includes("command -v")) {
      return { stdout: "/usr/lib/kw/bin/node\n", end: { type: "exit", code: 0 } };
    }
    if (command.includes("poweroff")) return { end: { type: "exit", code: 0 } };
    return { stdout: "ok\n", end: { type: "exit", code: 0 } };
  });
}

/** A pty the adapter can open: it records what it was asked for and what was typed. */
class FakePty implements KernelPtyLike {
  readonly pid = 4_242;
  readonly output: ReadableStream<Uint8Array>;
  readonly ended: Promise<KernelEndEvent>;
  readonly writes: string[] = [];
  readonly resizes: Array<{ cols: number; rows: number }> = [];
  readonly signals: string[] = [];
  closed = false;
  readonly plan: { file: string; args: readonly string[]; opts: KernelPtyOptions };

  #controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  #resolveEnd: ((end: KernelEndEvent) => void) | null = null;
  #settled = false;

  constructor(plan: { file: string; args: readonly string[]; opts: KernelPtyOptions }) {
    this.plan = plan;
    this.output = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#controller = controller;
        controller.enqueue(new TextEncoder().encode(`${plan.opts.cwd ?? "~"}$ `));
      },
    });
    this.ended = new Promise<KernelEndEvent>((resolve) => {
      this.#resolveEnd = resolve;
    });
  }

  async write(data: Uint8Array | string): Promise<void> {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    this.writes.push(text);
    if (text.includes("\u0004")) this.kill("SIGHUP");
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows });
  }

  kill(signal = "SIGHUP"): void {
    this.signals.push(signal);
    this.#settle({ type: "signal", signal: 1 });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.#settle({ type: "closed" });
  }

  #settle(end: KernelEndEvent): void {
    if (this.#settled) return;
    this.#settled = true;
    try {
      this.#controller?.close();
    } catch {
      // The reader cancelled first.
    }
    this.#resolveEnd?.(end);
  }
}

function environment(
  kernel: FakeKernel,
  overrides: Partial<ConstructorParameters<typeof UnkernelEnvironment>[0]> = {},
): UnkernelEnvironment {
  return new UnkernelEnvironment({
    distro: "/distros/debian.erofs",
    kernelFactory: async (request) => {
      kernel.boots.push(request);
      return kernel;
    },
    workspaceFs: new MemoryWorkspace(),
    commandTimeoutMs: 5_000,
    // These tests sequence guest commands and assert "the last spawn was mine", which a background
    // `apt-get` would race. Git acquisition is covered by its own tests (`git-provision.test.ts`,
    // `git-boot-acquisition.test.ts`) and by the one boot test below that deliberately leaves it on.
    acquireGit: false,
    ...overrides,
  });
}

describe("UnkernelEnvironment initialisation", () => {
  it("walks PRD §5.3 in order and ends ready", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    const statuses: string[] = [];
    const stages: InitializeStage[] = [];
    env.onStatus((snapshot) => statuses.push(snapshot.status));

    await env.initialize({ onStage: (stage) => stages.push(stage) });

    expect(statuses).toEqual(["initializing", "booting", "ready"]);
    expect(stages).toEqual(["boot", "filesystem", "shell", "runtime"]);
    expect(env.status()).toBe("ready");

    // The workspace is mounted at boot, not later: one 9p mount serves every call.
    const mount = kernel.boots[0]?.mounts["/workspace"];
    expect(mount).toBeInstanceOf(MemoryWorkspace);
    expect(kernel.spawned[0]?.opts.pty).toBe(false);
    expect(kernel.spawned[0]?.opts.cwd).toBe("/workspace");
  });

  it("starts acquiring git at boot by default, and announces it", async () => {
    // The acquisition is ~5 minutes on a cold disk (src/env/git-provision.ts), so awaiting it would
    // make every first boot five minutes slower. What must be true is that it *starts*, without
    // being asked: a boot that did nothing would leave `spawn_subagent` with no git until something
    // else happened to need it.
    //
    // Built without the helper so `acquireGit` is genuinely absent — the default is the thing under
    // test. A mutation that turned the default off survived an earlier version of this test because
    // it passed `acquireGit: true` explicitly, which proved nothing about the app's own boot.
    const kernel = bootableKernel();
    const details: string[] = [];
    const env = new UnkernelEnvironment({
      distro: "/distros/debian.erofs",
      kernelFactory: async (request) => {
        kernel.boots.push(request);
        return kernel;
      },
      workspaceFs: new MemoryWorkspace(),
      commandTimeoutMs: 5_000,
    });

    await env.initialize({ onStage: (_stage, detail) => details.push(detail) });

    // `ready` is reached with git still being checked: the install is backgrounded on purpose.
    expect(env.status()).toBe("ready");
    const git = env.gitSnapshot();
    expect(git).not.toBeNull();
    expect(["checking", "installing", "present", "absent"]).toContain(git?.state);

    // And the boot says what it is doing, so the UI can show the five minutes.
    expect(details).toContain("Checking for git");

    // `ensureGit()` is the awaited form; on this fake kernel the probe answers, so it settles.
    await expect(env.ensureGit()).resolves.toMatchObject({ available: expect.any(Boolean) });
  });

  it("does not touch git at all when the caller opts out", async () => {
    // The opt-out exists so tests can sequence guest commands without a background apt racing them.
    const kernel = bootableKernel();
    const env = environment(kernel);
    const details: string[] = [];

    await env.initialize({ onStage: (_stage, detail) => details.push(detail) });

    expect(env.gitSnapshot()).toBeNull();
    expect(details).not.toContain("Checking for git");
    // And asking for it anyway is refused rather than silently starting an install mid-sequence.
    await expect(env.ensureGit()).rejects.toThrow(/no git to acquire/);
  });

  it("reports the facts it measured and nothing it did not", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel, { memoryMiB: 512 });
    await env.initialize();

    const snapshot = env.snapshot();
    expect(snapshot.distro).toBe("debian");
    expect(snapshot.runtime).toBe("node (guest shim)");
    expect(snapshot.memoryMiB).toBe(1024); // the kernel's measurement wins over the request
    expect(snapshot.cpus).toBeNull();
    expect(snapshot.error).toBeNull();
  });

  it("ends in error, keeps the message, and still shuts down", async () => {
    const env = environment(bootableKernel(), {
      kernelFactory: async () => {
        throw new Error("no JSPI");
      },
    });
    const statuses: string[] = [];
    env.onStatus((snapshot) => statuses.push(snapshot.status));

    await expect(env.initialize()).rejects.toThrow(/no JSPI/);
    expect(statuses).toEqual(["initializing", "booting", "error"]);
    expect(env.status()).toBe("error");
    expect(env.snapshot().error).toBe("no JSPI");

    await env.shutdown();
    expect(env.status()).toBe("stopped");
  });

  it("refuses a second initialize while one is running", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    const first = env.initialize();
    await expect(env.initialize()).rejects.toBeInstanceOf(BusyError);
    await first;
  });

  it("fails when the guest shell cannot run", async () => {
    const kernel = new FakeKernel(() => ({ end: { type: "exit", code: 127 } }));
    const env = environment(kernel);

    await expect(env.initialize()).rejects.toThrow(/guest shell did not run/);
    expect(env.status()).toBe("error");
  });
});

describe("ready-gating", () => {
  it("rejects commands before ready without touching the kernel", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);

    await expect(env.execute("npm run build")).rejects.toBeInstanceOf(NotReadyError);
    await expect(env.readFile("/workspace/package.json")).rejects.toBeInstanceOf(NotReadyError);
    expect(kernel.boots).toHaveLength(0);
    expect(kernel.spawned).toHaveLength(0);
    expect(env.status()).toBe("idle");
  });

  it("rejects commands after shutdown", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();
    await env.shutdown();

    await expect(env.execute("uname -a")).rejects.toBeInstanceOf(NotReadyError);
    expect(env.status()).toBe("stopped");
  });
});

describe("execute", () => {
  it("returns a non-zero exit instead of throwing, with both streams captured", async () => {
    const kernel = new FakeKernel((file, args) => {
      if (args.join(" ").includes("larpable-ok")) return { stdout: "larpable-ok" };
      if (args.join(" ").includes("command -v")) return { stdout: "/usr/lib/kw/bin/node\n" };
      return {
        stdout: "vite build\n",
        stderr: "error TS2322: Type 'string' is not assignable\n",
        end: { type: "exit", code: 2 },
      };
    });
    const env = environment(kernel);
    await env.initialize();

    const result = await env.execute("npm run build");
    expect(result.exitCode).toBe(2);
    expect(result.signal).toBeNull();
    expect(result.stdout).toContain("vite build");
    expect(result.stderr).toContain("error TS2322");
    expect(result.argv).toEqual(["/bin/sh", "-lc", "npm run build"]);
  });

  it("streams output in order and decodes characters split across chunks", async () => {
    const kernel = new FakeKernel((file, args) => {
      const command = args.join(" ");
      if (command.includes("larpable-ok")) return { stdout: "larpable-ok" };
      if (command.includes("command -v")) return { stdout: "" };
      // "héllo 🚀" is 11 bytes; 2-byte chunks cut both the é and the emoji in half.
      return {
        stdout: "héllo 🚀\n",
        stderr: "warn\n",
        chunkBytes: 2,
        end: { type: "exit", code: 0 },
      };
    });
    const env = environment(kernel);
    await env.initialize();

    const chunks: OutputChunk[] = [];
    const result = await env.execute("echo test", { onOutput: (chunk) => chunks.push(chunk) });

    expect(result.stdout).toBe("héllo 🚀\n");
    expect(chunks.filter((chunk) => chunk.stream === "stdout").map((chunk) => chunk.text).join("")).toBe(
      "héllo 🚀\n",
    );
    expect(chunks.some((chunk) => chunk.stream === "stderr" && chunk.text === "warn\n")).toBe(true);
  });

  it("kills the program and reports the partial output on timeout", async () => {
    const kernel = new FakeKernel((file, args) => {
      const command = args.join(" ");
      if (command.includes("larpable-ok")) return { stdout: "larpable-ok" };
      if (command.includes("command -v")) return { stdout: "" };
      return { stdout: "starting install\n", hang: true };
    });
    const env = environment(kernel);
    await env.initialize();

    const failure = await env.execute("npm install", { timeoutMs: 20 }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ExecutionTimeoutError);
    const timeout = failure as ExecutionTimeoutError;
    expect(timeout.timeoutMs).toBe(20);
    expect(timeout.result.stdout).toBe("starting install\n");
    expect(kernel.kills).toContain("SIGKILL");
  });

  it("kills the program and reports cancellation", async () => {
    const kernel = new FakeKernel((file, args) => {
      const command = args.join(" ");
      if (command.includes("larpable-ok")) return { stdout: "larpable-ok" };
      if (command.includes("command -v")) return { stdout: "" };
      return { stdout: "building…\n", hang: true };
    });
    const env = environment(kernel);
    await env.initialize();

    const controller = new AbortController();
    const pending = env.execute("npm run build", { signal: controller.signal });
    controller.abort();

    const failure = await pending.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ExecutionCancelledError);
    expect((failure as ExecutionCancelledError).result.stdout).toBe("building…\n");
    expect(kernel.kills).toContain("SIGKILL");
  });

  it("runs an explicit argv without a shell", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();

    const result = await env.executeArgv("cat", ["/workspace/hello.txt"]);
    expect(result.argv).toEqual(["cat", "/workspace/hello.txt"]);
    expect(kernel.spawned.at(-1)?.args).toEqual(["/workspace/hello.txt"]);
  });

  it("resolves cwd inside the workspace and refuses to escape it", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();

    await env.execute("ls", { cwd: "src" });
    expect(kernel.spawned.at(-1)?.opts.cwd).toBe("/workspace/src");

    await expect(env.execute("ls", { cwd: "../../etc" })).rejects.toBeInstanceOf(
      OutsideWorkspaceError,
    );
  });
});

describe("the user's terminal", () => {
  it("asks the kernel for a pty in the workspace, with a real TERM and window size", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();

    const session = await env.openShell({ cols: 100, rows: 30 });

    const pty = kernel.ptys.at(-1);
    // bash, because the image's prompt is bash-style — see `src/env/shell.ts`.
    expect(pty?.plan.file).toBe("/bin/bash");
    expect(pty?.plan.args).toEqual(["-li"]);
    expect(pty?.plan.opts.pty).toBe(true);
    expect(pty?.plan.opts.cwd).toBe("/workspace");
    expect(pty?.plan.opts.term).toBe("xterm-256color");
    expect(pty?.plan.opts.cols).toBe(100);
    expect(pty?.plan.opts.rows).toBe(30);
    // No invented PS1 when bash runs: the image's own prompt is the good one.
    expect(pty?.plan.opts.env?.PS1).toBeUndefined();

    // The session is the kernel's pty, unchanged: typing and resizing reach the guest.
    await session.write("ls\r");
    session.resize(120, 40);
    expect(pty?.writes).toEqual(["ls\r"]);
    expect(pty?.resizes).toEqual([{ cols: 120, rows: 40 }]);
    await session.close();
    expect(pty?.closed).toBe(true);
  });

  it("opens in the workspace root by default and refuses to escape it", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();

    await (await env.openShell()).close();
    expect(kernel.ptys.at(-1)?.plan.opts.cwd).toBe("/workspace");

    await expect(env.openShell({ cwd: "/etc" })).rejects.toBeInstanceOf(OutsideWorkspaceError);
  });

  it("refuses to open a terminal before the environment is ready", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);

    await expect(env.openShell()).rejects.toBeInstanceOf(NotReadyError);
    expect(kernel.ptys).toHaveLength(0);
  });

  it("opens dash with a prompt it can actually print when the guest has no bash", async () => {
    // The measured bug: a bash-style PS1 in a dash shell renders as
    // `\[\033[36m\]\w \[\033[35m\]⇒\[\033[0m\]`, so the terminal shows escape litter
    // and no prompt. Here there is no bash, so the prompt must be expansion-free.
    const kernel = bootableKernel({ bash: null });
    const env = environment(kernel);
    await env.initialize();

    await (await env.openShell()).close();

    const pty = kernel.ptys.at(-1);
    expect(pty?.plan.file).toBe("/bin/sh");
    // Not `-l`: a login dash re-reads /etc/profile, which is where the bash-only PS1
    // comes from. `-i` alone keeps the interactive shell but not that prompt.
    expect(pty?.plan.args).toEqual(["-i"]);
    // The prompt is the fact under test; the environment also carries `PROMPT_COMMAND`, which is how
    // the shell reports its working directory (OSC 7, PRD 08 §5.3). Asserting the whole env object
    // used to fail the moment that feature landed, for a reason unrelated to this test.
    expect(pty?.plan.opts.env?.PS1).toBe(POSIX_SAFE_PROMPT);
  });

  it("falls back to dash when bash exists but cannot be spawned", async () => {
    const kernel = bootableKernel();
    kernel.ptySpawnFailure = (file) =>
      file === "/bin/bash" ? new Error("exec format error") : null;
    const env = environment(kernel);
    await env.initialize();

    await (await env.openShell()).close();

    // Both attempts are visible: bash was tried first, then dash took over.
    expect(kernel.ptyAttempts.map((attempt) => attempt.file)).toEqual(["/bin/bash", "/bin/sh"]);
    expect(kernel.ptys.at(-1)?.plan.opts.env?.PS1).toBe(POSIX_SAFE_PROMPT);
  });

  it("names every shell it tried when none of them can open", async () => {
    const kernel = bootableKernel();
    kernel.ptySpawnFailure = () => new Error("no such file or directory");
    const env = environment(kernel);
    await env.initialize();

    const failure = await env.openShell().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(EnvironmentError);
    expect((failure as Error).message).toContain("/bin/bash -li");
    expect((failure as Error).message).toContain("/bin/sh -i");
    expect((failure as Error).message).toContain("no such file or directory");
  });

  it("runs a caller-named shell instead of the measured default", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();

    await (await env.openShell({ file: "/bin/zsh", args: ["-i"], env: { FOO: "1" } })).close();

    const pty = kernel.ptys.at(-1);
    expect(pty?.plan.file).toBe("/bin/zsh");
    expect(pty?.plan.args).toEqual(["-i"]);
    // The caller's variable survives, and the directory report is still supplied — a shell named
    // explicitly must still report its cwd, or §5.3's display stops working for exactly the users
    // who configured a shell. But PS1 is deliberately NOT forced here: an explicit shell is assumed
    // to have its own prompt, and overprinting it with ours would be the app choosing a prompt for a
    // shell it did not choose. (The bash and dash attempts above do supply PS1, for the opposite
    // reason: those are the image's shells and their prompts are what the app had to repair.)
    expect(pty?.plan.opts.env?.FOO).toBe("1");
    expect(pty?.plan.opts.env?.PS1).toBeUndefined();
    expect(pty?.plan.opts.env?.PROMPT_COMMAND).toBe(OSC7_PROMPT_COMMAND);
  });
});

describe("workspace file operations", () => {
  it("round-trips files and lists directory entries with kinds", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();

    await env.writeFile("package.json", '{"name":"demo"}');
    await env.createDirectory("/workspace/src");
    await env.writeFile("/workspace/src/App.tsx", "export default 1;\n");

    expect(new TextDecoder().decode(await env.readFile("/workspace/package.json"))).toBe(
      '{"name":"demo"}',
    );

    const root = await env.listFiles("/workspace");
    expect(root.map((entry) => [entry.name, entry.kind])).toEqual([
      ["package.json", "file"],
      ["src", "directory"],
    ]);
    expect(root[0]?.size).toBe(15); // `{"name":"demo"}`

    const src = await env.listFiles("src");
    expect(src).toHaveLength(1);
    expect(src[0]?.path).toBe("/workspace/src/App.tsx");

    await env.removeFile("/workspace/package.json");
    await expect(env.readFile("/workspace/package.json")).rejects.toBeInstanceOf(FileNotFoundError);
  });

  it("refuses paths outside the workspace", async () => {
    const env = environment(bootableKernel());
    await env.initialize();

    await expect(env.writeFile("../escape.txt", "no")).rejects.toBeInstanceOf(
      OutsideWorkspaceError,
    );
    await expect(env.readFile("/etc/passwd")).rejects.toBeInstanceOf(OutsideWorkspaceError);
    await expect(env.listFiles("/workspace/../..")).rejects.toBeInstanceOf(
      OutsideWorkspaceError,
    );
  });
});

describe("shutdown", () => {
  it("powers off the guest, then stops the kernel, and is idempotent", async () => {
    const kernel = bootableKernel();
    const env = environment(kernel);
    await env.initialize();

    await env.shutdown();
    expect(kernel.spawned.at(-1)?.args.join(" ")).toContain("poweroff");
    expect(kernel.stopped).toBe(true);
    expect(env.status()).toBe("stopped");

    await env.shutdown();
    expect(env.status()).toBe("stopped");
  });

  it("stops the kernel even when the guest no longer answers", async () => {
    const kernel = new FakeKernel((file, args) => {
      const command = args.join(" ");
      if (command.includes("larpable-ok")) return { stdout: "larpable-ok" };
      if (command.includes("command -v")) return { stdout: "" };
      return { hang: true };
    });
    // A wedged guest: the shutdown budgets collapse to the command budget, so this
    // test measures "shutdown still stops the kernel", not the 15 s poweroff ceiling.
    const env = environment(kernel, { commandTimeoutMs: 20 });
    await env.initialize();
    await env.shutdown();

    expect(kernel.stopped).toBe(true);
    expect(env.status()).toBe("stopped");
    expect(kernel.kills).toContain("SIGKILL");
  });
});

describe("path rules", () => {
  it("normalises inside the workspace and rejects escapes", () => {
    expect(resolveWorkspacePath("/workspace", "src/App.tsx")).toBe("/workspace/src/App.tsx");
    expect(resolveWorkspacePath("/workspace", "/workspace//./a.txt")).toBe("/workspace/a.txt");
    expect(resolveWorkspacePath("/workspace", "/workspace/")).toBe("/workspace");
    expect(resolveWorkspacePath("/workspace", "")).toBe("/workspace");

    for (const bad of ["..", "../x", "../../etc/passwd", "/etc/passwd", "/workspace/../etc"]) {
      expect(() => resolveWorkspacePath("/workspace", bad)).toThrow(OutsideWorkspaceError);
    }
  });
});

describe("FakeEnvironment", () => {
  it("records ordering and gates commands on ready", async () => {
    const env = new FakeEnvironment({
      tree: { "package.json": "{}" },
      handlers: { "npm run build": { stdout: "built\n", exitCode: 0 } },
      runtime: "node 22",
    });

    await expect(env.execute("npm run build")).rejects.toBeInstanceOf(NotReadyError);

    await env.initialize();
    const result = await env.execute("npm run build");
    await env.readFile("package.json");
    await env.shutdown();

    expect(result.stdout).toBe("built\n");
    expect(env.calls.map((call) => call.method)).toEqual([
      "initialize",
      "execute",
      "readFile",
      "shutdown",
    ]);
    expect(env.snapshot().status).toBe("stopped");
  });

  it("answers unscripted commands with a visible failure, not a fake success", async () => {
    const env = new FakeEnvironment();
    await env.initialize();

    const result = await env.execute("npm install");
    expect(result.exitCode).toBe(127);
    expect(result.stderr).toContain("no script for");
  });

  it("surfaces a boot failure as the error state", async () => {
    const env = new FakeEnvironment({ initializeError: "no cross-origin isolation" });
    await expect(env.initialize()).rejects.toThrow(/cross-origin isolation/);
    expect(env.status()).toBe("error");
    expect(env.snapshot().error).toBe("no cross-origin isolation");
  });
});

describe("ExecutionResult shape", () => {
  it("keeps exit code and signal distinct", async () => {
    const kernel = new FakeKernel((file, args) => {
      const command = args.join(" ");
      if (command.includes("larpable-ok")) return { stdout: "larpable-ok" };
      if (command.includes("command -v")) return { stdout: "" };
      return { stderr: "Segmentation fault\n", end: { type: "signal", signal: 11 } };
    });
    const env = environment(kernel);
    await env.initialize();

    const result: ExecutionResult = await env.execute("./crash");
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBe(11);
    expect(result.stderr).toContain("Segmentation fault");
  });
});

describe("guestConnect (PRD 07 Unkernel adapter)", () => {
  function socketFor(port: number) {
    return {
      port,
      readable: new ReadableStream<Uint8Array>(),
      writable: new WritableStream<Uint8Array>(),
      close: () => Promise.resolve(),
    };
  }

  it("is gated on ready", async () => {
    const env = environment(bootableKernel());
    await expect(env.guestConnect(3000)).rejects.toBeInstanceOf(NotReadyError);
  });

  it("dials the kernel's connect with the port, signal and timeout", async () => {
    const kernel = bootableKernel();
    const calls: Array<{ port: number; opts: unknown }> = [];
    Object.assign(kernel, {
      connect: (port: number, opts?: unknown) => {
        calls.push({ port, opts });
        return Promise.resolve(socketFor(port));
      },
    });
    const env = environment(kernel);
    await env.initialize();
    const signal = new AbortController().signal;
    const socket = await env.guestConnect(3000, { signal, timeoutMs: 250 });
    expect(socket.port).toBe(3000);
    expect(calls).toEqual([{ port: 3000, opts: { timeout: 250, signal } }]);
  });

  it("validates the port before the kernel sees it", async () => {
    const kernel = bootableKernel();
    let called = false;
    Object.assign(kernel, {
      connect: () => {
        called = true;
        return Promise.resolve(socketFor(1));
      },
    });
    const env = environment(kernel);
    await env.initialize();
    for (const port of [0, -1, 65_536, 3000.5, Number.NaN]) {
      await expect(env.guestConnect(port)).rejects.toMatchObject({ name: "GuestConnectError", code: "invalid-port" });
    }
    expect(called).toBe(false);
  });

  it("turns ECONNREFUSED into connection-refused with a sentence about the port", async () => {
    const kernel = bootableKernel();
    Object.assign(kernel, {
      connect: () =>
        Promise.reject(Object.assign(new Error("kwtty: ECONNREFUSED: connect to 127.0.0.1:3999"), { code: "ECONNREFUSED" })),
    });
    const env = environment(kernel);
    await env.initialize();
    const error = await env.guestConnect(3999).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "connection-refused", port: 3999 });
    expect((error as Error).message).toContain("Nothing is listening on port 3999");
  });

  it("reports a kernel without connect as unsupported", async () => {
    const env = environment(bootableKernel());
    await env.initialize();
    await expect(env.guestConnect(3000)).rejects.toMatchObject({ code: "unsupported" });
  });

  it("is mirrored by FakeEnvironment", async () => {
    const none = new FakeEnvironment();
    await expect(none.guestConnect(3000)).rejects.toBeInstanceOf(NotReadyError);
    await none.initialize();
    await expect(none.guestConnect(3000)).rejects.toMatchObject({ code: "unsupported" });

    const seen: Array<{ port: number; timeoutMs: number | undefined }> = [];
    const fake = new FakeEnvironment({
      guestConnect: (port, options) => {
        seen.push({ port, timeoutMs: options?.timeoutMs });
        return Promise.resolve(socketFor(port));
      },
    });
    await fake.initialize();
    expect((await fake.guestConnect(8080, { timeoutMs: 5 })).port).toBe(8080);
    await expect(fake.guestConnect(0)).rejects.toMatchObject({ code: "invalid-port" });
    expect(seen).toEqual([{ port: 8080, timeoutMs: 5 }]);
  });
});
