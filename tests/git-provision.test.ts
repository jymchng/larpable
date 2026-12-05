/**
 * Acquiring `git` in the guest at runtime (the way Bun is acquired).
 *
 * The facts these tests pin, and why each one is load-bearing:
 *
 * 1. **A warm disk costs nothing.** If the probe already finds git, no `apt-get` runs. A version of
 *    this that always installed would add five minutes to every boot after the first.
 * 2. **The install is verified, not assumed.** `apt-get` exiting 0 is not the same claim as "git
 *    works", so the version is re-probed afterwards. An install that "succeeded" and left nothing
 *    usable must report `absent`, because that is the state `isMissingRepository` acts on.
 * 3. **A failed measurement is not "git is absent".** A timeout or cancellation means we learned
 *    nothing; reporting `absent` there would send delegation down the unisolated path for a guest
 *    whose only problem was a slow probe.
 * 4. **Never silent.** `error` carries the guest's own output and `warnings` carries the
 *    "apt failed but git arrived anyway" case.
 */

import { describe, expect, it, vi } from "vitest";

import {
  GIT_INSTALL_COMMAND,
  GIT_MISSING_MARKER,
  GitProvisioner,
  isGitMissing,
  parseGitVersion,
} from "../src/env/git-provision";
import { FakeEnvironment } from "../src/env/fake-environment";

/**
 * An environment whose `git --version` / apt-get answers this test controls.
 *
 * `initialize()` is awaited here because `FakeEnvironment.execute` refuses to run anything while
 * the machine is `idle` — a test that skipped it measured a `NotReadyError`, not the provisioner.
 */
async function environment(answers: {
  before?: string;
  after?: string;
  install?: { stdout?: string; stderr?: string; exitCode?: number };
  onInstall?: () => void;
}): Promise<FakeEnvironment> {
  let probed = 0;
  const env = new FakeEnvironment({
    handlers: {
      [GIT_INSTALL_COMMAND]: () => {
        answers.onInstall?.();
        return {
          stdout: answers.install?.stdout ?? "Setting up git (1:2.47.3-1) ...\n",
          stderr: answers.install?.stderr ?? "",
          exitCode: answers.install?.exitCode ?? 0,
        };
      },
    },
  });
  env.script("git --version 2>/dev/null || echo GIT_MISSING", () => {
    probed += 1;
    // The 1st probe is "is it already here"; the 2nd is the post-install verification.
    const output = probed === 1 ? (answers.before ?? GIT_MISSING_MARKER) : (answers.after ?? "git version 2.47.3");
    return { stdout: output, exitCode: 0 };
  });
  await env.initialize();
  return env;
}

describe("parseGitVersion", () => {
  it("reads the version out of git's own line", () => {
    expect(parseGitVersion("git version 2.47.3\n")).toBe("2.47.3");
    // Debian appends a distro suffix; dropping it would misreport the version.
    expect(parseGitVersion("git version 2.39.5 (Apple Git-154)")).toBe("2.39.5");
  });

  it("returns null for the probe's own marker, so 'missing' is never read as a version", () => {
    expect(parseGitVersion(GIT_MISSING_MARKER)).toBeNull();
    expect(parseGitVersion("")).toBeNull();
  });
});

describe("isGitMissing", () => {
  it("recognises the three ways a shell says git is not there", () => {
    expect(isGitMissing(GIT_MISSING_MARKER, 0)).toBe(true);
    expect(isGitMissing("/bin/sh: 1: git: not found", 127)).toBe(true);
    expect(isGitMissing("git: command not found", 127)).toBe(true);
    // Exit 127 alone is enough: a shell that could not find the program.
    expect(isGitMissing("", 127)).toBe(true);
  });

  it("does not call some other failure 'missing'", () => {
    // A permission error is a bug, not an absent binary; degrading on it would hide the bug.
    expect(isGitMissing("fatal: detected dubious ownership in repository", 128)).toBe(false);
    expect(isGitMissing("git version 2.47.3", 0)).toBe(false);
  });
});

