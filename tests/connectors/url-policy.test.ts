import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defaultAllowLocalNetwork,
  isPrivateAddress,
  MAX_URL_LENGTH,
  originOf,
  parseIPv4,
  parseIPv6,
  validateServerUrl,
} from "@/connectors/net/url-policy";

describe("validateServerUrl", () => {
  it("accepts a public https URL and strips the fragment", () => {
    const result = validateServerUrl("  https://mcp.example.com/mcp?x=1#frag  ");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.url.href).toBe("https://mcp.example.com/mcp?x=1");
  });

  it.each([
    ["", "Enter a URL."],
    ["not a url", "not a valid URL"],
    ["ftp://example.com/", "https://"],
    ["javascript:alert(1)", "https://"],
    ["data:text/html,hi", "https://"],
    ["file:///etc/passwd", "https://"],
    ["http://example.com/mcp", "must use https://"],
    ["https://user:pass@example.com/", "user name or password"],
    ["https://user@example.com/", "user name or password"],
  ])("refuses %s", (raw, reason) => {
    const result = validateServerUrl(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(reason);
  });

  it("refuses non-string input and over-long URLs", () => {
    expect(validateServerUrl(42 as unknown as string).ok).toBe(false);
    expect(validateServerUrl(`https://example.com/${"a".repeat(MAX_URL_LENGTH)}`)).toMatchObject({ ok: false });
  });

  it("never echoes the URL (which may hold a secret) in the reason", () => {
    const result = validateServerUrl("https://user:supersecretpw@example.com/");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain("supersecretpw");
  });

  it.each([
    "https://localhost/mcp",
    "https://localhost./mcp",
    "https://foo.localhost/",
    "https://127.0.0.1/",
    "https://127.1.2.3/",
    "https://2130706433/",
    "https://0x7f000001/",
    "https://0177.0.0.1/",
    "https://0x7f.1/",
    "https://10.0.0.5/",
    "https://172.16.4.4/",
    "https://172.31.255.255/",
    "https://192.168.1.1/",
    "https://100.64.0.1/",
    "https://169.254.10.10/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[::ffff:10.0.0.1]/",
    "https://[fc00::1]/",
    "https://[fd12:3456::1]/",
    "https://[fe80::1]/",
    "https://[64:ff9b::a00:1]/",
    "https://[2002:c0a8:0101::1]/",
    "https://printer.local/",
    "https://db.internal/",
    "https://intranet/",
    "https://router.home.arpa/",
  ])("refuses private/local host %s by default", (raw) => {
    const result = validateServerUrl(raw);
    expect(result.ok).toBe(false);
  });

  it.each([
    "https://169.254.169.254/latest/meta-data",
    "https://0.0.0.0/",
    "https://224.0.0.1/",
    "https://255.255.255.255/",
    "https://[::]/",
    "https://[ff02::1]/",
    "https://[fd00:ec2::254]/",
    "https://[::ffff:169.254.169.254]/",
  ])("always refuses reserved/metadata address %s, even with local network allowed", (raw) => {
    expect(validateServerUrl(raw, { allowLocalNetwork: true }).ok).toBe(false);
  });

  it("allows local hosts when local network access is allowed", () => {
    expect(validateServerUrl("http://localhost:3000/mcp", { allowLocalNetwork: true }).ok).toBe(true);
    expect(validateServerUrl("http://127.0.0.1:3000/mcp", { allowLocalNetwork: true }).ok).toBe(true);
    expect(validateServerUrl("http://[::1]:3000/mcp", { allowLocalNetwork: true }).ok).toBe(true);
    expect(validateServerUrl("https://192.168.1.10/mcp", { allowLocalNetwork: true }).ok).toBe(true);
    expect(validateServerUrl("https://printer.local/", { allowLocalNetwork: true }).ok).toBe(true);
  });

  it("still requires https for non-loopback hosts when local network access is allowed", () => {
    const lan = validateServerUrl("http://192.168.1.10/mcp", { allowLocalNetwork: true });
    expect(lan.ok).toBe(false);
    const local = validateServerUrl("http://localhost:3000/");
    expect(local).toMatchObject({ ok: false });
    if (!local.ok) expect(local.reason).toContain("runs locally");
  });

  it("accepts public IP literals", () => {
    expect(validateServerUrl("https://8.8.8.8/").ok).toBe(true);
    expect(validateServerUrl("https://[2606:4700::1111]/").ok).toBe(true);
  });
});

