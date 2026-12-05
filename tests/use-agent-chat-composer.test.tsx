// @vitest-environment jsdom

/**
 * useAgentChat × Composer (PRD 06 §5.8–5.10, §6.12): the helpers that turn a Composer submission
 * into a controller submission and attribute the agent's file changes, and the hook's `submit`
 * path end to end against a real session and a scripted provider.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent, ToolExecution } from "../src/agent/loop";
import type { ComposerSubmission } from "../src/composer/types";
import { FakeEnvironment } from "../src/env/fake-environment";
import { MockProvider } from "../src/llm/mock";
import { defaultSettings } from "../src/llm/settings";
import { attributeAgentChange, toChatSubmission, useAgentChat, type AgentChatControl } from "../src/ui/use-agent-chat";
import type { WorkspaceService } from "../src/workspace/types";
import type { ConnectorPlatform } from "../src/connectors/core/manager";
import { defineTool, success } from "../src/agent/tools/types";
import { createMemoryWorkspace, type MemoryWorkspace } from "./workspace/memory-service";

const providerBox = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("../src/llm/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/llm/settings")>();
  return { ...actual, createProvider: vi.fn(() => providerBox.current) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* ------------------------------------------------------------- helpers */

function submission(overrides: Partial<ComposerSubmission> = {}): ComposerSubmission {
  return { text: "hello", attachments: [], mode: "agent", ...overrides };
}

function toolEnd(name: string, ok: boolean, data?: unknown): AgentEvent {
  const execution: ToolExecution = {
    id: "call-1",
    name,
    parallel: false,
    ok,
    content: "",
    ...(data === undefined ? {} : { data }),
    error: ok ? null : "execution",
    durationMs: 1,
  };
  return { type: "tool-end", execution, iteration: 1 };
}

function spyWorkspace() {
  const noteAgentChange = vi.fn();
  return { workspace: { noteAgentChange } as unknown as WorkspaceService, noteAgentChange };
}

/* ----------------------------------------------------- toChatSubmission */

describe("toChatSubmission", () => {
  it("keeps the text and the whole submission as payload; agent mode adds no mode meta", () => {
    const input = submission({ text: "  do it " });
    const out = toChatSubmission(input);
    expect(out.text).toBe("  do it ");
    expect(out.payload).toBe(input);
    expect(out.meta).toEqual({ attachments: [] });
  });

  it("maps attachments to name/kind/path references and carries plan/ask mode", () => {
    const input = submission({
      mode: "plan",
      attachments: [
        { id: "a", kind: "workspace-file", name: "App.tsx", path: "src/App.tsx", size: 10, source: "explorer" },
        { id: "b", kind: "workspace-directory", name: "docs", path: "docs" },
        { id: "c", kind: "local-file", name: "notes.txt", mimeType: "text/plain", size: 3, source: "local" },
      ],
    });
    expect(toChatSubmission(input).meta).toEqual({
      attachments: [
        { name: "App.tsx", kind: "workspace-file", path: "src/App.tsx" },
        { name: "docs", kind: "workspace-directory", path: "docs" },
        { name: "notes.txt", kind: "local-file" },
      ],
      mode: "plan",
    });
    expect(toChatSubmission(submission({ mode: "ask" })).meta?.mode).toBe("ask");
  });
});

/* -------------------------------------------------- attributeAgentChange */

