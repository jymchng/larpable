// @vitest-environment jsdom
/**
 * Connected apps (PRD §5.2): rows, permission summary, test / refresh / disconnect.
 */

import { describe, expect, it, vi } from "vitest";

import { ConnectedApps } from "../../src/connectors/ui/connected-apps";
import { connection, connectorView, createFakeService } from "./fake-service";
import { byTestId, click, flush, mountWithService, q, qa, text } from "./dom";

function setup(extra: Parameters<typeof createFakeService>[0] = {}) {
  const service = createFakeService({
    connectors: [connectorView("acme", { name: "Acme Docs" })],
    connections: [connection("c1", "acme", { label: "Work", authentication: { type: "api_key" } })],
    ...extra,
  });
  const onOpenDetails = vi.fn();
  const onReconnect = vi.fn();
  const onBrowse = vi.fn();
  mountWithService(
    service,
    <ConnectedApps onOpenDetails={onOpenDetails} onReconnect={onReconnect} onBrowse={onBrowse} now={() => 2_000} />,
  );
  return { service, onOpenDetails, onReconnect, onBrowse };
}

describe("Connected apps", () => {
  it("shows an empty state that leads back to the directory", () => {
    const { onBrowse } = setup({ connections: [] });
    expect(text(byTestId("connected-apps-empty"))).toContain("No connected apps yet");
    click(q("[data-testid='connected-apps-empty'] button"));
    expect(onBrowse).toHaveBeenCalledTimes(1);
  });

  it("renders icon, name, account, status, auth method and permission summary", () => {
    setup();
    const rows = qa('[data-testid="connected-app"]');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.querySelector('[data-testid="connector-icon-avatar"]')).not.toBeNull();
    expect(text(row.querySelector('[data-testid="connected-app-open"]'))).toBe("Acme Docs");
    expect(text(row.querySelector('[data-testid="connected-app-account"]'))).toContain("Work");
    expect(text(row.querySelector('[data-testid="connected-app-account"]'))).toContain("ada@example.com");
    expect(text(row.querySelector('[data-testid="connected-app-status"]'))).toContain("Connected");
    expect(text(row)).toContain("API key");
    // search_files on by default, delete_file (delete) off by default.
    expect(text(row.querySelector('[data-testid="connected-app-summary"]'))).toBe("1 of 2 tools enabled");
  });

  it("counts tools that need approval in the summary", () => {
    setup({ permissions: { c1: { delete_file: true } } });
    expect(text(byTestId("connected-app-summary"))).toBe("2 of 2 tools enabled · 1 need approval");
  });

  it("opens details from the name and Manage", () => {
    const { onOpenDetails } = setup();
    click(byTestId("connected-app-open"));
    click(byTestId("connected-app-permissions"));
    expect(onOpenDetails).toHaveBeenCalledTimes(2);
    expect(onOpenDetails).toHaveBeenLastCalledWith("acme", "c1");
  });

  it("tests the connection and reports success", async () => {
    const { service } = setup();
    click(byTestId("connected-app-test"));
    await flush();
    expect(service.testConnection).toHaveBeenCalledWith("c1");
    expect(text(byTestId("connected-app-notice"))).toContain("The connection is working.");
  });

  it("tests the connection and reports the failure sentence", async () => {
    const { service } = setup();
    service.script.testResult = "error";
    click(byTestId("connected-app-test"));
    await flush();
    const notice = byTestId("connected-app-notice");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(text(notice)).toContain("HTTP 500");
  });

  it("refreshes capabilities", async () => {
    const { service } = setup();
    click(byTestId("connected-app-refresh"));
    await flush();
    expect(service.refreshCapabilities).toHaveBeenCalledWith("c1");
    expect(text(byTestId("connected-app-notice"))).toContain("2 tools available");
  });

  it("offers Reconnect for an expired connection", () => {
    const { onReconnect } = setup({ connections: [connection("c1", "acme", { status: "expired" })] });
    click(byTestId("connected-app-reconnect"));
    expect(onReconnect).toHaveBeenCalledWith("acme", "c1");
  });

  it("asks before disconnecting; Cancel does nothing, Confirm disconnects", async () => {
    const { service } = setup();
    click(byTestId("connected-app-disconnect"));
    expect(text(byTestId("connected-app-disconnect-confirm"))).toContain("Disconnect Acme Docs?");
    click(byTestId("connected-app-disconnect-confirm-cancel"));
    expect(q('[data-testid="connected-app-disconnect-confirm"]')).toBeNull();
    expect(service.disconnect).not.toHaveBeenCalled();

    click(byTestId("connected-app-disconnect"));
    click(byTestId("connected-app-disconnect-confirm-confirm"));
    await flush();
    expect(service.disconnect).toHaveBeenCalledWith("c1");
    expect(q('[data-testid="connected-app-disconnect-confirm"]')).toBeNull();
    expect(byTestId("connected-apps-empty")).toBeTruthy();
  });
});
