// @vitest-environment jsdom
/** The workspace React bindings: context, event subscription and the reconciliation timer. */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceError } from "@/workspace/errors";
import { useReconciliation, useWorkspaceEvents, useWorkspaceService, WorkspaceServiceContext, type ReconciliationControl } from "@/workspace/react";
import type { WorkspaceEvent, WorkspaceService } from "@/workspace/types";

import { createMemoryWorkspace, type MemoryWorkspace } from "./memory-service";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.useRealTimers();
});

describe("context and events", () => {
  it("provides the service and delivers events to the latest listener", async () => {
    const service = createMemoryWorkspace({ "a.txt": "a" });
    const seen: string[] = [];
    let provided: WorkspaceService | null = null;
    function Probe({ label }: { label: string }): null {
      provided = useWorkspaceService();
      useWorkspaceEvents((event: WorkspaceEvent) => seen.push(`${label}:${event.type}`));
      return null;
    }
    const render = (label: string) =>
      act(() => {
        root!.render(
          <WorkspaceServiceContext.Provider value={service}>
            <Probe label={label} />
          </WorkspaceServiceContext.Provider>,
        );
      });
    render("first");
    expect(provided).toBe(service);
    render("second");
    await act(async () => {
      await service.createFile("b.txt");
    });
    expect(seen).toEqual(["second:file.created"]);
  });

  it("works without a provider and with an explicit service", async () => {
    const service = createMemoryWorkspace();
    const seen: string[] = [];
    let provided: WorkspaceService | null | undefined;
    function Probe({ explicit }: { explicit: WorkspaceService | null }): null {
      provided = useWorkspaceService();
      useWorkspaceEvents((event) => seen.push(event.type), explicit);
      return null;
    }
    act(() => root!.render(<Probe explicit={null} />));
    expect(provided).toBeNull();
    act(() => root!.render(<Probe explicit={service} />));
    await act(async () => {
      await service.createDirectory("d");
    });
    expect(seen).toEqual(["directory.created"]);
  });
});

describe("useReconciliation", () => {
  let control: ReconciliationControl | null = null;
  function Probe({ service, intervalMs, enabled }: { service: WorkspaceService | null; intervalMs?: number; enabled?: boolean }): null {
    control = useReconciliation(service, { ...(intervalMs === undefined ? {} : { intervalMs }), ...(enabled === undefined ? {} : { enabled }) });
    return null;
  }

  function spy(service: MemoryWorkspace) {
    const calls: (AbortSignal | undefined)[] = [];
    const original = service.reconcile.bind(service);
    service.reconcile = async (options) => {
      calls.push(options?.signal);
      await original(options);
    };
    return calls;
  }

  it("reconciles on the interval while visible and ready, and on becoming visible", async () => {
    vi.useFakeTimers();
    const service = createMemoryWorkspace();
    const calls = spy(service);
    act(() => root!.render(<Probe service={service} intervalMs={1_000} />));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(calls).toHaveLength(2);

    visibility = "hidden";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(calls).toHaveLength(2);

    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(calls).toHaveLength(3);

    service.setAvailable(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(calls).toHaveLength(3);
  });

  it("does nothing when disabled, without a service, or with no interval", async () => {
    vi.useFakeTimers();
    const service = createMemoryWorkspace();
    const calls = spy(service);
    act(() => root!.render(<Probe service={service} enabled={false} intervalMs={10} />));
    act(() => root!.render(<Probe service={null} intervalMs={10} />));
    act(() => root!.render(<Probe service={service} intervalMs={0} />));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(calls).toHaveLength(0);
    await act(async () => {
      await control!.reconcileNow();
    });
    expect(calls).toHaveLength(1);
  });

  it("records real failures, ignores cancellation, and aborts on unmount", async () => {
    const service = createMemoryWorkspace();
    let failure: Error | null = new WorkspaceError("IO_ERROR", "listing failed");
    const signals: AbortSignal[] = [];
    service.reconcile = async (options) => {
      if (options?.signal) signals.push(options.signal);
      if (failure) throw failure;
    };
    act(() => root!.render(<Probe service={service} intervalMs={0} />));
    await act(async () => {
      await control!.reconcileNow();
    });
    expect(control!.lastError).toMatchObject({ code: "IO_ERROR" });
    failure = new WorkspaceError("CANCELLED");
    await act(async () => {
      await control!.reconcileNow();
    });
    expect(control!.lastError).toMatchObject({ code: "IO_ERROR" });
    failure = null;
    await act(async () => {
      await control!.reconcileNow();
    });
    expect(control!.lastError).toBeNull();
    act(() => root!.unmount());
    root = null;
    expect(signals.at(-1)?.aborted).toBe(true);
  });
});
