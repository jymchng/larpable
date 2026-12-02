// @vitest-environment jsdom
/**
 * Connectors in the conversation: the approval card (PRD §11.4), the agent's connect request,
 * the composer's per-session switches (§11.3), and connector tools in the activity timeline
 * and the transcript (§16.3).
 */

import { describe, expect, it, vi } from "vitest";

import type { ApprovalRequest, ConnectRequest } from "../../src/connectors/core/types";
import { ApprovalCard } from "../../src/connectors/ui/approval-card";
import { ComposerConnectors } from "../../src/connectors/ui/composer-connectors";
import { ConnectRequestCard } from "../../src/connectors/ui/connect-request-card";
import { deriveAgentActivity } from "../../src/ui/agent-activity";
import { describeToolCall, type ChatState, type ChatToolEntry } from "../../src/ui/chat";
import { ChatPanel } from "../../src/ui/chat-panel";
import { PromptComposer } from "../../src/ui/prompt-composer";
import { connection, connectorView, createFakeService } from "./fake-service";
import { byTestId, click, mount, mountWithService, q, qa, text } from "./dom";

const approval: ApprovalRequest = {
  id: "ap-1",
  sessionId: "s1",
  connectorId: "acme",
  connectorName: "Acme Mail",
  connectionId: "c1",
  accountLabel: "ada@example.com",
  capability: "send_email",
  operation: "Send an email",
  permission: "execute",
  target: "bob@example.com",
  parameters: [
    { name: "subject", value: "Quarterly numbers" },
    { name: "body", value: "Hi Bob…" },
  ],
  consequence: "An email will be sent from your account and cannot be unsent.",
  createdAt: 1,
};

const request: ConnectRequest = {
  id: "rq-1",
  sessionId: "s1",
  connectorId: "acme",
  connectorName: "Acme Docs",
  reason: "To search your architecture documents.",
  createdAt: 1,
};

describe("the approval card", () => {
  it("renders application, account, operation, target, parameters and consequence", () => {
    const service = createFakeService({ connectors: [connectorView("acme")], approvals: [approval] });
    mountWithService(service, <ApprovalCard approval={approval} />);
    const card = byTestId("approval-card");
    expect(card.getAttribute("role")).toBe("alertdialog");
    expect(byTestId("approval-application").textContent).toBe("Acme Mail");
    expect(byTestId("approval-account").textContent).toBe("ada@example.com");
    expect(byTestId("approval-operation").textContent).toContain("Send an email");
    expect(byTestId("approval-target").textContent).toBe("bob@example.com");
    expect(text(byTestId("approval-parameters"))).toContain("subject");
    expect(text(byTestId("approval-parameters"))).toContain("Quarterly numbers");
    expect(byTestId("approval-consequence").textContent).toContain("cannot be unsent");
    // Accessible name and description are wired.
    expect(document.getElementById(card.getAttribute("aria-labelledby")!)?.textContent).toContain("Acme Mail wants to send an email");
    expect(document.getElementById(card.getAttribute("aria-describedby")!)?.textContent).toContain("cannot be unsent");
  });

  it("approves with the approval's id, once", () => {
    const service = createFakeService({ approvals: [approval] });
    mountWithService(service, <ApprovalCard approval={approval} />);
    const approve = byTestId<HTMLButtonElement>("approval-approve");
    click(approve);
    click(approve);
    expect(service.resolveApproval).toHaveBeenCalledTimes(1);
    expect(service.resolveApproval).toHaveBeenCalledWith("ap-1", "approved");
  });

  it("rejects with the approval's id, and Reject comes first for the keyboard", () => {
    const service = createFakeService({ approvals: [approval] });
    mountWithService(service, <ApprovalCard approval={approval} />);
    const buttons = qa<HTMLButtonElement>('[data-testid="approval-card"] button');
    expect(buttons.map((button) => button.textContent)).toEqual(["Reject", "Approve"]);
    click(byTestId("approval-reject"));
    expect(service.resolveApproval).toHaveBeenCalledWith("ap-1", "rejected");
  });
});

describe("the connect request card", () => {
  it("offers Connect (opening the flow in place), Open Connectors and Dismiss", () => {
    const service = createFakeService({ connectors: [connectorView("acme", { name: "Acme Docs" })], connectRequests: [request] });
    const open = vi.fn();
    mountWithService(service, <ConnectRequestCard request={request} />, { onOpenConnectors: open });
    expect(byTestId("connect-request-reason").textContent).toBe("To search your architecture documents.");
    click(byTestId("connect-request-open"));
    expect(open).toHaveBeenCalledWith({ connectorId: "acme" });
    click(byTestId("connect-request-connect"));
    expect(text(byTestId("connection-dialog"))).toContain("Connect Acme Docs");
    click(byTestId("connection-cancel"));
    click(byTestId("connect-request-dismiss"));
    expect(service.dismissConnectRequest).toHaveBeenCalledWith("rq-1");
  });
});