describe("attributeAgentChange", () => {
  it.each([
    ["write_file", "file.updated"],
    ["edit_file", "file.updated"],
    ["delete_file", "file.deleted"],
    ["create_directory", "directory.created"],
  ])("%s → %s", (name, type) => {
    const { workspace, noteAgentChange } = spyWorkspace();
    attributeAgentChange(workspace, toolEnd(name, true, { path: "src/a.ts" }));
    expect(noteAgentChange.mock.calls).toEqual([[{ type, path: "src/a.ts" }]]);
  });

  it("reports a write_file that created the file as file.created", () => {
    const { workspace, noteAgentChange } = spyWorkspace();
    attributeAgentChange(workspace, toolEnd("write_file", true, { path: "src/new.ts", created: true }));
    attributeAgentChange(workspace, toolEnd("write_file", true, { path: "src/old.ts", created: false }));
    expect(noteAgentChange.mock.calls).toEqual([[{ type: "file.created", path: "src/new.ts" }], [{ type: "file.updated", path: "src/old.ts" }]]);
  });

  it("ignores failed tool ends, other tools, missing or non-string paths, and non tool-end events", () => {
    const { workspace, noteAgentChange } = spyWorkspace();
    attributeAgentChange(workspace, toolEnd("write_file", false, { path: "src/a.ts" }));
    attributeAgentChange(workspace, toolEnd("run_command", true, { path: "src/a.ts" }));
    attributeAgentChange(workspace, toolEnd("read_file", true, { path: "src/a.ts" }));
    attributeAgentChange(workspace, toolEnd("write_file", true));
    attributeAgentChange(workspace, toolEnd("write_file", true, { path: 42 }));
    attributeAgentChange(workspace, toolEnd("write_file", true, { bytes: 3 }));
    attributeAgentChange(workspace, toolEnd("write_file", true, null));
    attributeAgentChange(workspace, { type: "text", delta: "x", iteration: 1 });
    attributeAgentChange(workspace, { type: "tool-start", call: { id: "c", name: "write_file", arguments: '{"path":"a"}' }, iteration: 1, parallel: false });
    expect(noteAgentChange).not.toHaveBeenCalled();
  });

  it("reaches a real workspace's event stream with origin agent", () => {
    const workspace = createMemoryWorkspace({ "src/a.ts": "x" });
    const seen: unknown[] = [];
    workspace.subscribe((event) => seen.push(event));
    attributeAgentChange(workspace, toolEnd("delete_file", true, { path: "src/a.ts" }));
    expect(seen).toEqual([expect.objectContaining({ type: "file.deleted", path: "src/a.ts", origin: "agent" })]);
  });
});

/* ------------------------------------------------- the hook, end to end */

let root: Root | null = null;
let control: AgentChatControl | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  control = null;
  providerBox.current = null;
});

interface ProbeProps {
  environment: FakeEnvironment;
  workspace?: WorkspaceService | null;
  model?: string;
  connectors?: ConnectorPlatform | null;
}

function Probe({ environment, workspace, model, connectors }: ProbeProps) {
  control = useAgentChat({
    environment,
    settings: { ...defaultSettings(), apiKey: "test-key", ...(model === undefined ? {} : { model }) },
    workspace: workspace ?? null,
    connectors: connectors ?? null,
  });
  return null;
}

async function mount(options: {
  tree?: Record<string, string>;
  workspace?: WorkspaceService | null;
  provider: MockProvider;
  model?: string;
  connectors?: ConnectorPlatform | null;
}) {
  providerBox.current = options.provider;
  const environment = new FakeEnvironment({ tree: options.tree ?? {} });
  await environment.initialize();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<Probe environment={environment} workspace={options.workspace} model={options.model} connectors={options.connectors} />);
    await Promise.resolve();
  });
  return environment;
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function submit(input: ComposerSubmission): Promise<boolean> {
  let accepted = false;
  await act(async () => {
    accepted = control!.submit(input);
    await Promise.resolve();
  });
  return accepted;
}

function userPrompt(provider: MockProvider, request = 0): string {
  const messages = provider.requests[request]?.messages ?? [];
  const user = [...messages].reverse().find((message) => message.role === "user") as { content: unknown } | undefined;
  return String(user?.content ?? "");
}

function systemPrompt(provider: MockProvider, request = 0): string {
  return String((provider.requests[request]?.messages[0] as { content: unknown }).content);
}

