// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeEnvironment } from "../src/env/fake-environment";
import { defaultSettings } from "../src/llm/settings";
import { useAgentChat, type AgentChatControl } from "../src/ui/use-agent-chat";
import type { AgentSession, SubagentDelegationOptions } from "../src/agent/session";

vi.mock("../src/agent/session", () => ({
  createAgentSession: vi.fn((options: { tools?: readonly { definition: { name: string } }[]; delegation?: unknown }) => ({
    send: vi.fn(async () => ({ stop: "complete", reason: "Done", claims: { ok: true } })),
    tools: options.tools ?? [],
    messages: () => [],
    reset: vi.fn(),
  })),
}));
vi.mock("../src/llm/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/llm/settings")>();
  return { ...actual, createProvider: vi.fn(() => ({}) ) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let control: AgentChatControl | null = null;
const sessions = vi.mocked(await import("../src/agent/session")).createAgentSession;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  control = null;
  sessions.mockClear();
});

function Probe({
  environment,
  selectedTools,
  delegation,
}: {
  environment: FakeEnvironment;
  selectedTools?: readonly string[];
  delegation?: SubagentDelegationOptions | null;
}) {
  control = useAgentChat({
    environment,
    settings: { ...defaultSettings(), apiKey: "test-key" },
    selectedTools,
    ...(delegation === undefined ? {} : { delegation }),
  });
  return null;
}

async function mountProbe(
  environment: FakeEnvironment,
  selectedTools?: readonly string[],
  delegation?: SubagentDelegationOptions | null,
): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<Probe environment={environment} selectedTools={selectedTools} {...(delegation === undefined ? {} : { delegation })} />);
    await Promise.resolve();
  });
}

async function send(): Promise<void> {
  await act(async () => {
    control!.send("hello");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("useAgentChat selected tools", () => {
  it("includes only selected names that are actually available", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mountProbe(environment, ["read_file", "not_a_tool"]);
    await send();

    expect(sessions).toHaveBeenCalledTimes(1);
    const options = sessions.mock.calls[0]![0];
    const session = sessions.mock.results[0]!.value as AgentSession;
    expect(session.tools.map((tool) => tool.definition.name)).toEqual(["read_file"]);
    expect(options.tools?.map((tool) => tool.definition.name)).toEqual(["read_file"]);
  });

  it("preserves the transcript and starts a fresh session when selected tools change", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mountProbe(environment, ["read_file"]);
    await send();
    expect(control!.state.entries.some((entry) => entry.kind === "user")).toBe(true);

    await act(async () => {
      root!.render(<Probe environment={environment} selectedTools={["list_files"]} />);
      await Promise.resolve();
    });
    expect(control!.state.entries.some((entry) => entry.kind === "user")).toBe(true);

    await send();
    expect(sessions).toHaveBeenCalledTimes(2);
    expect(sessions.mock.calls[0]![0].tools?.map((tool) => tool.definition.name)).toEqual(["read_file"]);
    expect(sessions.mock.calls[1]![0].tools?.map((tool) => tool.definition.name)).toEqual(["list_files"]);
  });
});

describe("useAgentChat delegation (PRD 09 §4, §7)", () => {
  it("passes the delegation configuration to the session, so it can build the host and runner", async () => {
    // The gap this closes: the app used to pass a hand-built host, and before that nothing at all, so
    // `spawn_subagent` was never offered in a real session. Now the *configuration* travels and the session
    // constructs the host from its own provider and guest — which is the only place that has both.
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mountProbe(environment, undefined, { maxConcurrent: 4 });
    await send();

    expect(sessions).toHaveBeenCalledTimes(1);
    expect(sessions.mock.calls[0]![0].delegation).toEqual({ maxConcurrent: 4 });
  });

  it("passes null when the user switched delegation off, so spawn_subagent is never offered (§15)", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mountProbe(environment, undefined, null);
    await send();

    expect(sessions.mock.calls[0]![0].delegation).toBeNull();
  });
});
