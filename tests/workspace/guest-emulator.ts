/**
 * Test helpers for the workspace service: a ready `FakeEnvironment`, and a small emulation of
 * the guest programs the service runs (`stat`, `mv`, `cp`, `rm`, `find`, `rg`, `grep`) over the
 * fake's own in-memory tree, so the guest-command paths are exercised against real state
 * instead of canned strings. Paths in these tests contain no spaces: the fake joins argv with
 * spaces, and the emulator splits on them.
 */

import { FakeEnvironment, type FakeCommandResult, type FakeEnvironmentOptions } from "@/env/fake-environment";
import type { WorkspaceFs } from "@/env/workspace-fs";

export const ROOT = "/workspace";

export async function readyEnvironment(options: FakeEnvironmentOptions = {}): Promise<FakeEnvironment> {
  const environment = new FakeEnvironment(options);
  await environment.initialize();
  return environment;
}

const mounted = (guest: string) => (guest === ROOT ? "/" : guest.slice(ROOT.length));

function copyNode(fs: WorkspaceFs, from: string, to: string): void {
  const stat = fs.stat(from);
  if (stat === undefined) throw new Error(`missing ${from}`);
  if (stat.type === "dir") {
    fs.mkdirp(to);
    for (const child of fs.readdir(from)) copyNode(fs, `${from}/${child.name}`, `${to}/${child.name}`);
  } else {
    fs.writeFile(to, fs.readFile(from));
  }
}

function walk(fs: WorkspaceFs, dir: string, prune: readonly string[], out: string[]): void {
  for (const child of fs.readdir(dir)) {
    if (prune.includes(child.name)) continue;
    const path = dir === "/" ? `/${child.name}` : `${dir}/${child.name}`;
    out.push(path);
    if (child.type === "dir") walk(fs, path, prune, out);
  }
}

export interface EmulatorOptions {
  /** Programs that "are not installed" (exit 127). */
  missing?: readonly string[];
  /** Seconds since epoch reported by `stat`/`find` per mounted path; default 1000. */
  mtimes?: Map<string, number>;
}

/** A `fallback` handler for `FakeEnvironment` that emulates the guest programs. */
export function guestEmulator(getEnvironment: () => FakeEnvironment, options: EmulatorOptions = {}) {
  return (command: string): FakeCommandResult => {
    const argv = command.split(" ");
    const program = argv[0] as string;
    if (options.missing?.includes(program)) return { exitCode: 127, stderr: `${program}: not found` };
    const fs = getEnvironment().workspace();
    const mtime = (path: string) => options.mtimes?.get(path) ?? 1000;
    switch (program) {
      case "stat": {
        const target = mounted(argv.at(-1) as string);
        if (fs.stat(target) === undefined) return { exitCode: 1, stderr: "stat: cannot stat" };
        return { stdout: `${String(mtime(target))}\n` };
      }
      case "mv": {
        const [from, to] = argv.slice(-2).map((path) => mounted(path)) as [string, string];
        if (fs.stat(to) !== undefined) return { exitCode: 1, stderr: "mv: exists" };
        copyNode(fs, from, to);
        fs.rm(from, { recursive: true });
        return {};
      }
      case "cp": {
        const [from, to] = argv.slice(-2).map((path) => mounted(path)) as [string, string];
        copyNode(fs, from, to);
        return {};
      }
      case "rm": {
        fs.rm(mounted(argv.at(-1) as string), { recursive: true, force: true });
        return {};
      }
      case "find": {
        const prune: string[] = [];
        for (let index = 0; index < argv.length; index += 1) if (argv[index] === "-name") prune.push(argv[index + 1] as string);
        const paths: string[] = [];
        walk(fs, "/", prune, paths);
        const lines = paths.map((path) => {
          const stat = fs.stat(path)!;
          const type = stat.type === "dir" ? "directory" : stat.type === "symlink" ? "symbolic link" : "regular file";
          return `${String(mtime(path))} ${String(stat.type === "dir" ? 4096 : stat.size ?? 0)} ${type} ${ROOT}${path}`;
        });
        return { stdout: lines.map((line) => `${line}\n`).join("") };
      }
      default:
        return { exitCode: 127, stderr: `${program}: not scripted` };
    }
  };
}
