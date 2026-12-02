// @vitest-environment jsdom
/**
 * Adding a connector and connecting it: form validation, the masked API key with its reveal
 * toggle (never rendered again after submit), discovered tools with their switches, Save →
 * confirmConnection with the chosen map, Cancel → cancelPending, errors with a retry, and
 * OAuth's connect call happening inside the click.
 */

import { act } from "react";
import { describe, expect, it } from "vitest";

import { ConnectorError } from "../../src/connectors/core/errors";
import { AddConnectorDialog, validateConnectorForm } from "../../src/connectors/ui/add-connector-dialog";
import { ConnectionDialog } from "../../src/connectors/ui/connection-dialog";
import { ConnectorsPage } from "../../src/connectors/ui/connectors-page";
import { validateServerUrl } from "../../src/connectors/ui/format";
import { connectorView, createFakeService } from "./fake-service";
import { blur, byTestId, click, flush, mountWithService, q, qa, text, type } from "./dom";

const SECRET = "sk-test-0123456789abcdefghij";

function apiKeyConnector() {
  return connectorView("acme", { name: "Acme Docs", authentication: { type: "api_key", label: "API key" } });
}

describe("add connector", () => {
  it("validates the name and URL inline, and does not call the service until they are valid", async () => {
    const service = createFakeService();
    mountWithService(service, <AddConnectorDialog open onClose={() => {}} onSaved={() => {}} />);
    click(byTestId("add-connector-submit"));
    await flush();
    const errors = qa('[data-testid="field-error"]').map((element) => element.textContent);
    expect(errors).toContain("Give the connector a name.");
    expect(errors).toContain("Enter the server's URL.");
    expect(service.addConnector).not.toHaveBeenCalled();

    type(byTestId("add-connector-url"), "http://example.com/mcp");
    blur(byTestId("add-connector-url"));
    expect(text()).toContain("The URL must start with https://.");
    expect(byTestId("add-connector-url").getAttribute("aria-invalid")).toBe("true");
    type(byTestId("add-connector-url"), "not a url");
    expect(text()).toContain("That is not a valid URL");
  });

  it("adds with name, URL, category, description and auth method", async () => {
    const service = createFakeService();
    const saved: string[] = [];
    mountWithService(service, <AddConnectorDialog open onClose={() => {}} onSaved={(view) => saved.push(view.id)} />);
    type(byTestId("add-connector-name"), "  Acme Docs ");
    type(byTestId("add-connector-url"), "https://mcp.acme.dev/mcp");
    type(byTestId("add-connector-category"), "Productivity");
    type(byTestId("add-connector-description"), "Search company docs");
    click(byTestId("add-connector-auth-api_key"));
    click(byTestId("add-connector-submit"));
    await flush();
    expect(service.addConnector).toHaveBeenCalledWith({
      name: "Acme Docs",
      serverUrl: "https://mcp.acme.dev/mcp",
      category: "Productivity",
      description: "Search company docs",
      auth: { type: "api_key" },
    });
    expect(saved).toHaveLength(1);
  });

  it("shows the service's error message, not raw details", async () => {
    const service = createFakeService();
    (service.addConnector as unknown as { mockRejectedValueOnce: (error: unknown) => void }).mockRejectedValueOnce(
      new ConnectorError("INVALID_ARGUMENTS", "Private network addresses are not allowed.", { details: "resolved 10.0.0.1" }),
    );
    mountWithService(service, <AddConnectorDialog open onClose={() => {}} onSaved={() => {}} />);
    type(byTestId("add-connector-name"), "Acme");
    type(byTestId("add-connector-url"), "https://intranet.example/mcp");
    click(byTestId("add-connector-submit"));
    await flush();
    expect(byTestId("add-connector-error").textContent).toBe("Private network addresses are not allowed.");
    expect(text()).not.toContain("10.0.0.1");
  });

  it("goes straight on to the connection dialog after adding", async () => {
    const service = createFakeService();
    mountWithService(service, <ConnectorsPage />);
    click(byTestId("connectors-empty-add"));
    type(byTestId("add-connector-name"), "Acme Docs");
    type(byTestId("add-connector-url"), "https://mcp.acme.dev/mcp");
    click(byTestId("add-connector-submit"));
    await flush();
    expect(q('[data-testid="add-connector-dialog"]')).toBeNull();
    expect(text(byTestId("connection-dialog"))).toContain("Connect Acme Docs");
  });

  it("pure rules", () => {
    expect(validateServerUrl("https://x.example/mcp")).toBeNull();
    expect(validateServerUrl("https://user:pw@x.example/mcp")).toContain("user name and password");
    expect(validateConnectorForm({ name: "x".repeat(61), serverUrl: "https://a.b", description: "", website: "" }, false).name).toBeDefined();
    expect(validateConnectorForm({ name: "ok", serverUrl: "", description: "", website: "javascript:alert(1)" }, true)).toEqual({
      website: "Enter a web address starting with https://.",
    });
  });
});

