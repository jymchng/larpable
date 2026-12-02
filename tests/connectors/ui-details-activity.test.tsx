// @vitest-environment jsdom
/**
 * Connector details (PRD §5.3, §11.2, §14.3) and the activity log (PRD §19).
 */

import { describe, expect, it, vi } from "vitest";

import type { AuditEvent } from "../../src/connectors/core/types";
import { ActivityLog } from "../../src/connectors/ui/activity-log";
import { ConnectorDetails } from "../../src/connectors/ui/connector-details";
import { connection, connectorView, createFakeService } from "./fake-service";
import { byTestId, click, flush, mountWithService, q, qa, text, type } from "./dom";

function setupDetails(extra: Parameters<typeof createFakeService>[0] = {}) {
  const service = createFakeService({
    connectors: [
      connectorView("acme", {
        name: "Acme Docs",
        description: "Search company documents",
        publisher: "Acme Inc.",
        website: "https://acme.example.com",
        serverUrl: "https://mcp.acme.example.com/mcp",
        authentication: { type: "api_key", label: "API key" },
      }),
    ],
    connections: [connection("c1", "acme", { authentication: { type: "api_key" } })],
    ...extra,
  });
  const onBack = vi.fn();
  const onConnect = vi.fn();
  const onEdit = vi.fn();
  mountWithService(
    service,
    <ConnectorDetails connectorId="acme" onBack={onBack} onConnect={onConnect} onEdit={onEdit} now={() => 2_000} />,
  );
  return { service, onBack, onConnect, onEdit };
}

function capabilityRow(name: string): HTMLElement {
  const row = q<HTMLElement>(`[data-testid="capability-row"][data-capability="${name}"]`);
  if (row === null) throw new Error(`no capability row ${name}`);
  return row;
}

describe("connector details", () => {
  it("renders the overview fields", () => {
    setupDetails();
    const overview = text(byTestId("connector-overview"));
    expect(overview).toContain("Search company documents");
    expect(overview).toContain("Acme Inc.");
    expect(overview).toContain("https://acme.example.com");
    expect(overview).toContain("https://mcp.acme.example.com/mcp");
    expect(overview).toContain("API key");
    expect(overview).toContain("Connected");
    const link = byTestId("connector-overview").querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://acme.example.com");
    expect(link.getAttribute("rel")).toContain("noreferrer");
  });

  it("shows the connection's account and health", () => {
    setupDetails();
    expect(text(byTestId("connection-panel-account"))).toContain("Ada Lovelace");
    expect(text(byTestId("connection-panel-status"))).toContain("Connected");
  });

  it("marks tools that need approval and toggles capabilities through the service", async () => {
    const { service } = setupDetails();
    expect(capabilityRow("search_files").querySelector('[data-testid="capability-approval"]')).toBeNull();
    expect(text(capabilityRow("delete_file").querySelector('[data-testid="capability-approval"]'))).toContain("Requires approval");

    const searchSwitch = capabilityRow("search_files").querySelector('[data-testid="capability-switch"]')!;
    const deleteSwitch = capabilityRow("delete_file").querySelector('[data-testid="capability-switch"]')!;
    expect(searchSwitch.getAttribute("aria-checked")).toBe("true");
    expect(deleteSwitch.getAttribute("aria-checked")).toBe("false");

    click(searchSwitch);
    await flush();
    expect(service.setCapabilityEnabled).toHaveBeenLastCalledWith("c1", "search_files", false);

    click(capabilityRow("delete_file").querySelector('[data-testid="capability-switch"]'));
    await flush();
    expect(service.setCapabilityEnabled).toHaveBeenLastCalledWith("c1", "delete_file", true);
    expect(capabilityRow("delete_file").querySelector('[data-testid="capability-switch"]')!.getAttribute("aria-checked")).toBe("true");
  });

  it("renames the connection", async () => {
    const { service } = setupDetails();
    click(byTestId("connection-rename"));
    type(byTestId("connection-rename-input"), "  Work account ");
    click(byTestId("connection-rename-save"));
    await flush();
    expect(service.renameConnection).toHaveBeenCalledWith("c1", "Work account");
    expect(q('[data-testid="connection-rename-input"]')).toBeNull();
  });

  it("disables the connector", async () => {
    const { service } = setupDetails();
    click(byTestId("connector-details-toggle"));
    await flush();
    expect(service.updateConnector).toHaveBeenCalledWith("acme", { disabled: true });
    expect(byTestId("connector-details-disabled")).toBeTruthy();
    expect(text(byTestId("connector-details-toggle"))).toContain("Enable");
  });

  it("asks before deleting, explaining that credentials are destroyed", async () => {
    const { service, onBack } = setupDetails();
    click(byTestId("connector-details-delete"));
    const confirm = byTestId("connector-delete-confirm");
    expect(confirm.getAttribute("role")).toBe("alertdialog");
    expect(text(confirm)).toMatch(/destroys their stored credentials/);
    click(byTestId("connector-delete-confirm-cancel"));
    expect(service.deleteConnector).not.toHaveBeenCalled();

    click(byTestId("connector-details-delete"));
    click(byTestId("connector-delete-confirm-confirm"));
    await flush();
    expect(service.deleteConnector).toHaveBeenCalledWith("acme");
    expect(onBack).toHaveBeenCalled();
  });

  it("offers Connect when there is no connection", () => {
    const { onConnect } = setupDetails({ connections: [] });
    click(byTestId("connector-details-connect"));
    expect(onConnect).toHaveBeenCalledWith("acme");
  });
});