describe("GitProvisioner", () => {
  it("costs nothing when git is already installed, and says it did not install", async () => {
    let installed = false;
    const env = await environment({ before: "git version 2.47.3", onInstall: () => (installed = true) });
    const provisioner = new GitProvisioner(env);

    const snapshot = await provisioner.ensure();

    expect(snapshot).toMatchObject({ state: "present", available: true, installed: false, version: "2.47.3" });
    // The whole point of a warm disk: no apt at all.
    expect(installed).toBe(false);
  });

  it("installs when the probe says missing, then verifies a real version", async () => {
    let installs = 0;
    const env = await environment({ onInstall: () => (installs += 1) });
    const provisioner = new GitProvisioner(env);

    const snapshot = await provisioner.ensure();

    expect(installs).toBe(1);
    expect(snapshot).toMatchObject({ state: "present", available: true, installed: true, version: "2.47.3" });
  });

  it("runs apt with the exact measured command, including non-interactive sudo", async () => {
    const env = await environment({});
    await new GitProvisioner(env).ensure();
    // `-n` matters: without it a missing password would hang with no terminal to answer.
    expect(GIT_INSTALL_COMMAND).toContain("sudo -n apt-get update");
    expect(GIT_INSTALL_COMMAND).toContain("sudo -n apt-get install -y git");
    expect(env.calls.some((call) => call.method === "execute" && call.command === GIT_INSTALL_COMMAND)).toBe(true);
  });

  it("reports absent when the install leaves nothing usable, even though apt exited 0", async () => {
    // This is the case a version that trusted apt's exit code would get wrong.
    const env = await environment({ after: GIT_MISSING_MARKER, install: { exitCode: 0 } });
    const snapshot = await new GitProvisioner(env).ensure();

    expect(snapshot).toMatchObject({ state: "absent", available: false, installed: false });
    expect(snapshot.error).toContain("did not leave a usable");
  });

  it("carries apt's own output in the error rather than a paraphrase", async () => {
    const env = await environment({
      after: GIT_MISSING_MARKER,
      install: { exitCode: 100, stderr: "E: Unable to locate package git\n" },
    });
    const snapshot = await new GitProvisioner(env).ensure();
    // The guest's words are the only actionable part.
    expect(snapshot.error).toContain("Unable to locate package git");
  });

  it("warns, rather than failing, when apt exits non-zero but git works anyway", async () => {
    const env = await environment({ install: { exitCode: 1, stderr: "W: some warning\n" } });
    const snapshot = await new GitProvisioner(env).ensure();

    // The binary is the fact; apt's exit code is a detail.
    expect(snapshot).toMatchObject({ state: "present", available: true, installed: true });
    expect(snapshot.warnings.join(" ")).toContain("exited 1");
  });

  it("does not install when the caller asked it not to", async () => {
    let installs = 0;
    const env = await environment({ onInstall: () => (installs += 1) });
    const snapshot = await new GitProvisioner(env).ensure({ install: false });

    expect(installs).toBe(0);
    expect(snapshot).toMatchObject({ state: "absent", available: false });
  });

  it("reports a probe that answered with neither a version nor 'missing' as an error, not as absent", async () => {
    // A broken shim must not be laundered into "this machine has no git" — that would degrade
    // delegation for a bug.
    const env = await environment({ before: "fatal: some unexpected failure" });
    const snapshot = await new GitProvisioner(env).ensure();

    expect(snapshot.available).toBe(false);
    expect(snapshot.error).toContain("did not answer with a version");
  });

  it("shares one attempt between concurrent callers, so apt's lock is not fought over", async () => {
    let installs = 0;
    const env = await environment({ onInstall: () => (installs += 1) });
    const provisioner = new GitProvisioner(env);

    const [a, b] = await Promise.all([provisioner.ensure(), provisioner.ensure()]);

    expect(installs).toBe(1);
    expect(a).toBe(b);
  });

  it("does not re-run after it has succeeded", async () => {
    let installs = 0;
    const env = await environment({ onInstall: () => (installs += 1) });
    const provisioner = new GitProvisioner(env);

    await provisioner.ensure();
    await provisioner.ensure();

    expect(installs).toBe(1);
  });

  it("notifies listeners as the state moves, so the UI can show the five minutes", async () => {
    const env = await environment({});
    const provisioner = new GitProvisioner(env);
    const states: string[] = [];
    provisioner.onState((snapshot) => states.push(snapshot.state));

    await provisioner.ensure();

    expect(states[0]).toBe("checking");
    expect(states).toContain("installing");
    expect(states.at(-1)).toBe("present");
  });

  it("honours a cancelled turn before it starts installing", async () => {
    let installs = 0;
    const env = await environment({ onInstall: () => (installs += 1) });
    const controller = new AbortController();
    controller.abort();

    const snapshot = await new GitProvisioner(env).ensure({ signal: controller.signal });

    expect(installs).toBe(0);
    expect(snapshot.error).toContain("cancelled");
  });

  it("calls onProgress, because five silent minutes is not acceptable", async () => {
    const env = await environment({});
    const progress = vi.fn();

    await new GitProvisioner(env).ensure({ onProgress: progress });

    expect(progress).toHaveBeenCalled();
    expect(progress.mock.calls.some(([line]) => String(line).includes("five minutes"))).toBe(true);
  });
});
