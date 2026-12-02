import { describe, expect, it } from "vitest";

import { imageMimeFor, isKnownBinary, languageFor, previewKindFor, registerLanguage, typeLabelFor } from "@/ui/explorer/file-kind";

describe("file kinds", () => {
  it("maps languages and falls back to plain text", () => {
    expect(languageFor("a.ts").id).toBe("typescript");
    expect(languageFor("a.tsx").id).toBe("tsx");
    expect(languageFor("a.jsx").id).toBe("jsx");
    expect(languageFor("a.mjs").id).toBe("javascript");
    expect(languageFor("a.py").label).toBe("Python");
    expect(languageFor("a.css").id).toBe("css");
    expect(languageFor("README").id).toBe("plain");
  });

  it("is extensible", () => {
    expect(languageFor("x.rs").id).toBe("plain");
    registerLanguage("RS", { id: "rust", label: "Rust" });
    expect(languageFor("x.rs")).toEqual({ id: "rust", label: "Rust" });
  });

  it("chooses previews", () => {
    expect(previewKindFor("a.PNG")).toBe("image");
    expect(previewKindFor("a.svg")).toBe("svg");
    expect(previewKindFor("a.md")).toBe("markdown");
    expect(previewKindFor("a.markdown")).toBe("markdown");
    expect(previewKindFor("a.json")).toBe("json");
    expect(previewKindFor("a.htm")).toBe("html");
    expect(previewKindFor("a.wasm")).toBe("binary");
    expect(previewKindFor("a.ts")).toBe("text");
    expect(isKnownBinary("a.zip")).toBe(true);
    expect(isKnownBinary("a.jpg")).toBe(true);
    expect(isKnownBinary("a.svg")).toBe(false);
  });

  it("gives image MIME types", () => {
    expect(imageMimeFor("a.svg")).toBe("image/svg+xml");
    expect(imageMimeFor("a.jpg")).toBe("image/jpeg");
    expect(imageMimeFor("a.ico")).toBe("image/x-icon");
    expect(imageMimeFor("a.webp")).toBe("image/webp");
    expect(imageMimeFor("noext")).toBe("image/png");
  });

  it("labels types", () => {
    expect(typeLabelFor("src", "directory")).toBe("Folder");
    expect(typeLabelFor("l", "symlink")).toBe("Symbolic link");
    expect(typeLabelFor("a.png")).toBe("PNG image");
    expect(typeLabelFor("a.pdf")).toBe("PDF file");
    expect(typeLabelFor("a.ts")).toBe("TypeScript");
    expect(typeLabelFor(".env")).toBe("Configuration");
    expect(typeLabelFor("notes")).toBe("Plain text");
  });
});
