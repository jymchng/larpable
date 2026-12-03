/**
 * Stop the process that owns a workspace port (PRD 07 §4.5, "Stop associated process where
 * authorized").
 *
 * The transport is the one port discovery already uses: `executeArgv` in the guest, an argv and
 * never a shell string, so there is nothing to quote and nothing to inject. The pid is still
 * validated before any argv is built, because it arrives from parsed `ss` output and travels
 * through UI state.
 *
 * "Where authorized" is read narrowly: the only process this will signal is the one discovery
 * *currently* lists as the owner of that port in this workspace. A pid the UI remembers from an
 * older poll may since have been reused by an unrelated process, so the listing is re-read right
 * before the kill and a mismatch refuses. pid 1 (the guest's init) is never signalled.
 *
 * The signal is SIGTERM, so a server can shut down cleanly. Afterwards discovery is re-polled so
 * the port turns `unavailable` (and then disappears) promptly instead of on the next 3 s tick.
 */

import type { GuestCommandRunner, PortDiscovery } from "./discovery";

/** Linux's `PID_MAX_LIMIT` on 64-bit: no real pid is larger. */
export const MAX_GUEST_PID = 4_194_304;

/**
 * A pid that may be signalled, or null. Accepts only the decimal digits of a positive integer
 * (no sign, no leading zero, no whitespace, no `-1` process-group trick), above 1 (init) and at
 * most `MAX_GUEST_PID`.
 */
export function parseStoppablePid(value: unknown): number | null {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9]\d{0,6}$/.test(text)) return null;
  const pid = Number(text);
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid > MAX_GUEST_PID) return null;
  return pid;
}

/** The argv that sends SIGTERM to one validated pid. Throws on anything else. */
export function killArgv(pid: number): { file: string; args: string[] } {
  const valid = parseStoppablePid(pid);
  if (valid === null) throw new Error(`Refusing to signal pid ${String(pid)}: not a stoppable process id.`);
  return { file: "kill", args: ["-TERM", String(valid)] };
}

export type StopPortResult =
  | { ok: true; port: number; pid: number }
  | { ok: false; port: number; message: string };

export interface StopPortProcessOptions {
  discovery: Pick<PortDiscovery, "ports" | "refreshNow">;
  run: GuestCommandRunner;
  port: number;
  /** The pid the user confirmed. Must still own the port. */
  pid: string | number;
  timeoutMs?: number;
}

const DEFAULT_STOP_TIMEOUT_MS = 5_000;

/** SIGTERM the process that owns `port`, then re-poll discovery. Never throws. */
export async function stopPortProcess(options: StopPortProcessOptions): Promise<StopPortResult> {
  const { discovery, run, port } = options;
  const pid = parseStoppablePid(options.pid);
  if (pid === null) {
    return { ok: false, port, message: `Port ${String(port)} has no process that can be stopped from here.` };
  }
  const listed = discovery.ports().find((entry) => entry.port === port);
  if (listed === undefined || parseStoppablePid(listed.processId) !== pid) {
    return {
      ok: false,
      port,
      message: `Process ${String(pid)} no longer owns port ${String(port)}; nothing was stopped.`,
    };
  }
  const { file, args } = killArgv(pid);
  const controller = new AbortController();
  let failure: string | null = null;
  try {
    const result = await run(file, args, {
      timeoutMs: options.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
      signal: controller.signal,
    });
    if (result.exitCode !== 0) {
      const detail = (result.stderr ?? "").trim() || `kill exited with ${String(result.exitCode)}`;
      failure = `Could not stop process ${String(pid)} on port ${String(port)}: ${detail}`;
    }
  } catch (error) {
    failure = `Could not stop process ${String(pid)} on port ${String(port)}: ${error instanceof Error ? error.message : String(error)}`;
  }
  // Re-poll either way: a failed kill may mean the process had already gone.
  await discovery.refreshNow().catch(() => undefined);
  return failure === null ? { ok: true, port, pid } : { ok: false, port, message: failure };
}
