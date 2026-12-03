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
  newTabUrlFor,
  newlyReadyHttpPort,
  openPortInNewTab,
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

describe("Open in New Tab", () => {
  it("opens the absolute gateway route with noopener", () => {
    const open = vi.fn();
    expect(newTabUrlFor(3000, "https://app.example")).toBe("https://app.example/__preview__/port-3000/");
    expect(openPortInNewTab(5173, open, "https://app.example")).toBe("https://app.example/__preview__/port-5173/");
    expect(open).toHaveBeenCalledWith("https://app.example/__preview__/port-5173/", "_blank", "noopener,noreferrer");
  });

  it("is offered only for ready HTTP ports, and only while the gateway runs", () => {
    const onOpenInNewTab = vi.fn();
    const ports = [
      port(3000),
      port(5432, { protocol: "unknown", command: "postgres" }),
      port(5173, { status: "starting" }),
    ];
    const el = render(<PortsList ports={ports} onOpen={vi.fn()} onCopy={vi.fn()} onOpenInNewTab={onOpenInNewTab} />);
    const button = (n: number) =>
      q(el, `[data-testid=port-row][data-port="${String(n)}"] [data-testid=port-open-tab]`) as HTMLButtonElement;
    expect(button(3000).disabled).toBe(false);
    expect(button(5432).disabled).toBe(true);
    expect(button(5432).title).toBe("Only a ready HTTP server can be opened");
    expect(button(5173).disabled).toBe(true);
    act(() => button(3000).click());
    act(() => button(5432).click());
    expect(onOpenInNewTab).toHaveBeenCalledTimes(1);
    expect(onOpenInNewTab).toHaveBeenCalledWith(3000);

    act(() => root?.unmount());
    const off = render(
      <PortsList
        ports={[port(3000)]}
        onOpen={vi.fn()}
        onCopy={vi.fn()}
        onOpenInNewTab={onOpenInNewTab}
        newTabUnavailableReason="The port gateway is not running yet"
      />,
    );
    const disabled = q(off, "[data-testid=port-open-tab]") as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    expect(disabled.title).toBe("The port gateway is not running yet");
  });

  it("is not rendered without a handler", () => {
    const el = render(<PortsList ports={[port(3000)]} onOpen={vi.fn()} onCopy={vi.fn()} />);
    expect(q(el, "[data-testid=port-open-tab]")).toBeNull();
  });
});

