/**
 * Builders for the guest text port discovery reads, so tests state sockets, not hex.
 */

export interface FakeSocket {
  address?: string;
  port: number;
  inode: number;
  uid?: number;
  state?: string;
}

/** `127.0.0.1` → `0100007F` (little-endian, as the aarch64 guest prints it). */
export function ipToHex(address: string): string {
  return address
    .split(".")
    .map((part) => Number(part).toString(16).padStart(2, "0").toUpperCase())
    .reverse()
    .join("");
}

export const PROC_NET_TCP_HEADER =
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";

export function procNetTcp(sockets: readonly FakeSocket[]): string {
  const rows = sockets.map((socket, index) => {
    const local = `${ipToHex(socket.address ?? "127.0.0.1")}:${socket.port
      .toString(16)
      .padStart(4, "0")
      .toUpperCase()}`;
    return `   ${index}: ${local} 00000000:0000 ${socket.state ?? "0A"} 00000000:00000000 00:00000000 00000000  ${socket.uid ?? 1000}        0 ${socket.inode} 1 0000000000000000 100 0 0 10 0`;
  });
  return [PROC_NET_TCP_HEADER, ...rows, ""].join("\n");
}

export interface FakeOwner {
  address?: string;
  port: number;
  name?: string;
  pid?: number;
}

export function ssOutput(owners: readonly FakeOwner[]): string {
  return owners
    .map((owner) => {
      const users =
        owner.pid !== undefined
          ? ` users:(("${owner.name ?? "node"}",pid=${owner.pid},fd=18))`
          : "";
      return `LISTEN 0      511        ${owner.address ?? "127.0.0.1"}:${owner.port}      0.0.0.0:*   ${users}`;
    })
    .join("\n");
}
