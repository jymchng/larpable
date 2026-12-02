// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspacePort } from "../src/ports/registry";
import {
  PortNotice,
  PortsList,
  PortsMenu,
  canOpenPort,
  localUrlFor,
  newlyReadyHttpPort,
  portStatusLabel,
} from "../src/ui/ports-panel";
import { ToolsMenu } from "../src/ui/tools-menu";
import { createWorkspaceIntents, WorkspaceIntentsContext } from "../src/workspace/intents";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function port(number: number, extra: Partial<WorkspacePort> = {}): WorkspacePort {
  return {
    id: `w:${String(number)}`,
    workspaceId: "w",
    port: number,
    protocol: "http",
    status: "ready",
    detectedAt: 0,
    command: `bun server.ts ${String(number)}`,
    ...extra,
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
});
function render(node: React.ReactNode): HTMLDivElement {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}
const q = (el: ParentNode, selector: string) => el.querySelector(selector) as HTMLElement | null;

describe("port helpers", () => {
  it("copies the address the user would type", () => {
    expect(localUrlFor(3000)).toBe("http://localhost:3000/");
    expect(localUrlFor(5173, "app")).toBe("http://localhost:5173/app");
  });

  it("labels statuses and only offers ready HTTP ports as pages", () => {
    expect(portStatusLabel(port(1))).toBe("Ready");
    expect(portStatusLabel(port(1, { protocol: "unknown" }))).toBe("Listening");
    expect(portStatusLabel(port(1, { status: "starting" }))).toBe("Starting");
    expect(portStatusLabel(port(1, { status: "unavailable" }))).toBe("Unavailable");
    expect(canOpenPort(port(1))).toBe(true);
    expect(canOpenPort(port(1, { protocol: "unknown" }))).toBe(false);
    expect(canOpenPort(port(1, { status: "starting" }))).toBe(false);
  });

  it("announces a port when it becomes a ready HTTP service, once", () => {
    const starting = port(3000, { status: "starting", protocol: "unknown" });
    expect(newlyReadyHttpPort([{ type: "port.opened", port: starting }])).toBeNull();
    expect(newlyReadyHttpPort([{ type: "port.updated", port: port(3000), previous: starting }])?.port).toBe(3000);
    // A refresh of an already-ready port is not news.
    expect(newlyReadyHttpPort([{ type: "port.updated", port: port(3000), previous: port(3000) }])).toBeNull();
    expect(newlyReadyHttpPort([{ type: "port.opened", port: port(8080) }])?.port).toBe(8080);
    expect(newlyReadyHttpPort([{ type: "port.closed", port: port(3000) }])).toBeNull();
    expect(newlyReadyHttpPort([{ type: "port.opened", port: port(5432, { protocol: "unknown" }) }])).toBeNull();
  });
});

describe("PortsList", () => {
  it("lists port, command and status, with Open only for HTTP", () => {
    const onOpen = vi.fn();
    const onCopy = vi.fn();
    const el = render(
      <PortsList ports={[port(3000), port(5432, { protocol: "unknown", command: "postgres" })]} onOpen={onOpen} onCopy={onCopy} />,
    );
    const rows = el.querySelectorAll("[data-testid=port-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("3000");
    expect(rows[0]!.textContent).toContain("bun server.ts 3000");
    expect(rows[0]!.getAttribute("data-status")).toBe("ready");
    expect(rows[1]!.textContent).toContain("postgres");
    expect((q(rows[1]!, "[data-testid=port-open]") as HTMLButtonElement).disabled).toBe(true);
    act(() => q(rows[0]!, "[data-testid=port-open]")!.click());
    act(() => q(rows[1]!, "[data-testid=port-copy]")!.click());
    expect(onOpen).toHaveBeenCalledWith(3000);
    expect(onCopy).toHaveBeenCalledWith(5432);
  });

  it("says how to get a port when there is none, and why when there is no machine", () => {
    expect(q(render(<PortsList ports={[]} onOpen={vi.fn()} onCopy={vi.fn()} />), "[data-testid=ports-empty]")).not.toBeNull();
    act(() => root?.unmount());
    const el = render(<PortsList ports={[]} onOpen={vi.fn()} onCopy={vi.fn()} unavailableReason="No machine." />);
    expect(q(el, "[data-testid=ports-unavailable]")!.textContent).toBe("No machine.");
  });
});

describe("PortsMenu", () => {
  it("opens from its trigger and from the openPorts intent, and closes on Open", () => {
    const intents = createWorkspaceIntents();
    const onOpen = vi.fn();
    const el = render(
      <WorkspaceIntentsContext.Provider value={intents}>
        <PortsMenu ports={[port(3000)]} onOpen={onOpen} onCopy={vi.fn()} />
      </WorkspaceIntentsContext.Provider>,
    );
    const popover = () => q(el, "#preview-ports-popover")!;
    expect(popover().className).toContain("hidden");
    // Regression (phone acceptance): left-aligned to its trigger, so it stays on screen at 390 px.
    expect(popover().className).toContain("left-0");
    expect(popover().className).toContain("right-auto");
    expect(q(el, "[data-testid=preview-ports-count]")!.textContent).toBe("1");
    act(() => intents.dispatch({ type: "openPorts" }));
    expect(popover().className).not.toContain("hidden");
    act(() => q(el, "[data-testid=port-open]")!.click());
    expect(onOpen).toHaveBeenCalledWith(3000);
    expect(popover().className).toContain("hidden");
    act(() => q(el, "[data-testid=preview-ports]")!.click());
    expect(popover().className).not.toContain("hidden");
  });
});

describe("PortNotice", () => {
  it("offers Open and dismiss", () => {
    const onOpen = vi.fn();
    const onDismiss = vi.fn();
    const el = render(<PortNotice port={3000} onOpen={onOpen} onDismiss={onDismiss} />);
    expect(q(el, "[data-testid=port-notice]")!.textContent).toContain("Port 3000 is ready");
    act(() => q(el, "[data-testid=port-notice-open]")!.click());
    act(() => q(el, "[data-testid=port-notice-dismiss]")!.click());
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

describe("ToolsMenu Ports row", () => {
  it("appears only with a handler", () => {
    const onPorts = vi.fn();
    const el = render(
      <ToolsMenu changeCount={0} buildLabel={null} onTerminal={vi.fn()} onChanges={vi.fn()} onBuild={vi.fn()} onPorts={onPorts} />,
    );
    act(() => q(el, "[data-testid=tools-ports]")!.click());
    expect(onPorts).toHaveBeenCalledOnce();
    act(() => root?.unmount());
    const without = render(<ToolsMenu changeCount={0} buildLabel={null} onTerminal={vi.fn()} onChanges={vi.fn()} onBuild={vi.fn()} />);
    expect(q(without, "[data-testid=tools-ports]")).toBeNull();
  });
});
