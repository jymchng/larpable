// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { usePorts } from "../../src/ports/react";
import { createPortRegistry, type PortRegistry, type WorkspacePort } from "../../src/ports/registry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

type Source = Pick<PortRegistry, "ports" | "subscribe">;

function render(source: Source | null, seen: Array<readonly WorkspacePort[]>): (next: Source | null) => void {
  function Probe({ from }: { from: Source | null }) {
    const ports = usePorts(from);
    seen.push(ports);
    return <ul>{ports.map((port) => <li key={port.id}>{`${port.port} ${port.status}`}</li>)}</ul>;
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<Probe from={source} />));
  return (next) => act(() => root?.render(<Probe from={next} />));
}

const observe = (registry: PortRegistry, ports: number[], now: number, status: "ready" | "starting" = "ready") =>
  registry.apply(
    { workspaceId: "ws", ports: ports.map((port) => ({ port, protocol: "unknown", status })) },
    now,
  );

describe("usePorts", () => {
  it("renders ports and updates on lifecycle events only", () => {
    const registry = createPortRegistry("ws");
    observe(registry, [3000], 0, "starting");
    const seen: Array<readonly WorkspacePort[]> = [];
    render(registry, seen);
    expect(container?.textContent).toBe("3000 starting");

    act(() => {
      observe(registry, [3000], 1, "ready");
    });
    expect(container?.textContent).toBe("3000 ready");
    const afterReady = seen.at(-1);
    const renders = seen.length;

    // A poll that changes nothing but lastCheckedAt does not re-render.
    act(() => {
      observe(registry, [3000], 2, "ready");
    });
    expect(seen.length).toBe(renders);
    expect(seen.at(-1)).toBe(afterReady);
  });

  it("returns a stable empty array without a source and follows a new source", () => {
    const seen: Array<readonly WorkspacePort[]> = [];
    const rerender = render(null, seen);
    expect(seen[0]).toEqual([]);
    rerender(null);
    expect(seen[1]).toBe(seen[0]);

    const registry = createPortRegistry("ws");
    observe(registry, [5173], 0);
    rerender(registry);
    expect(container?.textContent).toBe("5173 ready");
  });

  it("catches an event fired between render and subscription", () => {
    const registry = createPortRegistry("ws");
    let first = true;
    const source: Source = {
      ports: () => registry.ports(),
      subscribe: (listener) => {
        if (first) {
          first = false;
          // Simulate a change landing after the render read but before subscribe.
          observe(registry, [8080], 0);
        }
        return registry.subscribe(listener);
      },
    };
    render(source, []);
    expect(container?.textContent).toBe("8080 ready");
  });
});
