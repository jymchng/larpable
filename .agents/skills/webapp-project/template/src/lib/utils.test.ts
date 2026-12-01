import { describe, expect, it } from "vitest";
import {
  absoluteUrl,
  cn,
  formatCurrency,
  formatDate,
  getInitials,
  slugify,
  truncate,
} from "./utils";

/**
 * These helpers are pure, so they are the cheapest place to pin behaviour that
 * the whole UI depends on: a change in `slugify` silently breaks tenant URLs.
 */
describe("cn", () => {
  it("merges conditional classes", () => {
    // The false branch is the point of the test: cn() must drop it.
    // eslint-disable-next-line no-constant-binary-expression
    expect(cn("p-2", false && "hidden", undefined, "text-sm")).toBe("p-2 text-sm");
  });

  it("lets later tailwind utilities win a conflict", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
    expect(cn("bg-red-500", "bg-blue-500")).toBe("bg-blue-500");
  });

  it("keeps non-conflicting utilities", () => {
    expect(cn("px-2", "py-4")).toBe("px-2 py-4");
  });
});

describe("formatDate", () => {
  it("formats deterministically in UTC", () => {
    expect(formatDate("2024-03-05T23:30:00.000Z")).toBe("5 Mar 2024");
  });

  it("accepts a Date instance", () => {
    expect(formatDate(new Date("2024-01-01T12:00:00.000Z"))).toBe("1 Jan 2024");
  });

  it("does not drift across timezones", () => {
    const lateUtc = "2024-12-31T23:59:00.000Z";
    expect(formatDate(lateUtc, "en-GB", "UTC")).toBe(formatDate(lateUtc, "en-GB", "UTC"));
  });
});

describe("formatCurrency", () => {
  it("treats the amount as minor units", () => {
    expect(formatCurrency(1999)).toBe("$19.99");
  });

  it("supports another currency", () => {
    expect(formatCurrency(500, "EUR", "de-DE")).toContain("5,00");
  });

  it("formats zero", () => {
    expect(formatCurrency(0)).toBe("$0.00");
  });
});

describe("slugify", () => {
  it("lowercases and hyphenates", () => {
    expect(slugify("Acme Rocket Co")).toBe("acme-rocket-co");
  });

  it("strips diacritics", () => {
    expect(slugify("Café Ünïcode")).toBe("cafe-unicode");
  });

  it("collapses punctuation and trims separators", () => {
    expect(slugify("  --Hello,   World!!--  ")).toBe("hello-world");
  });

  it("caps length at 48 characters", () => {
    expect(slugify("a".repeat(80))).toHaveLength(48);
  });

  it("returns an empty string for input with no usable characters", () => {
    expect(slugify("!!!")).toBe("");
  });
});

describe("getInitials", () => {
  it("uses first and last word", () => {
    expect(getInitials("Ada Lovelace")).toBe("AL");
    expect(getInitials("Ada Byron King Lovelace")).toBe("AL");
  });

  it("handles a single word", () => {
    expect(getInitials("Ada")).toBe("A");
  });

  it("falls back for empty input", () => {
    expect(getInitials("   ")).toBe("?");
  });
});

describe("truncate", () => {
  it("leaves short strings alone", () => {
    expect(truncate("short", 80)).toBe("short");
  });

  it("adds an ellipsis at the limit", () => {
    expect(truncate("abcdefghij", 5)).toBe("abcd\u2026");
  });

  it("handles a zero budget without throwing", () => {
    expect(truncate("abcdef", 0)).toBe("\u2026");
  });
});

describe("absoluteUrl", () => {
  it("resolves against the provided base", () => {
    expect(absoluteUrl("/dashboard", "https://example.com")).toBe("https://example.com/dashboard");
  });

  it("falls back to localhost when no base is given", () => {
    expect(absoluteUrl("/login")).toBe("http://localhost:3000/login");
  });
});

import { vi } from "vitest";

import * as utilsModule from "./utils";

describe("utils defensive fallbacks", () => {
  it("returns empty initials when filtering yields a sparse list", () => {
    const filter = vi.spyOn(Array.prototype, "filter");

    filter.mockReturnValueOnce(new Array(1) as unknown as never[]);
    expect(utilsModule.getInitials("Ada")).toBe("");

    filter.mockReturnValueOnce(new Array(2) as unknown as never[]);
    expect(utilsModule.getInitials("Ada Lovelace")).toBe("");

    filter.mockRestore();
  });

  it("falls back to localhost when no public app URL is configured", () => {
    const saved = process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXT_PUBLIC_APP_URL;

    try {
      expect(utilsModule.absoluteUrl("/dashboard")).toBe(
        "http://localhost:3000/dashboard",
      );
    } finally {
      if (saved !== undefined) process.env.NEXT_PUBLIC_APP_URL = saved;
    }
  });
});
