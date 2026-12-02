import { describe, expect, it } from "vitest";

import { findTerminalPorts, findTerminalUrls, stripAnsi } from "../../src/ports/terminal-urls";

describe("findTerminalUrls", () => {
  it("finds the PRD §11.2 examples", () => {
    const text = "http://localhost:3000\nhttp://127.0.0.1:5173\nhttp://localhost:8000";
    expect(findTerminalUrls(text)).toEqual([
      { url: "http://localhost:3000", port: 3000, index: 0, length: 21 },
      { url: "http://127.0.0.1:5173", port: 5173, index: 22, length: 21 },
      { url: "http://localhost:8000", port: 8000, index: 44, length: 21 },
    ]);
  });

  it("reads Vite's coloured banner", () => {
    const vite =
      "  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m\n";
    const [match] = findTerminalUrls(vite);
    expect(match).toMatchObject({ url: "http://localhost:5173/", port: 5173 });
    const plain = stripAnsi(vite);
    expect(plain.slice(match?.index, (match?.index ?? 0) + (match?.length ?? 0))).toBe(
      "http://localhost:5173/",
    );
  });

  it("keeps paths and queries, drops sentence punctuation", () => {
    expect(findTerminalUrls("Open http://localhost:8080/dashboard?tab=users.")[0]?.url).toBe(
      "http://localhost:8080/dashboard?tab=users",
    );
    expect(findTerminalUrls("(see https://0.0.0.0:4443/api)")[0]).toMatchObject({
      url: "https://0.0.0.0:4443/api",
      port: 4443,
    });
    expect(findTerminalUrls("at http://[::1]:3000/, ok")[0]?.url).toBe("http://[::1]:3000/");
  });

  it("ignores remote hosts, missing ports and out-of-range ports", () => {
    expect(
      findTerminalUrls(
        "https://example.com:3000 http://localhost/ http://localhost:70000 http://localhost:0 xhttp://localhost:1",
      ),
    ).toEqual([]);
  });

  it("strips OSC hyperlinks and other escapes", () => {
    const osc = "\u001b]8;;http://localhost:3000\u0007link\u001b]8;;\u0007 ready";
    expect(stripAnsi(osc)).toBe("link ready");
    expect(stripAnsi("a\u001b(Bb\u009b31mc")).toBe("abc");
  });

  it("lists distinct ports", () => {
    expect(findTerminalPorts("http://localhost:3000 http://127.0.0.1:3000/x http://localhost:3001")).toEqual([
      3000, 3001,
    ]);
  });
});
