/**
 * Parse `ss -ltnpH` (listening TCP, numeric, with processes, no header).
 *
 * `/proc/net/tcp` says *that* a port listens; `ss -p` says *who*: it is the only tool in
 * the Debian guest that maps a socket to a pid and process name without scanning every
 * `/proc/<pid>/fd` (5.4 s measured, versus ~0.6 s for `ss`). Discovery runs it only when
 * the listening set changes. A row looks like:
 *
 * ```text
 * LISTEN 0      511        127.0.0.1:3000      0.0.0.0:*    users:(("node-MainThread",pid=407,fd=18))
 * ```
 *
 * The guest is IPv4-only, so bracketed IPv6 rows (`[::]:80`) are skipped, not errors.
 */

export interface SsProcess {
  command: string;
  pid: number;
  fd?: number;
}

export interface SsListeningSocket {
  /** Dotted IPv4 or `*` (ss prints the wildcard as `*` or `0.0.0.0`). */
  address: string;
  port: number;
  /** First owning process, when ss could see it (other users' sockets show none). */
  pid?: number;
  command?: string;
  /** Every owner: a forking server shares one socket between several processes. */
  processes: SsProcess[];
}

const LOCAL = /^(\*|\d{1,3}(?:\.\d{1,3}){3})(?:%[^:\s]+)?:(\d{1,5})$/;
const USER = /\("((?:[^"\\]|\\.)*)",pid=(\d+)(?:,fd=(\d+))?\)/g;

export function parseSsListening(text: string): SsListeningSocket[] {
  const sockets: SsListeningSocket[] = [];
  for (const line of text.split("\n")) {
    const socket = parseLine(line);
    if (socket) sockets.push(socket);
  }
  return sockets;
}

function parseLine(line: string): SsListeningSocket | null {
  const fields = line.trim().split(/\s+/);
  // With -H there is no header; with a header the first field is "State".
  if (fields.length < 5 || fields[0] !== "LISTEN") return null;

  const local = LOCAL.exec(fields[3] ?? "");
  if (!local) return null;
  const port = Number(local[2]);
  if (port < 1 || port > 65_535) return null;

  const processes = parseUsers(fields.slice(5).join(" "));
  const first = processes[0];
  return {
    address: local[1] ?? "*",
    port,
    ...(first ? { pid: first.pid, command: first.command } : {}),
    processes,
  };
}

/** `users:(("node",pid=123,fd=21),("node",pid=124,fd=21))` → both owners. */
export function parseUsers(text: string): SsProcess[] {
  const processes: SsProcess[] = [];
  for (const match of text.matchAll(USER)) {
    processes.push({
      command: (match[1] ?? "").replace(/\\(.)/g, "$1"),
      pid: Number(match[2]),
      ...(match[3] !== undefined ? { fd: Number(match[3]) } : {}),
    });
  }
  return processes;
}