describe("Inspect and Stop", () => {
  const at = Date.UTC(2026, 11, 3, 12, 0, 0);

  it("shows pid, command, status and times in an inline detail, for HTTP and non-HTTP ports alike", () => {
    const el = render(
      <PortsList
        ports={[
          port(3000, { processId: "4242", detectedAt: at, lastCheckedAt: at + 3000 }),
          port(5432, { protocol: "unknown", command: "postgres -D /data", processId: "77", detectedAt: at }),
        ]}
        onOpen={vi.fn()}
        onCopy={vi.fn()}
      />,
    );
    const row = (n: number) => q(el, `[data-testid=port-row][data-port="${String(n)}"]`)!;
    const inspect = q(row(5432), "[data-testid=port-inspect]")!;
    expect(inspect.getAttribute("aria-expanded")).toBe("false");
    expect(q(el, "[data-testid=port-detail]")).toBeNull();
    act(() => inspect.click());
    expect(inspect.getAttribute("aria-expanded")).toBe("true");
    const detail = q(row(5432), "[data-testid=port-detail]")!;
    expect(inspect.getAttribute("aria-controls")).toBe(detail.id);
    expect(q(detail, "[data-testid=port-detail-pid]")!.textContent).toBe("77");
    expect(q(detail, "[data-testid=port-detail-command]")!.textContent).toBe("postgres -D /data");
    expect(q(detail, "[data-testid=port-detail-status]")!.textContent).toBe("Listening · not HTTP");
    expect(q(detail, "[data-testid=port-detail-detected] time")!.getAttribute("dateTime")).toBe(new Date(at).toISOString());
    expect(q(detail, "[data-testid=port-detail-checked]")!.textContent).toBe("—");
    // Still never a page.
    expect((q(row(5432), "[data-testid=port-open]") as HTMLButtonElement).disabled).toBe(true);

    act(() => q(row(3000), "[data-testid=port-inspect]")!.click());
    const http = q(row(3000), "[data-testid=port-detail]")!;
    expect(q(http, "[data-testid=port-detail-pid]")!.textContent).toBe("4242");
    expect(q(http, "[data-testid=port-detail-status]")!.textContent).toBe("Ready · HTTP");
    expect(q(http, "[data-testid=port-detail-checked] time")!.getAttribute("dateTime")).toBe(new Date(at + 3000).toISOString());
    // One detail at a time.
    expect(q(row(5432), "[data-testid=port-detail]")).toBeNull();
    act(() => q(row(3000), "[data-testid=port-inspect]")!.click());
    expect(q(el, "[data-testid=port-detail]")).toBeNull();
  });

  it("asks for confirmation before stopping, and can be cancelled", async () => {
    const onStop = vi.fn(async () => undefined);
    const el = render(
      <PortsList
        ports={[port(5432, { protocol: "unknown", command: "postgres", processId: "77" })]}
        onOpen={vi.fn()}
        onCopy={vi.fn()}
        onStop={onStop}
      />,
    );
    act(() => q(el, "[data-testid=port-inspect]")!.click());
    expect(q(el, "[data-testid=port-stop-confirm]")).toBeNull();
    act(() => q(el, "[data-testid=port-stop]")!.click());
    expect(onStop).not.toHaveBeenCalled();
    expect(q(el, "[data-testid=port-stop-confirm]")!.textContent).toContain("Send SIGTERM to process 77");
    act(() => q(el, "[data-testid=port-stop-cancel]")!.click());
    expect(q(el, "[data-testid=port-stop-confirm]")).toBeNull();
    expect(onStop).not.toHaveBeenCalled();

    act(() => q(el, "[data-testid=port-stop]")!.click());
    await act(async () => q(el, "[data-testid=port-stop-confirm-yes]")!.click());
    expect(onStop).toHaveBeenCalledOnce();
    expect(onStop).toHaveBeenCalledWith(5432, "77");
    // The attempt is over: back to the plain Stop button.
    expect(q(el, "[data-testid=port-stop-confirm]")).toBeNull();
    expect(q(el, "[data-testid=port-stop]")).not.toBeNull();
  });

  it("offers no Stop without a valid pid", () => {
    const onStop = vi.fn();
    for (const processId of [undefined, "0", "1", "-1", "12; reboot", "abc"]) {
      const el = render(
        <PortsList
          ports={[port(3000, processId === undefined ? {} : { processId })]}
          onOpen={vi.fn()}
          onCopy={vi.fn()}
          onStop={onStop}
        />,
      );
      act(() => q(el, "[data-testid=port-inspect]")!.click());
      expect(q(el, "[data-testid=port-stop]"), String(processId)).toBeNull();
      expect(q(el, "[data-testid=port-stop-unknown]"), String(processId)).not.toBeNull();
      act(() => root?.unmount());
      root = null;
      host?.remove();
    }
    expect(onStop).not.toHaveBeenCalled();
  });

  it("lets a pending confirmation lapse when the port's owner changes", () => {
    const onStop = vi.fn();
    const props = { onOpen: vi.fn(), onCopy: vi.fn(), onStop };
    const el = render(<PortsList ports={[port(3000, { processId: "100" })]} {...props} />);
    act(() => q(el, "[data-testid=port-inspect]")!.click());
    act(() => q(el, "[data-testid=port-stop]")!.click());
    expect(q(el, "[data-testid=port-stop-confirm]")).not.toBeNull();
    act(() => root!.render(<PortsList ports={[port(3000, { processId: "200" })]} {...props} />));
    expect(q(el, "[data-testid=port-stop-confirm]")).toBeNull();
    expect(q(el, "[data-testid=port-detail-pid]")!.textContent).toBe("200");
    expect(onStop).not.toHaveBeenCalled();
  });

  it("does not offer Stop without a handler", () => {
    const el = render(<PortsList ports={[port(3000, { processId: "100" })]} onOpen={vi.fn()} onCopy={vi.fn()} />);
    act(() => q(el, "[data-testid=port-inspect]")!.click());
    expect(q(el, "[data-testid=port-stop]")).toBeNull();
    expect(q(el, "[data-testid=port-stop-unknown]")).toBeNull();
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
