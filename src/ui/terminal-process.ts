/**
 * A terminal session in the process manager (PRD 08 §6).
 *
 * The process manager was the agent's alone: its registry is what `execute_command` fills, so a
 * build the *user* started in a tab was invisible in the one place §6 says lists what is running.
 * A pty is a process like any other — it simply is not started by the registry and has no exit
 * status to collect.
 *
 * Two facts shape this module:
 *
 * - **Nothing here may invent a record.** A tab that fails to open must not leave a phantom row,
 *   and a row must disappear when its tab does. So the pairing is explicit: `track` returns a
 *   `finish` the pane calls on every path out (exit, kill, close, unmount), and `finish` is
 *   idempotent because a pty really can end twice — a shell exits *and* React unmounts the tab.
 * - **The command is a fact, not a guess.** A shell's "command" is its program and the directory it
 *   opened in; this module composes that label rather than reading the user's typing, which would
 *   be wrong the moment they ran something other than a plain `cd`.
 */

import type { ProcessRegistry, ProcessSource } from "@/agent/tools/processes";

export interface TerminalProcessRequest {
  /** The pty's tab label at start, e.g. `Shell 2`. */
  label: string;
  /** The program the shell was opened with, when the adapter reports one. */
  shell: string | null;
  /** The directory the session opened in. */
  cwd: string;
}

/**
 * What the process manager shows for a terminal session.
 *
 * `Shell 2 · bash in /workspace` rather than `/bin/bash`: the tab is what the user is looking at,
 * so it comes first, and the directory is the fact the process panel's "open directory" acts on.
 */
export function terminalProcessLabel(request: TerminalProcessRequest): string {
  const shell = request.shell === null ? "shell" : basename(request.shell);
  return `${request.label} · ${shell} in ${request.cwd}`;
}

/** The last path segment, or the whole string when there is none. `/bin/bash` → `bash`. */
function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const at = trimmed.lastIndexOf("/");
  return at === -1 ? trimmed : trimmed.slice(at + 1);
}

/**
 * Track a terminal session in the process registry.
 *
 * Returns a null `id` when there is no registry, because the pane is also rendered without one (the
 * tests, an acceptance page) and a session must open exactly as before in that case. The returned
 * `finish` is always safe to call, more than once, including after the tab is gone.
 */
export function trackTerminalProcess(
  registry: ProcessRegistry | null | undefined,
  request: TerminalProcessRequest,
  stop: () => void,
  pid?: number | null,
): { id: string | null; finish: (exitCode?: number | null) => void } {
  if (registry == null) return { id: null, finish: () => undefined };
  const source: ProcessSource = "terminal";
  const tracked = registry.track({
    command: terminalProcessLabel(request),
    cwd: request.cwd,
    // The registry's own `terminate` calls this, so "Stop" in the process manager ends the shell
    // the user is looking at rather than a copy of it.
    stop,
    source,
    // The pty's own pid (PRD 08 §6.2). The process manager used to say the adapter reported none;
    // it does, and dropping it there left the row unable to say which guest process it described.
    ...(pid === undefined ? {} : { pid }),
  });
  return {
    // Exposed so a caller (and a test) can act on the row without searching the list for it.
    id: tracked.id,
    finish: (exitCode = null) => {
      // A shell that exits on its own has a code; a tab that was closed or a shell that was killed
      // has none, and `exited` with a null code is the honest record of both.
      tracked.finish("exited", exitCode);
    },
  };
}
