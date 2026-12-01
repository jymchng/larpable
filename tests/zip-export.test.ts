import { describe, expect, it } from "vitest";
import { createZip } from "../src/ui/zip-export";

describe("project ZIP export", () => {
  it("creates a ZIP containing named file entries and UTF-8 bytes", () => {
    const archive = createZip([{ path: "src/App.tsx", bytes: new TextEncoder().encode("hello") }]);
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint32(archive.length - 22, true)).toBe(0x06054b50);
    expect(new TextDecoder().decode(archive)).toContain("src/App.tsx");
    expect(view.getUint16(8, true)).toBe(0); // stored method: no dependency or lossy compression
  });
});