describe("the composer's connector control", () => {
  function seeded() {
    return createFakeService({
      connectors: [
        connectorView("acme", { name: "Acme Docs" }),
        connectorView("beta", { name: "Beta Tickets" }),
        connectorView("gone", { name: "Gone Server", disabled: true }),
        connectorView("fresh", { name: "Fresh Server" }),
      ],
      connections: [
        connection("c1", "acme"),
        connection("c2", "beta", { status: "expired" }),
        connection("c3", "gone"),
      ],
    });
  }

  it("counts the connectors active in this session and toggles one with the session id", () => {
    const service = seeded();
    mountWithService(service, <ComposerConnectors />, { sessionId: "s1" });
    expect(byTestId("composer-connectors-count").textContent).toBe("1");
    click(byTestId("composer-connectors"));
    const row = document.querySelector('[data-testid="composer-connector-row"][data-connection="c1"]')!;
    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Use Acme Docs in this conversation");
    click(toggle);
    expect(service.setSessionConnectionEnabled).toHaveBeenCalledWith("s1", "c1", false);
    expect(byTestId("composer-connectors-count").textContent).toBe("0");
    expect(row.querySelector('[role="switch"]')!.getAttribute("aria-checked")).toBe("false");
  });

  it("greys out connections that cannot be used, and lists unconnected connectors", () => {
    const service = seeded();
    const open = vi.fn();
    mountWithService(service, <ComposerConnectors />, { sessionId: "s1", onOpenConnectors: open });
    click(byTestId("composer-connectors"));
    const expired = document.querySelector('[data-connection="c2"]')!;
    expect(expired.getAttribute("data-usable")).toBe("false");
    expect(text(expired)).toContain("Authentication required");
    expect(expired.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
    const disabled = document.querySelector('[data-connection="c3"]')!;
    expect(text(disabled)).toContain("Connector disabled");
    expect(text(byTestId("composer-connectors-list"))).toContain("Fresh Server");
    expect(text(byTestId("composer-connectors-list"))).toContain("Not connected");
    click(byTestId("composer-connectors-manage"));
    expect(open).toHaveBeenCalledWith(undefined);
  });

  it("renders nothing without a provider, so the landing composer is unchanged", () => {
    mount(<PromptComposer onSubmit={() => {}} />);
    expect(q('[data-testid="composer-connectors"]')).toBeNull();
    expect(q('[data-testid="prompt-composer-input"]')).not.toBeNull();
  });

  it("appears in the prompt composer's toolbar when a service is provided", () => {
    const service = seeded();
    mountWithService(service, <PromptComposer onSubmit={() => {}} />, { sessionId: "s1" });
    expect(q('[data-testid="prompt-composer"] [data-testid="composer-connectors"]')).not.toBeNull();
  });
});

function tool(id: string, name: string, status: ChatToolEntry["status"], durationMs: number | null = null): ChatToolEntry {
  return {
    kind: "tool",
    id,
    name,
    label: `Running ${name}`,
    summary: "",
    argumentsJson: '{"query":"architecture"}',
    parallel: false,
    status,
    error: null,
    durationMs,
    output: "",
    result: status === "ok" ? "3 documents" : null,
    truncated: false,
  };
}

const info = {
  toolName: "acme_docs__search_files",
  connectorId: "acme",
  connectorName: "Acme Docs",
  connectionId: "c1",
  accountLabel: "ada@example.com",
  capability: "search_files",
  title: "Search files",
  permission: "search" as const,
};

describe("connector tools in the activity timeline", () => {
  const resolve = (name: string) => (name === info.toolName ? info : null);

  it("labels connector tools as 'Used <connector> · <operation>' and active ones as 'Using …'", () => {
    const done: ChatState = { entries: [tool("t1", info.toolName, "ok")], running: false, toolsRunning: 0, lastStop: null };
    const activity = deriveAgentActivity(done, resolve);
    expect(activity.items).toHaveLength(1);
    expect(activity.items[0]!.kind).toBe("connector");
    expect(activity.items[0]!.phrase).toBe("Used Acme Docs · Search files");
    expect(activity.items[0]!.connector?.connectorId).toBe("acme");

    const running: ChatState = { entries: [tool("t1", info.toolName, "running")], running: true, toolsRunning: 1, lastStop: null };
    const live = deriveAgentActivity(running, resolve);
    expect(live.items[0]!.phrase).toBe("Using Acme Docs · Search files");
    expect(live.activePhrase).toBe("Using Acme Docs · Search files");
  });

  it("folds repeated calls of the same connector tool, but not into built-in kinds", () => {
    const state: ChatState = {
      entries: [tool("t1", info.toolName, "ok"), tool("t2", info.toolName, "ok"), tool("t3", "read_file", "ok")],
      running: false,
      toolsRunning: 0,
      lastStop: null,
    };
    const activity = deriveAgentActivity(state, resolve);
    expect(activity.items.map((item) => item.phrase)).toEqual(["Used Acme Docs · Search files ×2", "Read a file"]);
  });

  it("leaves everything as it was without a resolver", () => {
    const state: ChatState = { entries: [tool("t1", info.toolName, "ok")], running: false, toolsRunning: 0, lastStop: null };
    expect(deriveAgentActivity(state).items[0]!.kind).toBe("other");
  });

  it("describeToolCall uses the resolver for connector tools only", () => {
    expect(describeToolCall(info.toolName, "{}", resolve).label).toBe("Acme Docs · Search files");
    expect(describeToolCall("read_file", '{"path":"a"}', () => info).label).toBe("Reading a file");
    expect(describeToolCall(info.toolName, "{}").label).toBe(`Running ${info.toolName}`);
  });
});

describe("connectors in the chat panel", () => {
  const baseState: ChatState = {
    entries: [tool("t1", info.toolName, "ok", 420)],
    running: false,
    toolsRunning: 0,
    lastStop: null,
  };

  it("shows the connector icon and operation, the duration and expandable details for connector tools", () => {
    const service = createFakeService({ connectors: [connectorView("acme", { name: "Acme Docs" })] });
    service.tools[info.toolName] = info;
    mountWithService(service, <ChatPanel state={baseState} onSend={() => {}} onStop={() => {}} unavailableReason={null} />, { sessionId: "s1" });
    const row = byTestId("chat-tool-activity");
    expect(row.getAttribute("data-connector")).toBe("acme");
    expect(byTestId("chat-tool-label").textContent).toBe("Acme Docs · Search files");
    expect(row.querySelector('[data-testid="connector-icon-avatar"]')).not.toBeNull();
    expect(text(row)).toContain("420 ms");
    expect(byTestId("chat-tool-connector").textContent).toContain("search_files");
    expect(byTestId("chat-tool-result").textContent).toBe("3 documents");
    expect(text(row).toLowerCase()).not.toContain("authorization");
  });

  it("renders this session's approvals and connect requests at the end of the transcript, not other sessions'", () => {
    const service = createFakeService({
      connectors: [connectorView("acme")],
      approvals: [approval, { ...approval, id: "ap-other", sessionId: "s2" }],
      connectRequests: [request, { ...request, id: "rq-other", sessionId: "s2" }],
    });
    mountWithService(service, <ChatPanel state={baseState} onSend={() => {}} onStop={() => {}} unavailableReason={null} sessionId="s1" />);
    const transcript = byTestId("chat-transcript");
    expect(qa('[data-testid="approval-card"]').map((card) => card.getAttribute("data-approval"))).toEqual(["ap-1"]);
    expect(qa('[data-testid="connect-request-card"]').map((card) => card.getAttribute("data-request"))).toEqual(["rq-1"]);
    expect(transcript.lastElementChild?.getAttribute("data-testid")).toBe("chat-approval");
    click(byTestId("approval-approve"));
    expect(service.resolveApproval).toHaveBeenCalledWith("ap-1", "approved");
    expect(q('[data-testid="approval-card"]')).toBeNull();
  });

  it("puts the connector control in the chat composer, keyed to the session", () => {
    const service = createFakeService({ connectors: [connectorView("acme")], connections: [connection("c1", "acme")] });
    mountWithService(service, <ChatPanel state={baseState} onSend={() => {}} onStop={() => {}} unavailableReason={null} sessionId="s9" />);
    click(byTestId("composer-connectors"));
    click(document.querySelector('[data-connection="c1"] [role="switch"]'));
    expect(service.setSessionConnectionEnabled).toHaveBeenCalledWith("s9", "c1", false);
  });

  it("is unchanged without a connector service", () => {
    mount(<ChatPanel state={baseState} onSend={() => {}} onStop={() => {}} unavailableReason={null} />);
    expect(q('[data-testid="composer-connectors"]')).toBeNull();
    expect(byTestId("chat-tool-label").textContent).toBe(`Running ${info.toolName}`);
  });
});
