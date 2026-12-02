import { describe, expect, it, vi } from "vitest";

import {
  BUILTIN_COMMANDS,
  commandQuery,
  createCommandRegistry,
  isAvailable,
  parseCommand,
  TASK_TEMPLATES,
  waitsForArguments,
  type RegisteredCommand,
} from "../../src/composer/commands";
import type {
  ComposerCommand,
  ComposerCommandContext,
  ComposerDraft,
  ComposerHostCapabilities,
  ComposerSubmission,
} from "../../src/composer/types";

const ACTION_CAPABILITIES: Record<string, keyof ComposerHostCapabilities> = {
  build: "build",
  files: "openFiles",
  terminal: "openTerminal",
  preview: "openPreview",
  settings: "openSettings",
  connectors: "openConnectors",
  stop: "stop",
  clear: "clearConversation",
};

function fullHost(): Required<ComposerHostCapabilities> {
  return {
    openFiles: vi.fn(),
    openTerminal: vi.fn(),
    openPreview: vi.fn(),
    build: vi.fn(),
    clearConversation: vi.fn(),
    openSettings: vi.fn(),
    openConnectors: vi.fn(),
    stop: vi.fn(),
  };
}

const ATTACHMENTS = [{ id: "a", kind: "workspace-file" as const, name: "a.ts", path: "src/a.ts" }];

function fakeContext(args: string, host: ComposerHostCapabilities = {}, draft: Partial<ComposerDraft> = {}) {
  const drafts: ComposerDraft[] = [];
  const submissions: ComposerSubmission[] = [];
  const context: ComposerCommandContext = {
    host,
    args,
    draft: { text: "/whatever", attachments: ATTACHMENTS, mode: "agent", ...draft },
    setDraft: (next) => drafts.push(next),
    submit: (submission) => submissions.push(submission),
  };
  return { context, drafts, submissions };
}

const registry = createCommandRegistry();
const command = (name: string): ComposerCommand => {
  const found = registry.get(name);
  if (found === undefined) throw new Error(`no command ${name}`);
  return found;
};

describe("createCommandRegistry", () => {
  it("finds commands by name or alias, case-insensitively, with or without /", () => {
    expect(registry.get("plan")?.name).toBe("plan");
    expect(registry.get("/PLAN")?.name).toBe("plan");
    expect(registry.get("  /Plan ")?.name).toBe("plan");
    expect(registry.get("explorer")?.name).toBe("files");
    expect(registry.get("/Cancel")?.name).toBe("stop");
    expect(registry.get("reset")?.name).toBe("clear");
    expect(registry.get("nope")).toBeUndefined();
  });

  it("uses the built-ins by default and exposes them", () => {
    expect(registry.commands).toBe(BUILTIN_COMMANDS);
  });

  it("rejects duplicate names and aliases", () => {
    const a: ComposerCommand = { name: "a", description: "", kind: "prompt", execute: () => undefined };
    expect(() => createCommandRegistry([a, { ...a }])).toThrow("Duplicate composer command name: /a");
    expect(() => createCommandRegistry([a, { ...a, name: "b", aliases: ["A"] }])).toThrow(/Duplicate/);
  });

  it("only offers action commands whose capability the host provides", () => {
    const none = registry.available({}).map((entry) => entry.name);
    expect(none).toEqual(["plan", "ask", "agent", "edit", "review", "fix", "explain", "test"]);
    expect(registry.available({}).every((entry) => entry.kind === "prompt")).toBe(true);

    const withBuild = registry.available({ build: () => undefined }).map((entry) => entry.name);
    expect(withBuild).toContain("build");
    expect(withBuild).not.toContain("terminal");

    expect(registry.available(fullHost())).toHaveLength(BUILTIN_COMMANDS.length);
  });

  it("isAvailable treats a command without a gate as always available", () => {
    expect(isAvailable({ name: "x", description: "", kind: "prompt", execute: () => undefined }, {})).toBe(true);
    expect(isAvailable({ name: "x", description: "", kind: "action", available: () => false, execute: () => undefined }, {})).toBe(false);
  });

  describe("filter", () => {
    it("returns every available command for an empty query", () => {
      expect(registry.filter("", {})).toEqual(registry.available({}));
      expect(registry.filter("/", {})).toEqual(registry.available({}));
    });

    it("lists prefix matches first, then name and description matches", () => {
      const names = registry.filter("re", fullHost()).map((entry) => entry.name);
      // Prefix: review, clear (alias "reset"); then substring/description: preview, …
      expect(names.slice(0, 2)).toEqual(["review", "clear"]);
      expect(names).toContain("preview");
      const index = (name: string) => names.indexOf(name);
      expect(index("preview")).toBeGreaterThan(index("clear"));
    });

    it("matches descriptions and is case-insensitive", () => {
      const names = registry.filter("/EXPLORER", fullHost()).map((entry) => entry.name);
      expect(names).toEqual(["files"]);
      const byDescription = registry.filter("connectors", {}).map((entry) => entry.name);
      expect(byDescription).toEqual([]);
      expect(registry.filter("tests", {}).map((entry) => entry.name)).toEqual(["test"]);
    });

    it("hides unavailable commands", () => {
      expect(registry.filter("build", {}).map((entry) => entry.name)).not.toContain("build");
      expect(registry.filter("build", { build: () => undefined }).map((entry) => entry.name)[0]).toBe("build");
    });
  });
});

