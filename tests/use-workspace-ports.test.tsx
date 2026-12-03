// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ExecutionEnvironment } from "../src/env/execution";
import type { installPortGateway } from "../src/gateway/install";
import type { PortDiscovery, PortDiscoveryOptions } from "../src/ports/discovery";
import { createPortRegistry, type WorkspacePort } from "../src/ports/registry";
import { connectOf, useWorkspacePorts, type WorkspacePortsControl } from "../src/ui/use-workspace-ports";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function fakeDiscovery(options: PortDiscoveryOptions, ports: WorkspacePort[]) {
  const registry = createPortRegistry(options.workspaceId);
  const discovery = {
    workspaceId: options.workspaceId,
    registry,
    ports: () => ports,
    subscribe: () => () => undefined,
    refreshNow: vi.fn(async () => undefined),
    start: () => undefined,
    dispose: vi.fn(),
    diagnostics: () => ({}) as ReturnType<PortDiscovery["diagnostics"]>,
  } as unknown as PortDiscovery;
  return discovery;
}

const environment = { guestConnect: vi.fn() } as unknown as ExecutionEnvironment;
const ready: WorkspacePort = { id: "w:3000", workspaceId: "w", port: 3000, protocol: "http", status: "ready", detectedAt: 0 };

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe("useWorkspacePorts", () => {
  it("creates one discovery per machine and workspace, installs the gateway with discovery's policy, and disposes both", async () => {
    const created: Array<{ options: PortDiscoveryOptions; discovery: PortDiscovery }> = [];
    const disposeGateway = vi.fn();
    let policy: ((port: number) => boolean | Promise<boolean>) | undefined;
    const install = vi.fn(async (options: Parameters<typeof installPortGateway>[0]) => {
      policy = options.isPortAllowed;
      return { ok: true as const, gateway: { dispose: disposeGateway, answered: () => 0, failures: () => [] }, urlFor: () => "" };
    });
    const control: { current: WorkspacePortsControl | null } = { current: null };
    function Probe({ env, id }: { env: ExecutionEnvironment | null; id: string }) {
      control.current = useWorkspacePorts({
        environment: env,
        workspaceId: id,
        installGateway: install as unknown as typeof installPortGateway,
        createDiscovery: (options) => {
          const discovery = fakeDiscovery(options, [ready]);
          created.push({ options, discovery });
          return discovery;
        },
      });
      return null;
    }
    const host = document.createElement("div");
    root = createRoot(host);
    await act(async () => root!.render(<Probe env={environment} id="p1" />));
    expect(created).toHaveLength(1);
    expect(created[0]!.options.workspaceId).toBe("p1");
    expect(created[0]!.options.probe).toBeTypeOf("function");
    expect(created[0]!.options.previewUrl?.(3000)).toBe("/__preview__/port-3000/");
    expect(control.current!.gateway).toEqual({ kind: "ready" });
    expect(await policy!(3000)).toBe(true);
    expect(await policy!(4000)).toBe(false);
    expect(control.current!.urlFor(3000, "/a?b=1")).toBe("/__preview__/port-3000/a?b=1");
    expect((await control.current!.resolve(3000)).kind).toBe("open");

    // A new workspace: the old discovery and gateway go.
    await act(async () => root!.render(<Probe env={environment} id="p2" />));
    expect(created).toHaveLength(2);
    expect(created[0]!.discovery.dispose).toHaveBeenCalled();
    expect(disposeGateway).toHaveBeenCalled();

    // No machine: nothing listed, nothing resolves open.
    await act(async () => root!.render(<Probe env={null} id="p2" />));
    expect(control.current!.discovery).toBeNull();
    expect(control.current!.gateway).toEqual({ kind: "idle" });
    expect((await control.current!.resolve(3000)).kind).toBe("closed");
  });

  it("reports a gateway that could not be installed", async () => {
    const control: { current: WorkspacePortsControl | null } = { current: null };
    function Probe() {
      control.current = useWorkspacePorts({
        environment,
        workspaceId: "w",
        installGateway: (async () => ({ ok: false as const, message: "no service worker" })) as unknown as typeof installPortGateway,
        createDiscovery: (options) => fakeDiscovery(options, []),
      });
      return null;
    }
    root = createRoot(document.createElement("div"));
    await act(async () => root!.render(<Probe />));
    expect(control.current!.gateway).toEqual({ kind: "failed", message: "no service worker" });
  });

  it("stops a port's process with executeArgv (SIGTERM, argv) and re-polls discovery", async () => {
    const executeArgv = vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 }));
    const env = { guestConnect: vi.fn(), executeArgv } as unknown as ExecutionEnvironment;
    let discovery: PortDiscovery | null = null;
    const control: { current: WorkspacePortsControl | null } = { current: null };
    function Probe({ e }: { e: ExecutionEnvironment | null }) {
      control.current = useWorkspacePorts({
        environment: e,
        workspaceId: "w",
        installGateway: (async () => ({ ok: false as const, message: "n/a" })) as unknown as typeof installPortGateway,
        createDiscovery: (options) => {
          discovery = fakeDiscovery(options, [{ ...ready, processId: "4242" }]);
          return discovery;
        },
      });
      return null;
    }
    root = createRoot(document.createElement("div"));
    await act(async () => root!.render(<Probe e={env} />));
    expect(await control.current!.stop(3000, "4242")).toEqual({ ok: true, port: 3000, pid: 4242 });
    expect(executeArgv).toHaveBeenCalledWith("kill", ["-TERM", "4242"], expect.objectContaining({ timeoutMs: 5000 }));
    expect(discovery!.refreshNow).toHaveBeenCalled();

    await act(async () => root!.render(<Probe e={null} />));
    expect((await control.current!.stop(3000, "4242")).ok).toBe(false);
    expect(executeArgv).toHaveBeenCalledOnce();
  });

  it("finds no connect on an environment without guestConnect", () => {
    expect(connectOf(null)).toBeNull();
    expect(connectOf({} as ExecutionEnvironment)).toBeNull();
    expect(connectOf(environment)).toBeTypeOf("function");
  });
});
