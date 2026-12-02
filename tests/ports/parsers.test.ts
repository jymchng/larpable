import { describe, expect, it } from "vitest";

import {
  hexToIPv4,
  isForwardableAddress,
  parseProcNetTcp,
} from "../../src/ports/proc-net-tcp";
import { parseSsListening, parseUsers } from "../../src/ports/ss";
import { ipToHex, procNetTcp, PROC_NET_TCP_HEADER } from "./helpers";

describe("parseProcNetTcp", () => {
  it("reads the rows measured in the Debian guest", () => {
    const text = [
      PROC_NET_TCP_HEADER,
      "   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41321 1 0000000000000000 100 0 0 10 0",
      "   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 41400 1 0000000000000000 100 0 0 10 0",
      "   2: 0100007F:0BB8 0100007F:D2F0 01 00000000:00000000 00:00000000 00000000  1000        0 41500 1 0000000000000000 20 4 30 10 -1",
    ].join("\n");

    expect(parseProcNetTcp(text)).toEqual([
      { localAddress: "127.0.0.1", port: 3000, inode: 41321, uid: 1000 },
      { localAddress: "0.0.0.0", port: 8080, inode: 41400, uid: 0 },
    ]);
  });

  it("keeps only LISTEN (0A) rows, case-insensitively", () => {
    const text = procNetTcp([
      { port: 1, inode: 1, state: "0a" },
      { port: 2, inode: 2, state: "06" },
      { port: 3, inode: 3, state: "01" },
    ]);
    expect(parseProcNetTcp(text).map((socket) => socket.port)).toEqual([1]);
  });

  it("tolerates malformed, truncated and empty input", () => {
    const text = [
      "garbage",
      "",
      "   0: 0100007F:0BB8 00000000:0000 0A",
      "   1: ZZZZZZZZ:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 1",
      "   2: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  abc 0 1",
      "   3: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 x",
      "   4: 0100007F:0000 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 9",
      "x: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 9",
      "   5: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 7",
    ].join("\n");
    expect(parseProcNetTcp(text)).toEqual([
      { localAddress: "127.0.0.1", port: 3000, inode: 7, uid: 1000 },
    ]);
    expect(parseProcNetTcp("")).toEqual([]);
  });

  it("decodes little-endian addresses", () => {
    expect(hexToIPv4("0100007F")).toBe("127.0.0.1");
    expect(hexToIPv4("00000000")).toBe("0.0.0.0");
    expect(hexToIPv4(ipToHex("10.0.2.15"))).toBe("10.0.2.15");
    expect(hexToIPv4("0101007F")).toBe("127.0.1.1");
  });

  it("forwards only loopback and wildcard binds", () => {
    expect(isForwardableAddress("127.0.0.1")).toBe(true);
    expect(isForwardableAddress("127.0.1.1")).toBe(true);
    expect(isForwardableAddress("0.0.0.0")).toBe(true);
    expect(isForwardableAddress("*")).toBe(true);
    expect(isForwardableAddress("10.0.2.15")).toBe(false);
  });
});

describe("parseSsListening", () => {
  it("reads the owner ss prints in the guest", () => {
    const text =
      'LISTEN 0      511        127.0.0.1:3000      0.0.0.0:*    users:(("node-MainThread",pid=407,fd=18))\n';
    expect(parseSsListening(text)).toEqual([
      {
        address: "127.0.0.1",
        port: 3000,
        pid: 407,
        command: "node-MainThread",
        processes: [{ command: "node-MainThread", pid: 407, fd: 18 }],
      },
    ]);
  });

  it("handles several owners, no owner, wildcards and interface suffixes", () => {
    const text = [
      'LISTEN 0 511 0.0.0.0:8080 0.0.0.0:* users:(("bun",pid=10,fd=3),("bun",pid=11,fd=3))',
      "LISTEN 0 128 *:5432 *:*",
      'LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:* users:(("resolved",pid=5,fd=14))',
    ].join("\n");
    const rows = parseSsListening(text);
    expect(rows[0]).toMatchObject({ address: "0.0.0.0", port: 8080, pid: 10, command: "bun" });
    expect(rows[0]?.processes.map((process) => process.pid)).toEqual([10, 11]);
    expect(rows[1]).toEqual({ address: "*", port: 5432, processes: [] });
    expect(rows[2]).toMatchObject({ address: "127.0.0.53", port: 53, pid: 5 });
  });

  it("skips IPv6, headers, other states and junk without throwing", () => {
    const text = [
      "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
      'LISTEN 0 511 [::]:80 [::]:* users:(("nginx",pid=1,fd=6))',
      "LISTEN 0 511 [::1]:631 [::]:*",
      "ESTAB 0 0 127.0.0.1:3000 127.0.0.1:50000",
      "LISTEN 0 511 127.0.0.1:99999 0.0.0.0:*",
      "LISTEN 0 511 127.0.0.1:0 0.0.0.0:*",
      "LISTEN",
      "",
    ].join("\n");
    expect(parseSsListening(text)).toEqual([]);
  });

  it("unescapes quoted process names and allows a missing fd", () => {
    expect(parseUsers('users:(("my \\"srv\\"",pid=7))')).toEqual([
      { command: 'my "srv"', pid: 7 },
    ]);
    expect(parseUsers("")).toEqual([]);
  });
});
