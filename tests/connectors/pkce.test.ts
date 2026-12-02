import { describe, expect, it } from "vitest";

import {
  base64UrlEncode,
  codeChallengeS256,
  generateCodeVerifier,
  generateState,
  isValidCodeVerifier,
} from "@/connectors/auth/pkce";

describe("PKCE", () => {
  it("matches the RFC 7636 Appendix B test vector", async () => {
    await expect(codeChallengeS256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).resolves.toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("generates 43-char base64url verifiers that differ every time", () => {
    const a = generateCodeVerifier();
    const b = generateCodeVerifier();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isValidCodeVerifier(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it("uses the supplied random source", () => {
    const zeros = (array: Uint8Array) => array.fill(0);
    expect(generateCodeVerifier(zeros)).toBe("A".repeat(43));
    expect(generateState(zeros)).toBe("A".repeat(43));
  });

  it("generates unguessable states", () => {
    const states = new Set(Array.from({ length: 50 }, () => generateState()));
    expect(states.size).toBe(50);
  });

  it("rejects verifiers outside RFC 7636 §4.1", async () => {
    await expect(codeChallengeS256("short")).rejects.toThrow(/43-128/);
    await expect(codeChallengeS256("a".repeat(129))).rejects.toThrow();
    await expect(codeChallengeS256(`${"a".repeat(42)}+`)).rejects.toThrow();
    await expect(codeChallengeS256("a".repeat(128))).resolves.toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("base64url-encodes without padding", () => {
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff]))).toBe("-_8");
  });
});
