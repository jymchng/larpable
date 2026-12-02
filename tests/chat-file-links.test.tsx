// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ChatPanel, toolFilePath } from "../src/ui/chat-panel";
import { initialChat, type ChatToolEntry } from "../src/ui/chat";
import { createWorkspaceIntents, WorkspaceIntentsContext, type WorkspaceIntent } from "../src/workspace/intents";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});
function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
}

function tool(overrides: Partial<ChatToolEntry> = {}): ChatToolEntry {
  return {
    kind: "tool",
    id: "call-1",
    name: "write_file",
    label: "Writing src/App.tsx",
    summary: "src/App.tsx",
    parallel: false,
    status: "ok",
    error: null,
    durationMs: 12,
    output: "",
    result: "Wrote src/App.tsx",
    argumentsJson: '{"path":"/workspace/src/App.tsx","content":"x"}',
    truncated: false,
    ...overrides,
  } as ChatToolEntry;
}

const base = { onSend: (_text: string) => undefined, onStop: () => undefined, unavailableReason: null };

describe("toolFilePath", () => {
  it("maps guest-absolute and relative paths of successful file tools to workspace paths", () => {
    expect(toolFilePath(tool(), "/workspace")).toBe("src/App.tsx");
    expect(toolFilePath(tool({ argumentsJson: '{"path":"./src/a.ts"}' }), "/workspace/")).toBe("src/a.ts");
    expect(toolFilePath(tool({ name: "read_file", argumentsJson: '{"path":"README.md"}' }), "/workspace")).toBe("README.md");
    expect(toolFilePath(tool({ name: "edit_file" }), "/workspace")).toBe("src/App.tsx");
  });

  it("offers nothing it cannot prove exists or names outside the workspace", () => {
    expect(toolFilePath(tool({ status: "failed" }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ status: "running" }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ name: "delete_file" }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ name: "run_command" }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ argumentsJson: '{"path":"/etc/passwd"}' }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ argumentsJson: '{"path":"/workspace/"}' }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ argumentsJson: "not json" }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ argumentsJson: '{"path":42}' }), "/workspace")).toBeNull();
    expect(toolFilePath(tool({ argumentsJson: '{"path":"  "}' }), "/workspace")).toBeNull();
    const { argumentsJson: _omit, ...withoutArgs } = tool();
    expect(toolFilePath(withoutArgs, "/workspace")).toBeNull();
  });
});

describe("file links in the agent's tool activity", () => {
  it("dispatches openFile without toggling the tool details", () => {
    const intents = createWorkspaceIntents();
    const seen: WorkspaceIntent[] = [];
    intents.subscribe((intent) => seen.push(intent));
    mount(
      <WorkspaceIntentsContext.Provider value={intents}>
        <ChatPanel {...base} state={{ ...initialChat(), entries: [tool()] }} />
      </WorkspaceIntentsContext.Provider>,
    );
    const link = container!.querySelector('[data-testid="chat-tool-open-file"]') as HTMLButtonElement;
    expect(link.textContent).toBe("src/App.tsx");
    act(() => link.click());
    expect(seen).toEqual([{ type: "openFile", path: "src/App.tsx" }]);
    expect((container!.querySelector("details") as HTMLDetailsElement).open).toBe(false);
  });

  it("renders no link without an intents provider, or for a failed call", () => {
    mount(<ChatPanel {...base} state={{ ...initialChat(), entries: [tool()] }} />);
    expect(container!.querySelector('[data-testid="chat-tool-open-file"]')).toBeNull();
    act(() => root!.unmount());
    container!.remove();
    mount(
      <WorkspaceIntentsContext.Provider value={createWorkspaceIntents()}>
        <ChatPanel {...base} state={{ ...initialChat(), entries: [tool({ status: "failed", error: "nope" })] }} />
      </WorkspaceIntentsContext.Provider>,
    );
    expect(container!.querySelector('[data-testid="chat-tool-open-file"]')).toBeNull();
  });
});

describe("the user's bubble shows what was attached and the mode (PRD 06 §5.4, §5.8)", () => {
  const userEntry = {
    kind: "user" as const,
    id: "u1",
    text: "Explain this",
    mode: "ask" as const,
    attachments: [
      { name: "App.tsx", path: "src/App.tsx", kind: "workspace-file" as const },
      { name: "lib", path: "src/lib", kind: "workspace-directory" as const },
      { name: "notes.txt", kind: "local-file" as const },
    ],
  };

  it("renders the mode and every attachment; a workspace file opens in the Explorer", () => {
    const intents = createWorkspaceIntents();
    const seen: WorkspaceIntent[] = [];
    intents.subscribe((intent) => seen.push(intent));
    mount(
      <WorkspaceIntentsContext.Provider value={intents}>
        <ChatPanel {...base} state={{ ...initialChat(), entries: [userEntry] }} />
      </WorkspaceIntentsContext.Provider>,
    );
    expect(container!.querySelector('[data-testid="chat-user-mode"]')?.textContent).toBe("Ask mode");
    const chips = Array.from(container!.querySelectorAll('[data-testid="chat-user-attachment"]')).map((chip) => chip.textContent);
    expect(chips).toEqual(["src/App.tsx", "src/lib/", "notes.txt (local)"]);
    act(() => (container!.querySelector('button[data-testid="chat-user-attachment"]') as HTMLButtonElement).click());
    expect(seen).toEqual([{ type: "openFile", path: "src/App.tsx" }]);
  });

  it("renders no meta row for a plain message, and no buttons without an intents provider", () => {
    mount(<ChatPanel {...base} state={{ ...initialChat(), entries: [{ kind: "user", id: "u0", text: "hi" }, { ...userEntry, mode: "plan" }] }} />);
    expect(container!.querySelectorAll('[data-testid="chat-user-meta"]')).toHaveLength(1);
    expect(container!.querySelector('[data-testid="chat-user-mode"]')?.textContent).toBe("Plan mode");
    expect(container!.querySelector('button[data-testid="chat-user-attachment"]')).toBeNull();
  });
});
