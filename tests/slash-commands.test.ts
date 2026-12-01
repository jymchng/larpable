import { describe, expect, it } from "vitest";

import { filterSlashCommands, matchSlashCommand, SLASH_COMMANDS } from "../src/ui/slash-commands";

describe("slash command registry", () => {
  it("includes the 20 requested command definitions with unique IDs", () => {
    const expected = ["clear", "stop", "help", "new", "model", "tools", "status", "settings", "preview", "agent", "files", "changes", "build", "terminal", "theme", "export", "retry", "undo", "compact", "explain"];
    expect(SLASH_COMMANDS.map(({ id }) => id)).toEqual(expected);
    expect(new Set(SLASH_COMMANDS.map(({ id }) => id)).size).toBe(expected.length);
    for (const command of SLASH_COMMANDS) {
      expect(command.label).toBe(`/${command.id}`);
      expect(command.description.length).toBeGreaterThan(0);
    }
  });

  it("marks model-backed compact and explain commands as model-required", () => {
    expect(SLASH_COMMANDS.find(({ id }) => id === "compact")?.requiresModel).toBe(true);
    expect(SLASH_COMMANDS.find(({ id }) => id === "explain")?.requiresModel).toBe(true);
    expect(SLASH_COMMANDS.filter(({ requiresModel }) => requiresModel).map(({ id }) => id)).toEqual(["compact", "explain"]);
  });

  it("filters by ID, label, description, and keyword", () => {
    expect(filterSlashCommands("/changes").map(({ id }) => id)).toContain("changes");
    expect(filterSlashCommands("model").map(({ id }) => id)).toContain("compact");
    expect(filterSlashCommands("conversation").map(({ id }) => id)).toContain("new");
  });

  it("returns all definitions for an empty query and none for an unmatched query", () => {
    expect(filterSlashCommands("  ")).toEqual([...SLASH_COMMANDS]);
    expect(filterSlashCommands("not-a-command")).toEqual([]);
  });

  it("matches IDs and labels exactly, case-insensitively, with optional slash", () => {
    expect(matchSlashCommand(" /NEW ")?.id).toBe("new");
    expect(matchSlashCommand("/dashboard")).toBeUndefined();
    expect(matchSlashCommand("new-proj")).toBeUndefined();
    expect(matchSlashCommand("/new conversation")).toBeUndefined();
    expect(matchSlashCommand("/")).toBeUndefined();
  });
});