describe("useAgentChat submit", () => {
  it("a Plan submission reaches the session in plan mode: read-only tools only, mode section, mode on the user entry", async () => {
    const provider = new MockProvider({ turns: [{ text: "1. Do this." }, { text: "Done." }] });
    await mount({ provider });
    expect(control!.blocked).toBe(false);

    expect(await submit(submission({ text: "how would you add a page?", mode: "plan" }))).toBe(true);
    await settle();

    const tools = provider.requests[0]!.tools;
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((definition) => definition.readOnly)).toBe(true);
    expect(tools.map((definition) => definition.name)).toContain("read_file");
    expect(tools.map((definition) => definition.name)).not.toContain("write_file");
    expect(systemPrompt(provider)).toContain("# Plan mode");
    expect(control!.state.entries.find((entry) => entry.kind === "user")).toMatchObject({ text: "how would you add a page?", mode: "plan" });

    // The next agent-mode message gets the write tools back, in the same session.
    expect(await submit(submission({ text: "do it" }))).toBe(true);
    await settle();
    expect(provider.requests[1]!.tools.map((definition) => definition.name)).toContain("write_file");
    expect(systemPrompt(provider, 1)).not.toContain("# Plan mode");
  });

  it("resolves an attached workspace file into the prompt when the turn starts", async () => {
    const provider = new MockProvider({ turns: [{ text: "It renders a heading." }] });
    const workspace = createMemoryWorkspace({ "src/App.tsx": "export const App = () => <h1>UNIQUE_MARKER</h1>;\n" });
    await mount({ provider, workspace });

    await submit(
      submission({
        text: "what does this do?",
        mode: "ask",
        attachments: [{ id: "a", kind: "workspace-file", name: "App.tsx", path: "src/App.tsx", source: "explorer" }],
      }),
    );
    await settle();

    const prompt = userPrompt(provider);
    expect(prompt).toContain("what does this do?");
    expect(prompt).toContain("UNIQUE_MARKER");
    expect(prompt).toContain('path="src/App.tsx"');
    expect(control!.state.entries.find((entry) => entry.kind === "user")).toMatchObject({
      mode: "ask",
      attachments: [{ name: "App.tsx", kind: "workspace-file", path: "src/App.tsx" }],
    });
    expect(control!.state.entries.some((entry) => entry.kind === "notice" && entry.tone === "warn")).toBe(false);
  });

  it("adds a warn notice when an attachment could not be included in full", async () => {
    const provider = new MockProvider({ turns: [{ text: "ok" }] });
    const workspace = createMemoryWorkspace({});
    await mount({ provider, workspace });

    await submit(submission({ text: "look", attachments: [{ id: "a", kind: "workspace-file", name: "gone.ts", path: "src/gone.ts" }] }));
    await settle();

    const warn = control!.state.entries.find((entry) => entry.kind === "notice" && entry.tone === "warn");
    expect(warn).toMatchObject({ text: expect.stringContaining("src/gone.ts (missing)") });
    expect(userPrompt(provider)).toContain("look");
  });

  it("a queued message resolves its attachment at its own start, so it sends the latest content", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider = new MockProvider({ turns: [{ text: "first" }, { text: "second" }] });
    const generate = provider.generate.bind(provider);
    let calls = 0;
    provider.generate = async (...args) => {
      calls += 1;
      if (calls === 1) await gate;
      return generate(...args);
    };
    const workspace = createMemoryWorkspace({ "notes.md": "VERSION_ONE" });
    await mount({ provider, workspace });

    expect(await submit(submission({ text: "first" }))).toBe(true);
    expect(await submit(submission({ text: "second", attachments: [{ id: "n", kind: "workspace-file", name: "notes.md", path: "notes.md" }] }))).toBe(true);
    expect(control!.queue.map((item) => item.submission.text)).toEqual(["second"]);
    expect(control!.queue[0]!.submission.attachments).toHaveLength(1);

    workspace.external({ write: { "notes.md": "VERSION_TWO" } });
    release();
    await settle();

    expect(provider.requests).toHaveLength(2);
    expect(userPrompt(provider, 1)).toContain("VERSION_TWO");
    expect(userPrompt(provider, 1)).not.toContain("VERSION_ONE");
    expect(control!.queue).toHaveLength(0);
  });

  it("attributes the agent's write to the workspace and reconciles after the turn", async () => {
    const provider = new MockProvider({
      turns: [{ toolCalls: [{ name: "write_file", arguments: { path: "src/new.ts", content: "x" } }] }, { text: "Wrote it." }],
    });
    const workspace: MemoryWorkspace = createMemoryWorkspace({});
    const reconcile = vi.spyOn(workspace, "reconcile");
    const seen: unknown[] = [];
    workspace.subscribe((event) => seen.push(event));
    await mount({ provider, workspace });

    await submit(submission({ text: "write a file" }));
    await settle();

    expect(seen).toContainEqual(expect.objectContaining({ type: "file.created", path: "src/new.ts", origin: "agent" }));
    expect(reconcile).toHaveBeenCalled();
  });

  it("refuses a blank submission and keeps working without a workspace", async () => {
    const provider = new MockProvider({ turns: [{ text: "ok" }] });
    await mount({ provider, workspace: null });
    expect(await submit(submission({ text: "   " }))).toBe(false);
    expect(await submit(submission({ text: "hi", attachments: [{ id: "a", kind: "workspace-file", name: "x.ts", path: "x.ts" }] }))).toBe(true);
    await settle();
    expect(userPrompt(provider)).toContain("hi");
  });

  it("is refused while the settings have a problem (no model), so the Composer keeps the draft", async () => {
    const provider = new MockProvider({ turns: [{ text: "ok" }] });
    await mount({ provider, model: " " });
    expect(control!.problem).not.toBeNull();
    expect(await submit(submission({ text: "hi" }))).toBe(false);
    await act(async () => {
      control!.send("hi");
      await Promise.resolve();
    });
    expect(provider.requests).toHaveLength(0);
    expect(control!.state.entries).toHaveLength(0);
  });

  it("plan mode also strips non-read-only connector tools that the platform offers", async () => {
    const connectorTool = (name: string, readOnly: boolean) =>
      defineTool({ name, description: name, readOnly, parameters: { type: "object", description: "args", properties: {} } }, async () => success("ok"));
    const agentTools = vi.fn(() => ({
      tools: [connectorTool("acme_search", true), connectorTool("acme_delete", false)],
      instructions: "# Connected apps\n\nAcme is connected.",
    }));
    const platform = { agentTools } as unknown as ConnectorPlatform;
    const provider = new MockProvider({ turns: [{ text: "plan" }, { text: "done" }] });
    await mount({ provider, connectors: platform });

    await submit(submission({ text: "plan it", mode: "plan" }));
    await settle();
    await submit(submission({ text: "do it" }));
    await settle();

    expect(agentTools).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "default", prompt: "plan it" }));
    const planNames = provider.requests[0]!.tools.map((definition) => definition.name);
    expect(planNames).toContain("acme_search");
    expect(planNames).not.toContain("acme_delete");
    expect(systemPrompt(provider)).toContain("Acme is connected.");
    expect(provider.requests[1]!.tools.map((definition) => definition.name)).toEqual(expect.arrayContaining(["acme_search", "acme_delete", "write_file"]));
  });

  it("puts a named connector into the prompt as explicit context, without touching its switches", async () => {
    // The user's `@Lauren Framework` reaches the model as a statement of what the request is about
    // — and the platform's own switch state is never modified by a mention (it is a pointer, not a
    // permission). The platform here is a stand-in that records the calls it receives.
    const setSessionConnectionEnabled = vi.fn();
    const platform = {
      getSnapshot: () => ({
        ready: true,
        connectors: [{ id: "lauren", name: "Lauren Framework", description: "Design system docs.", serverUrl: "https://mcp.lauren.dev/framework", category: "other", status: "available", authentication: { type: "none" }, capabilities: [], protocol: "mcp", addedAt: 1, custom: true, publisher: "Lauren" }],
        connections: [{ id: "c1", connectorId: "lauren", status: "connected", account: { id: "a", name: "Ada" }, authentication: { type: "none" }, capabilities: [] }],
        permissions: {},
        sessions: {},
        approvals: [],
        connectRequests: [],
        skills: [],
        disabledSkills: [],
        audit: [],
        busy: {},
        storageWarning: null,
      }),
      agentTools: () => ({ tools: [], instructions: "" }),
      setSessionConnectionEnabled,
    } as unknown as ConnectorPlatform;
    const provider = new MockProvider({ turns: [{ text: "Use the framework." }] });
    await mount({ provider, connectors: platform });

    expect(
      await submit(
        submission({
          text: "polish the button with @Lauren Framework",
          mentions: [{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }],
        }),
      ),
    ).toBe(true);
    await settle();

    const prompt = userPrompt(provider);
    expect(prompt).toContain("polish the button with @Lauren Framework");
    expect(prompt).toContain("Connector: Lauren Framework");
    expect(prompt).toContain("available in this conversation");
    expect(prompt).toContain("It does not change which tools you have");
    // The mention is not a switch: nothing about the connector's enablement was written.
    expect(setSessionConnectionEnabled).not.toHaveBeenCalled();
  });

  it("says a mentioned connector is unavailable rather than silently dropping it", async () => {
    const provider = new MockProvider({ turns: [{ text: "I cannot reach it." }] });
    await mount({ provider, connectors: null });
    expect(await submit(submission({ text: "use @Lauren Framework", mentions: [{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }] }))).toBe(true);
    await settle();
    expect(userPrompt(provider)).toContain("not usable right now: Connectors are not available here.");
  });

  it("exposes the queue as Composer messages and wires edit, move, remove, clear, stop and resume", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider = new MockProvider({ turns: [{ text: "a" }], repeatLast: 10 });
    const generate = provider.generate.bind(provider);
    let calls = 0;
    provider.generate = async (...args) => {
      calls += 1;
      if (calls === 1) await gate;
      return generate(...args);
    };
    await mount({ provider });

    await submit(submission({ text: "first" }));
    await act(async () => {
      control!.send("plain follow-up"); // queued without a Composer payload
      await Promise.resolve();
    });
    await submit(submission({ text: "b", mode: "ask" }));
    await submit(submission({ text: "c" }));
    expect(control!.queue.map((item) => [item.submission.text, item.submission.mode, item.status])).toEqual([
      ["plain follow-up", "agent", "queued"],
      ["b", "ask", "queued"],
      ["c", "agent", "queued"],
    ]);
    expect(control!.queue[0]!.submission.attachments).toEqual([]);

    const [plain, b, c] = control!.queue;
    await act(async () => {
      control!.editQueued(b!.id, submission({ text: "b2", mode: "plan" }));
      control!.moveQueued(c!.id, -1);
      control!.removeQueued(plain!.id);
    });
    expect(control!.queue.map((item) => [item.submission.text, item.submission.mode])).toEqual([
      ["c", "agent"],
      ["b2", "plan"],
    ]);

    await act(async () => {
      control!.stop();
    });
    expect(control!.queuePaused).toBe(true);
    release();
    await settle();
    expect(provider.requests).toHaveLength(1);

    await act(async () => {
      control!.resumeQueue();
    });
    await settle();
    expect(control!.queuePaused).toBe(false);
    expect(control!.queue).toHaveLength(0);
    expect(userPrompt(provider, 1)).toContain("c");
    expect(control!.state.entries.filter((entry) => entry.kind === "user").map((entry) => [entry.kind === "user" ? entry.text : "", entry.kind === "user" ? entry.mode : null])).toEqual([
      ["first", undefined],
      ["c", undefined],
      ["b2", "plan"],
    ]);

    await submit(submission({ text: "x" }));
    await act(async () => {
      control!.clearQueue();
      control!.reset();
    });
    expect(control!.queue).toHaveLength(0);
    expect(control!.state.entries).toHaveLength(0);
  });
});