describe("parseCommand", () => {
  it("parses a command and its arguments", () => {
    expect(parseCommand("/plan do x")).toEqual({ name: "plan", args: "do x" });
    expect(parseCommand("/Plan")).toEqual({ name: "plan", args: "" });
    expect(parseCommand("   /fix   the bug  ")).toEqual({ name: "fix", args: "the bug" });
    expect(parseCommand("/my-cmd_2 a")).toEqual({ name: "my-cmd_2", args: "a" });
  });

  it("keeps multiline arguments", () => {
    expect(parseCommand("/fix line one\nline two\n")).toEqual({ name: "fix", args: "line one\nline two" });
    expect(parseCommand("/fix\nonly next line")).toEqual({ name: "fix", args: "only next line" });
  });

  it("rejects anything that is not a command at the start", () => {
    expect(parseCommand("hello /plan")).toBeNull();
    expect(parseCommand("/")).toBeNull();
    expect(parseCommand("/1abc")).toBeNull();
    expect(parseCommand("/plan/x")).toBeNull();
    expect(parseCommand("")).toBeNull();
  });
});

describe("commandQuery", () => {
  it("returns the partial name while typing", () => {
    expect(commandQuery("/re")).toBe("re");
    expect(commandQuery("/")).toBe("");
    expect(commandQuery("/re x")).toBeNull();
    expect(commandQuery("re")).toBeNull();
    expect(commandQuery(" /re")).toBeNull();
  });
});

describe("waitsForArguments", () => {
  it("is true only for commands with an argument hint", () => {
    expect(waitsForArguments(command("fix"))).toBe(true);
    expect(waitsForArguments(command("review"))).toBe(true);
    expect(waitsForArguments(command("plan"))).toBe(false);
    expect(waitsForArguments(command("build"))).toBe(false);
  });

  it("matches the documented hints", () => {
    const hints = Object.fromEntries(BUILTIN_COMMANDS.filter((entry) => entry.argsHint !== undefined).map((entry) => [entry.name, entry.argsHint]));
    expect(hints).toEqual({ review: "[focus]", fix: "<issue>", explain: "[what]", test: "[scope]" });
  });
});