describe("isPrivateAddress", () => {
  it("classifies IPv4 ranges", () => {
    for (const host of ["10.1.1.1", "127.0.0.1", "192.168.0.1", "172.20.0.1", "100.127.255.255", "169.254.169.254", "0.0.0.0", "198.18.0.1", "192.0.2.1", "240.0.0.1"]) {
      expect(isPrivateAddress(host), host).toBe(true);
    }
    for (const host of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "1.1.1.1", "example.com"]) {
      expect(isPrivateAddress(host), host).toBe(false);
    }
  });

  it("classifies IPv6 ranges including embedded IPv4", () => {
    for (const host of ["::1", "[::1]", "::", "fe80::1%eth0", "fc00::", "::ffff:192.168.1.1", "::ffff:c0a8:101", "::127.0.0.1", "2001:db8::1", "ff02::1", "fec0::1", "100::1"]) {
      expect(isPrivateAddress(host), host).toBe(true);
    }
    for (const host of ["2606:4700::1111", "::ffff:8.8.8.8", "2002:0808:0808::1", "64:ff9b::808:808", "::8.8.8.8"]) {
      expect(isPrivateAddress(host), host).toBe(false);
    }
  });
});

describe("address parsers", () => {
  it("parse IPv4 in every inet_aton spelling", () => {
    expect(parseIPv4("127.0.0.1")).toBe(0x7f000001);
    expect(parseIPv4("2130706433")).toBe(0x7f000001);
    expect(parseIPv4("0x7f.0.0.1")).toBe(0x7f000001);
    expect(parseIPv4("0177.1")).toBe(0x7f000001);
    expect(parseIPv4("0x")).toBe(0);
    expect(parseIPv4("1.2.3.4.")).toBe(0x01020304);
    expect(parseIPv4("256.1.1.1")).toBeUndefined();
    expect(parseIPv4("1.2.3.4.5")).toBeUndefined();
    expect(parseIPv4("1.2.65536")).toBeUndefined();
    expect(parseIPv4("example.com")).toBeUndefined();
    expect(parseIPv4("")).toBeUndefined();
  });

  it("parse IPv6", () => {
    expect(parseIPv6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6("1:2:3:4:5:6:7:8")).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseIPv6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
    expect(parseIPv6("1:2:3")).toBeUndefined();
    expect(parseIPv6("1::2::3")).toBeUndefined();
    expect(parseIPv6("::ffff:1.2.3.999")).toBeUndefined();
    expect(parseIPv6("::ffff:1.2.3")).toBeUndefined();
    expect(parseIPv6("gggg::1")).toBeUndefined();
    expect(parseIPv6("1:2:3:4:5:6:7::8")).toBeUndefined();
    expect(parseIPv6("example.com")).toBeUndefined();
  });
});

describe("defaultAllowLocalNetwork / originOf", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is false without a location and for a deployed origin", () => {
    expect(defaultAllowLocalNetwork()).toBe(false);
    vi.stubGlobal("location", { hostname: "larpable.example.com" });
    expect(defaultAllowLocalNetwork()).toBe(false);
  });

  it("is true when the app runs on localhost", () => {
    vi.stubGlobal("location", { hostname: "localhost" });
    expect(defaultAllowLocalNetwork()).toBe(true);
    vi.stubGlobal("location", { hostname: "[::1]" });
    expect(defaultAllowLocalNetwork()).toBe(true);
    vi.stubGlobal("location", { hostname: "127.0.0.1" });
    expect(defaultAllowLocalNetwork()).toBe(true);
  });

  it("originOf", () => {
    expect(originOf("https://a.example.com:8443/x?y")).toBe("https://a.example.com:8443");
    expect(originOf("nope")).toBeUndefined();
  });
});
