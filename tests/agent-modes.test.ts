/**
 * Agent modes (PRD 06 §5.8): Plan and Ask run with read-only tools only, and the prompt says so.
 *
 * The restriction is enforced by the session (the tools the provider receives), not by the
 * prompt; the prompt section only explains it. Both halves are asserted on what the provider
 * actually received, fixed and connector (dynamic) tools alike.
 */

import { describe, expect, it } from "vitest";

import { MODE_RULES, buildSystemPrompt, type AgentMode } from "../src/agent/prompt";
import { createAgentSession, type AgentSessionOptions } from "../src/agent/session";
import { defineTool, success, type AgentTool } from "../src/agent/tools/types";
import { FakeEnvironment } from "../src/env/fake-environment";
import { MockProvider } from "../src/llm/mock";

function tool(name: string, readOnly: boolean): AgentTool {
  return defineTool(
    { name, description: `${name} tool`, readOnly, parameters: { type: "object", description: `${name} arguments`, properties: {} } },
    async () => success(`${name} ran`),
  );
}

const FIXED = [tool("read_file", true), tool("write_file", false), tool("list_files", true), tool("run_command", false)];
const CAPS = { build: true, netlify: true, preview: true };

function systemOf(provider: MockProvider, request = 0): string {
  const first = provider.requests[request]?.messages[0] as { role: string; content: unknown };
  expect(first.role).toBe("system");
  return String(first.content);
}

function toolNames(provider: MockProvider, request = 0): string[] {
  return (provider.requests[request]?.tools ?? []).map((definition) => definition.name);
}

function session(extra: Partial<AgentSessionOptions> = {}) {
  const provider = new MockProvider({ turns: [{ text: "ok" }], repeatLast: 10 });
  const created = createAgentSession({ provider, environment: new FakeEnvironment(), tools: FIXED, ...extra });
  return { provider, session: created };
}

