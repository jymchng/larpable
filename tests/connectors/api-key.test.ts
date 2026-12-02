import { describe, expect, it } from "vitest";

import { buildAuthorizationHeaderValue, isHeaderToken, maskSecret, validateApiKeyInput } from "@/connectors/auth/api-key";

const REAL = "fake-api-key-0123456789abk2L1";

describe("validateApiKeyInput", () => {
  it("accepts and trims a real-looking key", () => {
    expect(validateApiKeyInput(`  ${REAL}\n`)).toEqual({ ok: true, secret: REAL });
  });

  it.each([
    [undefined, "Enter the key"],
    ["   ", "Enter the key"],
    ["short1", "too short"],
    ["a".repeat(4097).replace(/^a/, "b"), "too long"],
    ["abc def ghi jkl", "spaces"],
    ["Bearer abcdefghijkl", "prefix"],
    ["token abcdefghijkl", "prefix"],
    ["abcd\u0000efghijkl", "control"],
    ["abcdéfghijkl", "HTTP header"],
    ["<YOUR_API_KEY>", "placeholder"],
    ["your_api_key_here", "placeholder"],
    ["YOUR-TOKEN", "placeholder"],
    ["{{api_token}}", "placeholder"],
    ["${API_KEY}", "placeholder"],
    ["xxxxxxxxxxxx", "placeholder"],
    ["************", "placeholder"],
    ["api_key_here", "placeholder"],
    ["changeme", "placeholder"],
    ["password", "placeholder"],
  ])("rejects %j", (input, reason) => {
    const result = validateApiKeyInput(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain(reason);
      if (typeof input === "string" && input.trim().length >= 6) expect(result.reason).not.toContain(input.trim());
    }
  });
});

describe("maskSecret", () => {
  it("reveals only the last four characters of long keys", () => {
    expect(maskSecret(REAL)).toBe("••••k2L1");
    expect(maskSecret(REAL)).not.toContain(REAL.slice(0, 8));
  });

  it("reveals nothing (not even the length) for short keys", () => {
    expect(maskSecret("abcdefgh")).toBe("••••••••");
    expect(maskSecret("abcdefghijklmno")).toBe("••••••••");
  });
});

describe("buildAuthorizationHeaderValue", () => {
  it("joins scheme and secret", () => {
    expect(buildAuthorizationHeaderValue("Bearer", "tok")).toBe("Bearer tok");
    expect(buildAuthorizationHeaderValue(undefined, "tok")).toBe("tok");
    expect(buildAuthorizationHeaderValue("  ", "tok")).toBe("tok");
  });

  it("refuses a scheme that would inject into the header", () => {
    expect(() => buildAuthorizationHeaderValue("Bearer x\r\nCookie:", "tok")).toThrow(/scheme/);
  });

  it("isHeaderToken", () => {
    expect(isHeaderToken("X-API-Key")).toBe(true);
    expect(isHeaderToken("Bad Header")).toBe(false);
    expect(isHeaderToken("")).toBe(false);
  });
});