describe("the activity log", () => {
  const audit: AuditEvent[] = [
    {
      id: "e1",
      timestamp: 5_000,
      connectorId: "acme",
      connectionId: "c1",
      capability: "search_files",
      toolName: "acme_search_files",
      sessionId: "project-1",
      durationMs: 420,
      ok: true,
      approval: "not_required",
    },
    {
      id: "e2",
      timestamp: 4_000,
      connectorId: "acme",
      connectionId: "c1",
      capability: "delete_file",
      toolName: "acme_delete_file",
      sessionId: "project-1",
      durationMs: 1_500,
      ok: false,
      errorCode: "PERMISSION_DENIED",
      approval: "rejected",
    },
  ];

  function setupLog(withAudit = true) {
    const service = createFakeService({
      connectors: [connectorView("acme", { name: "Acme Docs" })],
      connections: [connection("c1", "acme")],
      audit: withAudit ? audit : [],
    });
    mountWithService(service, <ActivityLog sessionLabel={(id) => `Session ${id}`} />);
    return service;
  }

  it("shows an empty state", () => {
    setupLog(false);
    expect(text(byTestId("activity-empty"))).toContain("No activity yet");
  });

  it("renders a row per event with connector, tool, session, duration, result and approval", () => {
    setupLog();
    const rows = qa('[data-testid="activity-row"]');
    expect(rows).toHaveLength(2);
    const [first, second] = rows as [HTMLElement, HTMLElement];
    expect(text(first)).toContain("Acme Docs");
    expect(text(first)).toContain("Search files");
    expect(text(first)).toContain("Session project-1");
    expect(text(first)).toContain("420 ms");
    expect(text(first.querySelector('[data-testid="activity-result"]'))).toContain("Succeeded");
    expect(text(first.querySelector('[data-testid="activity-approval"]'))).toContain("No approval needed");
    expect(second.getAttribute("data-ok")).toBe("false");
    expect(text(second.querySelector('[data-testid="activity-result"]'))).toContain("Failed");
    expect(text(second.querySelector('[data-testid="activity-result"]'))).toContain("permission denied");
    expect(text(second.querySelector('[data-testid="activity-approval"]'))).toContain("Rejected");
    expect(text(second)).toContain("1.5 s");
  });

  it("clears after confirmation", async () => {
    const service = setupLog();
    click(byTestId("activity-clear"));
    click(byTestId("activity-clear-confirm-cancel"));
    expect(service.clearAudit).not.toHaveBeenCalled();
    click(byTestId("activity-clear"));
    click(byTestId("activity-clear-confirm-confirm"));
    await flush();
    expect(service.clearAudit).toHaveBeenCalledTimes(1);
    expect(byTestId("activity-empty")).toBeTruthy();
  });
});