describe("buildSystemPrompt mode section", () => {
  const base = { root: "/workspace", tools: FIXED.map((t) => t.definition), capabilities: CAPS };

  it("adds no mode section without a mode, or in agent mode", () => {
    const none = buildSystemPrompt(base);
    const agent = buildSystemPrompt({ ...base, mode: "agent" });
    expect(agent).toBe(none);
    expect(none).not.toMatch(/^# Plan mode$/m);
    expect(none).not.toMatch(/^# Ask mode$/m);
  });

  it.each<[Exclude<AgentMode, "agent">, string]>([
    ["plan", "Plan"],
    ["ask", "Ask"],
  ])("adds the %s section with every rule, before the truthfulness section", (mode, heading) => {
    const text = buildSystemPrompt({ ...base, mode });
    expect(text).toMatch(new RegExp(`^# ${heading} mode$`, "m"));
    for (const rule of MODE_RULES[mode]) expect(text).toContain(`- ${rule}`);
    const other = mode === "plan" ? "Ask" : "Plan";
    expect(text).not.toMatch(new RegExp(`^# ${other} mode$`, "m"));
    const modeAt = text.indexOf(`# ${heading} mode`);
    expect(modeAt).toBeGreaterThan(text.indexOf("# How to work"));
    expect(modeAt).toBeLessThan(text.indexOf("# Never claim what you cannot show"));
  });

  it("states the read-only restriction in both modes", () => {
    expect(MODE_RULES.plan.join(" ")).toMatch(/cannot change files/);
    expect(MODE_RULES.ask.join(" ")).toMatch(/cannot change files/);
    expect(MODE_RULES.plan.join(" ")).toMatch(/numbered implementation plan/);
  });
});

describe("AgentSession modes", () => {
  it("agent mode (default and explicit) offers every tool and the plain prompt", async () => {
    const { provider, session: s } = session();
    await s.send("hello");
    await s.send("again", { mode: "agent" });
    expect(toolNames(provider, 0)).toEqual(["read_file", "write_file", "list_files", "run_command"]);
    expect(toolNames(provider, 1)).toEqual(["read_file", "write_file", "list_files", "run_command"]);
    const plain = buildSystemPrompt({ root: "/workspace", tools: FIXED.map((t) => t.definition), capabilities: { build: false, netlify: false, preview: false } });
    expect(systemOf(provider, 0)).toBe(plain);
    expect(systemOf(provider, 1)).toBe(plain);
  });

  it.each<Exclude<AgentMode, "agent">>(["plan", "ask"])("%s mode offers only read-only tools and adds the mode section", async (mode) => {
    const { provider, session: s } = session();
    await s.send("what would you change?", { mode });
    expect(toolNames(provider)).toEqual(["read_file", "list_files"]);
    expect(provider.requests[0]?.tools.every((definition) => definition.readOnly)).toBe(true);
    const system = systemOf(provider);
    expect(system).toContain(`# ${mode === "plan" ? "Plan" : "Ask"} mode`);
    for (const rule of MODE_RULES[mode]) expect(system).toContain(rule);
  });

  it("the mode is per turn: the next agent turn gets every tool back", async () => {
    const { provider, session: s } = session();
    await s.send("plan it", { mode: "plan" });
    await s.send("do it");
    expect(toolNames(provider, 0)).toEqual(["read_file", "list_files"]);
    expect(toolNames(provider, 1)).toEqual(["read_file", "write_file", "list_files", "run_command"]);
    expect(systemOf(provider, 1)).not.toContain("# Plan mode");
  });

  it("removes non-read-only connector (dynamic) tools too, keeps read-only ones, and keeps the connectors section", async () => {
    const dynamic = [tool("docs_search", true), tool("docs_delete_page", false), tool("write_file", true)];
    const { provider, session: s } = session({
      dynamicTools: () => ({ tools: dynamic, instructions: "# Connected apps\n\nAcme Docs is connected." }),
    });
    await s.send("look it up", { mode: "ask" });
    // The fixed write_file wins the name clash (and is then removed for not being read-only).
    expect(toolNames(provider)).toEqual(["read_file", "list_files", "docs_search"]);
    const system = systemOf(provider);
    expect(system).toContain("Acme Docs is connected.");
    expect(system).toContain("# Ask mode");

    await s.send("now act");
    expect(toolNames(provider, 1)).toEqual(["read_file", "write_file", "list_files", "run_command", "docs_search", "docs_delete_page"]);
    expect(systemOf(provider, 1)).toContain("Acme Docs is connected.");
    expect(systemOf(provider, 1)).not.toContain("# Ask mode");
  });

  it("a blank connectors section in plan mode still builds the mode prompt", async () => {
    const { provider, session: s } = session({ dynamicTools: () => ({ tools: [tool("docs_search", true)], instructions: "   " }) });
    await s.send("plan", { mode: "plan" });
    expect(toolNames(provider)).toEqual(["read_file", "list_files", "docs_search"]);
    expect(systemOf(provider)).toContain("# Plan mode");
  });

  it("a throwing connector layer falls back to the fixed tools, still restricted in plan mode", async () => {
    const { provider, session: s } = session({
      dynamicTools: () => {
        throw new Error("connector layer broke");
      },
    });
    await s.send("plan", { mode: "plan" });
    await s.send("act");
    expect(toolNames(provider, 0)).toEqual(["read_file", "list_files"]);
    expect(systemOf(provider, 0)).toContain("# Plan mode");
    expect(toolNames(provider, 1)).toEqual(["read_file", "write_file", "list_files", "run_command"]);
    expect(systemOf(provider, 1)).not.toContain("# Plan mode");
  });

  it("a write the model asks for in plan mode is not executed", async () => {
    const provider = new MockProvider({
      turns: [{ toolCalls: [{ name: "write_file", arguments: {} }] }, { text: "Here is the plan." }],
    });
    let wrote = false;
    const writer = defineTool(
      { name: "write_file", description: "write", readOnly: false, parameters: { type: "object", description: "args", properties: {} } },
      async () => {
        wrote = true;
        return success("written");
      },
    );
    const s = createAgentSession({ provider, environment: new FakeEnvironment(), tools: [tool("read_file", true), writer] });
    await s.send("plan", { mode: "plan" });
    expect(wrote).toBe(false);
  });

  // BUG (src/agent/session.ts:164 and :194, forTurn): `promptOptions.tools` is the full fixed tool set, so
  // in Plan/Ask the "# What you can do in this session" list still offers write_file and
  // run_command, contradicting both the tools the provider receives and the prompt.ts contract
  // ("The prompt lists exactly these and no others"). Flip to `it` once forTurn passes the
  // restricted definitions into buildSystemPrompt.
  it("plan mode's tool list in the prompt names only the read-only tools", async () => {
    const { provider, session: s } = session();
    await s.send("plan", { mode: "plan" });
    const list = systemOf(provider).split("# What you can do in this session")[1]?.split("\n# ")[0] ?? "";
    expect(list).toContain("read_file");
    expect(list).not.toContain("write_file");
    expect(list).not.toContain("run_command");
  });
});
