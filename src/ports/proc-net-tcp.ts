/**
 * Parse the guest kernel's `/proc/net/tcp` table into listening sockets.
 *
 * Why this file and not an Unkernel API: the SDK has no listen events (PRD 07 audit D8), so
 * port discovery inspects the guest. `/proc/net/tcp` is the cheapest source measured (one
 * `cat`, 0.2-0.4 s), needs no extra binaries, and lists every IPv4 socket with its state,
 * owner uid and inode. The guest has no IPv6 (no `/proc/net/tcp6`; `::` binds fail with
 * EAFNOSUPPORT), so IPv4 is the whole picture.
 *
 * A row looks like:
 *
 * ```text
 *   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
 *    0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41321 1 ...
 * ```
 *
 * The address is the raw 32-bit `s_addr` printed as hex in host byte order — on the
 * little-endian guest (aarch64) `0100007F` is `127.0.0.1`. The port is big-endian hex.
 * Only state `0A` (TCP_LISTEN) is a server; everything else is a connection.
 */

/** `st` value of a listening socket (TCP_LISTEN). */
export const TCP_LISTEN_STATE = "0A";

export interface ProcNetTcpSocket {
  /** Dotted IPv4, e.g. `127.0.0.1` or `0.0.0.0`. */
  localAddress: string;
  port: number;
  /** Socket inode. A restarted server gets a new one even when the port is the same. */
  inode: number;
  uid: number;
}

const ADDRESS = /^([0-9A-Fa-f]{8}):([0-9A-Fa-f]{4})$/;
const DECIMAL = /^\d+$/;

/**
 * Listening sockets from `/proc/net/tcp` text. The header, connection rows and malformed
 * lines are skipped rather than thrown on: a truncated read still yields what it has.
 */
export function parseProcNetTcp(text: string): ProcNetTcpSocket[] {
  const sockets: ProcNetTcpSocket[] = [];
  for (const line of text.split("\n")) {
    const socket = parseLine(line);
    if (socket) sockets.push(socket);
  }
  return sockets;
}

function parseLine(line: string): ProcNetTcpSocket | null {
  const fields = line.trim().split(/\s+/);
  // sl, local, remote, st, tx:rx, tr:when, retrnsmt, uid, timeout, inode
  if (fields.length < 10 || !/^\d+:$/.test(fields[0] ?? "")) return null;
  if ((fields[3] ?? "").toUpperCase() !== TCP_LISTEN_STATE) return null;

  const local = ADDRESS.exec(fields[1] ?? "");
  const uid = fields[7] ?? "";
  const inode = fields[9] ?? "";
  if (!local || !DECIMAL.test(uid) || !DECIMAL.test(inode)) return null;

  const port = Number.parseInt(local[2] ?? "", 16);
  if (port < 1) return null;

  return {
    localAddress: hexToIPv4(local[1] ?? ""),
    port,
    inode: Number(inode),
    uid: Number(uid),
  };
}

/** `0100007F` → `127.0.0.1`: the four bytes are printed least significant first. */
export function hexToIPv4(hex: string): string {
  const bytes: number[] = [];
  for (let i = hex.length - 2; i >= 0; i -= 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return bytes.join(".");
}

/**
 * Whether the gateway can reach a server bound to `address`.
 *
 * The SDK's `connect(port)` always dials the guest's `127.0.0.1` (audit §1.1), so only
 * loopback and wildcard binds are reachable. A server bound to another interface address
 * would be listed by the kernel but could never be forwarded, so it is not offered.
 */
export function isForwardableAddress(address: string): boolean {
  return address === "0.0.0.0" || address === "*" || address.startsWith("127.");
}
