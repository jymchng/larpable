// @vitest-environment jsdom
/**
 * The Connectors directory: search, category filter, sorting, the Connected filter, the
 * empty state, and PRD §5.1's six card states.
 */

import { describe, expect, it } from "vitest";

import { ConnectorsPage } from "../../src/connectors/ui/connectors-page";
import { cardStateFor, CARD_STATE_LABEL } from "../../src/connectors/ui/format";
import { filterDirectory, DEFAULT_DIRECTORY_QUERY } from "../../src/connectors/ui/connector-directory";
import { connection, connectorView, createFakeService } from "./fake-service";
import { byTestId, click, mountWithService, qa, text, type } from "./dom";

function names(): string[] {
  return qa('[data-testid="connector-card"]').map((card) => card.querySelector('[data-testid="connector-card-open"]')!.textContent ?? "");
}

const connectors = [
  connectorView("zeta", { name: "Zeta Tickets", category: "Project Management", addedAt: 3_000, description: "Issue tracker" }),
  connectorView("acme", { name: "Acme Docs", category: "Productivity", addedAt: 1_000, description: "Search company documents" }),
  connectorView("mid", { name: "Mid Chat", category: "Communication", addedAt: 2_000 }),
];

describe("the connector directory", () => {
  it("explains MCP connectors in plain words when there are none, with an Add action", () => {
    const service = createFakeService();
    mountWithService(service, <ConnectorsPage />);
    const empty = byTestId("connectors-empty");
    expect(text(empty)).toContain("Model Context Protocol");
    expect(text(empty)).toContain("Add connector");
    click(byTestId("connectors-empty-add"));
    expect(byTestId("add-connector-dialog")).toBeTruthy();
  });

  it("sorts A–Z by default and by recently added on request", () => {
    const service = createFakeService({ connectors });
    mountWithService(service, <ConnectorsPage />);
    expect(names()).toEqual(["Acme Docs", "Mid Chat", "Zeta Tickets"]);
    type(byTestId("connectors-sort"), "recent");
    expect(names()).toEqual(["Zeta Tickets", "Mid Chat", "Acme Docs"]);
  });

  it("searches name, description and category, and filters by category", () => {
    const service = createFakeService({ connectors });
    mountWithService(service, <ConnectorsPage />);
    type(byTestId("connectors-search"), "documents");
    expect(names()).toEqual(["Acme Docs"]);
    type(byTestId("connectors-search"), "");
    type(byTestId("connectors-category"), "Communication");
    expect(names()).toEqual(["Mid Chat"]);
    type(byTestId("connectors-search"), "nothing-like-this");
    expect(byTestId("connectors-no-match")).toBeTruthy();
  });

  it("filters to connected connectors", () => {
    const service = createFakeService({ connectors, connections: [connection("c1", "mid")] });
    mountWithService(service, <ConnectorsPage />);
    const filter = byTestId("connectors-connected-filter");
    expect(filter.getAttribute("aria-pressed")).toBe("false");
    click(filter);
    expect(filter.getAttribute("aria-pressed")).toBe("true");
    expect(names()).toEqual(["Mid Chat"]);
  });

  it("renders every card state with the PRD's words", () => {
    const service = createFakeService({
      connectors: [
        connectorView("available"),
        connectorView("connected"),
        connectorView("connecting"),
        connectorView("expired"),
        connectorView("broken"),
        connectorView("off", { disabled: true }),
      ],
      connections: [
        connection("c-ok", "connected"),
        connection("c-exp", "expired", { status: "expired" }),
        connection("c-err", "broken", { status: "error", lastError: "Server error" }),
      ],
      busy: { connecting: "connecting" },
    });
    mountWithService(service, <ConnectorsPage />);
    const stateOf = (id: string) => byTestId(`connector-card`) && document.querySelector(`[data-connector="${id}"]`)!;
    expect(stateOf("available").getAttribute("data-state")).toBe("available");
    expect(text(stateOf("available"))).toContain("Connect");
    expect(text(stateOf("connected"))).toContain("Connected");
    expect(text(stateOf("connecting"))).toContain("Connecting…");
    expect(text(stateOf("expired"))).toContain("Reconnect");
    expect(text(stateOf("broken"))).toContain("Attention required");
    expect(text(stateOf("off"))).toContain("Disabled");
    // An available connector is never presented as connected.
    expect(text(stateOf("available"))).not.toContain("Connected");
  });

  it("opens the connection flow from Connect and from Reconnect (replacing the expired connection)", () => {
    const service = createFakeService({
      connectors: [connectorView("acme"), connectorView("old")],
      connections: [connection("c-exp", "old", { status: "expired" })],
    });
    mountWithService(service, <ConnectorsPage />);
    click(document.querySelector('[data-connector="acme"] [data-testid="connector-card-action"]'));
    expect(text(byTestId("connection-dialog"))).toContain("Connect Acme");
    click(byTestId("connection-cancel"));
    click(document.querySelector('[data-connector="old"] [data-testid="connector-card-action"]'));
    expect(text(byTestId("connection-dialog"))).toContain("Reconnect Old");
  });

  it("opens details from the card title", () => {
    const service = createFakeService({ connectors });
    mountWithService(service, <ConnectorsPage />);
    click(document.querySelector('[data-connector="acme"] [data-testid="connector-card-open"]'));
    expect(byTestId("connector-details").getAttribute("data-connector")).toBe("acme");
    click(byTestId("connector-details-back"));
    expect(byTestId("connector-directory")).toBeTruthy();
  });
});

describe("card state and filtering rules (pure)", () => {
  it("prefers problems over health and ignores disconnected history", () => {
    const view = connectorView("x");
    expect(cardStateFor(view, [], {})).toBe("available");
    expect(cardStateFor(view, [connection("a", "x", { status: "disconnected" })], {})).toBe("available");
    expect(cardStateFor(view, [connection("a", "x"), connection("b", "x", { status: "expired" })], {})).toBe("auth_required");
    expect(cardStateFor(view, [connection("a", "x"), connection("b", "x", { status: "error" })], {})).toBe("error");
    expect(cardStateFor({ ...view, disabled: true }, [connection("a", "x")], {})).toBe("disabled");
    expect(CARD_STATE_LABEL.auth_required).toBe("Reconnect");
  });

  it("keeps the query's order and filters without mutating input", () => {
    const input = [...connectors];
    const result = filterDirectory(input, [], {}, { ...DEFAULT_DIRECTORY_QUERY, sort: "recent" });
    expect(result.map((entry) => entry.connector.id)).toEqual(["zeta", "mid", "acme"]);
    expect(input.map((item) => item.id)).toEqual(["zeta", "acme", "mid"]);
  });
});
