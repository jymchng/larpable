import { describe, expect, it } from "vitest";
import { parsePluginsState } from "../src/ui/plugins";

describe("parsePluginsState", () => {
  it("loads valid server endpoints and user prompt instructions", () => {
    expect(parsePluginsState(JSON.stringify({ mcpServers: [{ name: "docs", url: "https://example.test/mcp" }], promptSkills: [{ name: "Style", instructions: "Be concise" }] }))).toEqual({
      mcpServers: [{ name: "docs", url: "https://example.test/mcp" }],
      promptSkills: [{ name: "Style", instructions: "Be concise" }],
    });
  });
  it("safely defaults malformed or wrong-shaped stored data", () => {
    expect(parsePluginsState("not json")).toEqual({ mcpServers: [], promptSkills: [] });
    expect(parsePluginsState(JSON.stringify({ mcpServers: [{ name: 7, url: "x" }], promptSkills: null }))).toEqual({ mcpServers: [], promptSkills: [] });
  });
});