describe("the connection flow", () => {
  it("masks the API key, reveals and hides it on request, and never renders it after submit", async () => {
    const service = createFakeService({ connectors: [apiKeyConnector()] });
    service.script.connect = "hold";
    mountWithService(service, <ConnectionDialog open connector={apiKeyConnector()} onClose={() => {}} />);

    const input = byTestId<HTMLInputElement>("connection-secret");
    expect(input.type).toBe("password");
    type(input, SECRET);
    const reveal = byTestId("connection-secret-reveal");
    expect(reveal.getAttribute("aria-pressed")).toBe("false");
    expect(reveal.getAttribute("aria-label")).toBe("Show API key");
    click(reveal);
    expect(byTestId<HTMLInputElement>("connection-secret").type).toBe("text");
    expect(byTestId("connection-secret-reveal").getAttribute("aria-label")).toBe("Hide API key");
    click(byTestId("connection-secret-reveal"));
    expect(byTestId<HTMLInputElement>("connection-secret").type).toBe("password");

    click(byTestId("connection-connect"));
    expect(service.connect).toHaveBeenCalledWith("acme", { type: "api_key", secret: SECRET }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    // Connecting: the key is gone from the DOM (no input, no echo).
    expect(byTestId("connection-step").getAttribute("data-step")).toBe("connecting");
    expect(text()).toContain("Discovering tools");
    expect(q('[data-testid="connection-secret"]')).toBeNull();
    expect(document.body.innerHTML).not.toContain(SECRET);

    // A failure returns to the form with an empty field and the message.
    service.release!.reject(new ConnectorError("AUTH_EXPIRED", "The API key was rejected."));
    await flush();
    expect(byTestId("connection-error").textContent).toContain("The API key was rejected.");
    expect(byTestId<HTMLInputElement>("connection-secret").value).toBe("");
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(byTestId("connection-connect").textContent).toContain("Try again");
  });

  it("refuses an empty key without calling the service", () => {
    const service = createFakeService({ connectors: [apiKeyConnector()] });
    mountWithService(service, <ConnectionDialog open connector={apiKeyConnector()} onClose={() => {}} />);
    click(byTestId("connection-connect"));
    expect(service.connect).not.toHaveBeenCalled();
    expect(byTestId("connection-error").textContent).toContain("Paste the api key");
  });

  it("lists discovered tools with switches preset from defaults, rejected tools with reasons, and saves the chosen map", async () => {
    const service = createFakeService({ connectors: [connectorView("acme")] });
    let closed = 0;
    mountWithService(service, <ConnectionDialog open connector={connectorView("acme")} onClose={() => (closed += 1)} />);
    click(byTestId("connection-connect"));
    await flush();
    expect(byTestId("connection-step").getAttribute("data-step")).toBe("review");
    expect(text(byTestId("connection-account"))).toContain("Ada Lovelace");

    const switchFor = (name: string) =>
      document.querySelector(`[data-testid="connection-tool"][data-capability="${name}"] [role="switch"]`)!;
    expect(switchFor("search_files").getAttribute("aria-checked")).toBe("true");
    expect(switchFor("create_file").getAttribute("aria-checked")).toBe("true");
    expect(switchFor("delete_file").getAttribute("aria-checked")).toBe("false");
    // Read/write classification and the approval marker.
    const row = (name: string) => document.querySelector(`[data-testid="connection-tool"][data-capability="${name}"]`)!;
    expect(text(row("search_files"))).toContain("Search");
    expect(text(row("search_files"))).not.toContain("Requires approval");
    expect(text(row("delete_file"))).toContain("Requires approval");
    expect(text(byTestId("connection-rejected"))).toContain("weird_tool");
    expect(text(byTestId("connection-rejected"))).toContain("unsupported keyword");

    click(switchFor("create_file"));
    click(switchFor("delete_file"));
    click(byTestId("connection-save"));
    await flush();
    expect(service.confirmConnection).toHaveBeenCalledWith("pending-1", {
      search_files: true,
      create_file: false,
      delete_file: true,
    });
    expect(service.cancelPending).not.toHaveBeenCalled();
    expect(closed).toBe(1);
  });

  it("cancels the pending connection on Cancel", async () => {
    const service = createFakeService({ connectors: [connectorView("acme")] });
    let closed = 0;
    mountWithService(service, <ConnectionDialog open connector={connectorView("acme")} onClose={() => (closed += 1)} />);
    click(byTestId("connection-connect"));
    await flush();
    click(byTestId("connection-cancel"));
    await flush();
    expect(service.cancelPending).toHaveBeenCalledWith("pending-1");
    expect(service.confirmConnection).not.toHaveBeenCalled();
    expect(closed).toBe(1);
  });

  it("shows a connection error with its message and retries", async () => {
    const service = createFakeService({ connectors: [connectorView("acme")] });
    service.script.connect = "reject";
    mountWithService(service, <ConnectionDialog open connector={connectorView("acme")} onClose={() => {}} />);
    click(byTestId("connection-connect"));
    await flush();
    expect(byTestId("connection-error").getAttribute("role")).toBe("alert");
    expect(byTestId("connection-error").textContent).toContain("The service could not be reached.");
    service.script.connect = "resolve";
    click(byTestId("connection-connect"));
    await flush();
    expect(service.connect).toHaveBeenCalledTimes(2);
    expect(byTestId("connection-step").getAttribute("data-step")).toBe("review");
  });

  it("calls connect for OAuth synchronously inside the click (the popup's user gesture)", () => {
    const connector = connectorView("oauthy", { authentication: { type: "oauth", client: "public" } });
    const service = createFakeService({ connectors: [connector] });
    service.script.connect = "hold";
    mountWithService(service, <ConnectionDialog open connector={connector} onClose={() => {}} />);
    const button = byTestId("connection-connect");
    expect(button.textContent).toContain("Continue to sign in");
    // Counted synchronously right after click() returns — before any microtask or re-render —
    // so the call happened inside the gesture.
    let callsDuringClick = 0;
    act(() => {
      button.click();
      callsDuringClick = (service.connect as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    });
    expect(callsDuringClick).toBe(1);
    expect(service.connect).toHaveBeenCalledWith("oauthy", { type: "oauth" }, expect.anything());
  });

  it("passes the connection being replaced when reconnecting", () => {
    const service = createFakeService({ connectors: [connectorView("acme")] });
    service.script.connect = "hold";
    mountWithService(service, <ConnectionDialog open connector={connectorView("acme")} replaces="old-conn" onClose={() => {}} />);
    expect(text(byTestId("connection-dialog"))).toContain("Reconnect Acme");
    click(byTestId("connection-connect"));
    expect(service.connect).toHaveBeenCalledWith("acme", { type: "none" }, expect.objectContaining({ replaces: "old-conn" }));
  });
});