describe("TASK_TEMPLATES", () => {
  it("varies with and without arguments", () => {
    expect(TASK_TEMPLATES.review("")).toMatch(/^Review the current project\. /);
    expect(TASK_TEMPLATES.review("auth")).toMatch(/^Review the current project, focusing on: auth\. /);
    expect(TASK_TEMPLATES.review("")).toContain("Do not change any files.");
    expect(TASK_TEMPLATES.fix("crash")).toMatch(/^Investigate and fix this issue: crash\. /);
    expect(TASK_TEMPLATES.explain("")).toMatch(/^Explain the attached files, or the current project/);
    expect(TASK_TEMPLATES.explain("the router")).toMatch(/^Explain the router\. /);
    expect(TASK_TEMPLATES.test("")).toMatch(/^Run the project's relevant tests\. /);
    expect(TASK_TEMPLATES.test("api")).toMatch(/^Run the tests relevant to: api\. /);
    expect(TASK_TEMPLATES.test("")).toContain("say so instead of inventing results");
  });
});

describe("command execution", () => {
  describe("mode commands", () => {
    it.each([
      ["plan", "plan"],
      ["ask", "ask"],
      ["agent", "agent"],
      ["edit", "agent"],
    ] as const)("/%s without arguments switches to %s mode and clears the text", async (name, mode) => {
      const { context, drafts, submissions } = fakeContext("   ", {}, { mode: name === "agent" || name === "edit" ? "ask" : "agent" });
      await command(name).execute(context);
      expect(submissions).toEqual([]);
      expect(drafts).toEqual([{ text: "", attachments: ATTACHMENTS, mode }]);
      expect((command(name) as RegisteredCommand).mode).toBe(mode);
    });

    it.each([
      ["plan", "plan"],
      ["ask", "ask"],
      ["agent", "agent"],
      ["edit", "agent"],
    ] as const)("/%s with arguments submits them in %s mode with the draft attachments", async (name, mode) => {
      const { context, drafts, submissions } = fakeContext("  do the thing ");
      await command(name).execute(context);
      expect(drafts).toEqual([]);
      expect(submissions).toEqual([{ text: "do the thing", attachments: ATTACHMENTS, mode }]);
    });
  });

  describe("task commands", () => {
    it.each([
      ["review", "ask"],
      ["explain", "ask"],
      ["test", "agent"],
    ] as const)("/%s without arguments submits its template in %s mode", async (name, mode) => {
      const { context, drafts, submissions } = fakeContext("");
      await command(name).execute(context);
      expect(drafts).toEqual([]);
      expect(submissions).toEqual([{ text: TASK_TEMPLATES[name](""), attachments: ATTACHMENTS, mode }]);
    });

    it.each([
      ["review", "ask"],
      ["explain", "ask"],
      ["test", "agent"],
      ["fix", "agent"],
    ] as const)("/%s with arguments submits its template in %s mode", async (name, mode) => {
      const { context, submissions } = fakeContext("  the login form ");
      await command(name).execute(context);
      expect(submissions).toEqual([{ text: TASK_TEMPLATES[name]("the login form"), attachments: ATTACHMENTS, mode }]);
    });

    it("/fix without arguments puts the command back and does not submit", async () => {
      const { context, drafts, submissions } = fakeContext("  ", {}, { mode: "plan" });
      await command("fix").execute(context);
      expect(submissions).toEqual([]);
      expect(drafts).toEqual([{ text: "/fix ", attachments: ATTACHMENTS, mode: "plan" }]);
    });
  });

  describe("action commands", () => {
    it.each(Object.entries(ACTION_CAPABILITIES))("/%s calls host.%s and clears the draft text", async (name, capability) => {
      const host = fullHost();
      const { context, drafts, submissions } = fakeContext("ignored args", host, { mode: "plan" });
      const entry = command(name);
      expect(entry.kind).toBe("action");
      expect(entry.available?.({})).toBe(false);
      expect(entry.available?.({ [capability]: () => undefined })).toBe(true);
      await entry.execute(context);
      expect(host[capability]).toHaveBeenCalledTimes(1);
      for (const [other, otherCapability] of Object.entries(ACTION_CAPABILITIES)) {
        if (other !== name) expect(host[otherCapability]).not.toHaveBeenCalled();
      }
      expect(submissions).toEqual([]);
      expect(drafts).toEqual([{ text: "", attachments: ATTACHMENTS, mode: "plan" }]);
    });

    it("covers every action command in the registry", () => {
      const actions = BUILTIN_COMMANDS.filter((entry) => entry.kind === "action").map((entry) => entry.name);
      expect(actions.sort()).toEqual(Object.keys(ACTION_CAPABILITIES).sort());
    });

    it("/clear calls the host directly (the host confirms)", async () => {
      const clearConversation = vi.fn();
      const { context } = fakeContext("", { clearConversation });
      await command("clear").execute(context);
      expect(clearConversation).toHaveBeenCalledTimes(1);
    });

    it("an action without its capability does nothing but clear the text", async () => {
      const { context, drafts } = fakeContext("", {});
      await command("build").execute(context);
      expect(drafts).toEqual([{ text: "", attachments: ATTACHMENTS, mode: "agent" }]);
    });
  });
});
