import { describe, expect, it, vi } from "vitest";

import {
  createPortRegistry,
  emptyPortState,
  markPortsUnavailable,
  portId,
  reconcilePorts,
  type ObservedPort,
  type PortRegistryState,
} from "../../src/ports/registry";

const WS = "ws-1";

function seen(port: number, extra: Partial<ObservedPort> = {}): ObservedPort {
  return { port, protocol: "unknown", status: "ready", ...extra };
}

function step(
  state: PortRegistryState,
  ports: ObservedPort[],
  now: number,
  graceMs = 5_000,
) {
  return reconcilePorts(state, { workspaceId: WS, ports }, now, { graceMs });
}

describe("reconcilePorts", () => {
  it("opens new ports with PRD §4.3 fields", () => {
    const { state, events } = step(
      emptyPortState(WS),
      [seen(5173, { processId: "7", command: "vite", instance: "11" }), seen(3000)],
      100,
    );
    expect(state.ports.map((port) => port.port)).toEqual([3000, 5173]);
    expect(state.ports[1]).toEqual({
      id: portId(WS, 5173),
      workspaceId: WS,
      port: 5173,
      protocol: "unknown",
      status: "ready",
      processId: "7",
      command: "vite",
      detectedAt: 100,
      lastCheckedAt: 100,
    });
    expect(events.map((event) => [event.type, event.port.port])).toEqual([
      ["port.opened", 5173],
      ["port.opened", 3000],
    ]);
  });

  it("emits nothing when only the check time moved", () => {
    const first = step(emptyPortState(WS), [seen(3000, { processId: "1", instance: "a" })], 0);
    const second = step(first.state, [seen(3000, { processId: "1", instance: "a" })], 3_000);
    expect(second.events).toEqual([]);
    expect(second.state.ports[0]).toMatchObject({ detectedAt: 0, lastCheckedAt: 3_000 });
  });

  it("reports a status/protocol/command change as port.updated and keeps detectedAt", () => {
    const first = step(emptyPortState(WS), [seen(3000, { status: "starting" })], 0);
    const second = step(
      first.state,
      [seen(3000, { status: "ready", protocol: "http", previewUrl: "/p/3000/" })],
      10,
    );
    expect(second.events).toHaveLength(1);
    expect(second.events[0]).toMatchObject({
      type: "port.updated",
      previous: { status: "starting" },
      port: { status: "ready", protocol: "http", previewUrl: "/p/3000/", detectedAt: 0 },
    });
  });

  it("keeps a known pid/command when an observation lacks them", () => {
    const first = step(emptyPortState(WS), [seen(3000, { processId: "1", command: "node" })], 0);
    const second = step(first.state, [seen(3000)], 10);
    expect(second.events).toEqual([]);
    expect(second.state.ports[0]).toMatchObject({ processId: "1", command: "node" });
  });

  it("detects port reuse by another process", () => {
    const first = step(emptyPortState(WS), [seen(3000, { processId: "1", command: "node" })], 0);
    const second = step(first.state, [seen(3000, { processId: "2", command: "bun" })], 10);
    expect(second.events).toEqual([
      expect.objectContaining({
        type: "port.changed",
        reason: "process",
        previous: expect.objectContaining({ processId: "1" }),
        port: expect.objectContaining({ processId: "2", command: "bun", detectedAt: 10 }),
      }),
    ]);
  });

  it("detects a restart from the socket instance when no pid is known", () => {
    const first = step(emptyPortState(WS), [seen(3000, { instance: "a" })], 0);
    const second = step(first.state, [seen(3000, { instance: "b" })], 10);
    expect(second.events[0]).toMatchObject({ type: "port.changed", reason: "socket" });
    // An observation without an instance keeps the last one.
    const third = step(second.state, [seen(3000)], 20);
    expect(third.events).toEqual([]);
    expect(third.state.instances[3000]).toBe("b");
  });

  it("marks a vanished port unavailable, then closes it after the grace period", () => {
    const first = step(emptyPortState(WS), [seen(3000, { instance: "a" })], 0);
    const gone = step(first.state, [], 1_000);
    expect(gone.state.ports[0]).toMatchObject({ status: "unavailable", lastCheckedAt: 1_000 });
    expect(gone.events.map((event) => event.type)).toEqual(["port.updated"]);

    const still = step(gone.state, [], 3_000);
    expect(still.events).toEqual([]);
    expect(still.state.missingSince[3000]).toBe(1_000);

    const closed = step(still.state, [], 6_000);
    expect(closed.state.ports).toEqual([]);
    expect(closed.events).toEqual([
      expect.objectContaining({ type: "port.closed", port: expect.objectContaining({ port: 3000 }) }),
    ]);
  });

  it("closes immediately with a zero grace period", () => {
    const first = step(emptyPortState(WS), [seen(3000)], 0);
    expect(step(first.state, [], 1, 0).events[0]?.type).toBe("port.closed");
  });

  it("turns a quick watcher restart into port.changed, not close/open", () => {
    const first = step(emptyPortState(WS), [seen(3000, { processId: "1", instance: "a" })], 0);
    const gone = step(first.state, [], 1_000);
    const back = step(gone.state, [seen(3000, { processId: "2", instance: "b" })], 2_000);
    expect(back.events.map((event) => event.type)).toEqual(["port.changed"]);
    expect(back.state.missingSince).toEqual({});
    expect(back.state.ports[0]).toMatchObject({ status: "ready", detectedAt: 2_000 });
  });

  it("refuses an observation from another workspace", () => {
    expect(() =>
      reconcilePorts(emptyPortState(WS), { workspaceId: "other", ports: [] }, 0),
    ).toThrow(/other/);
  });

  it("deduplicates an observation listing a port twice (last wins)", () => {
    const { state } = step(emptyPortState(WS), [seen(3000), seen(3000, { protocol: "http" })], 0);
    expect(state.ports).toHaveLength(1);
    expect(state.ports[0]?.protocol).toBe("http");
  });
});

describe("markPortsUnavailable", () => {
  it("keeps records, marks them unavailable once", () => {
    const first = step(emptyPortState(WS), [seen(3000), seen(5173)], 0);
    const down = markPortsUnavailable(first.state, 10);
    expect(down.state.ports.every((port) => port.status === "unavailable")).toBe(true);
    expect(down.events).toHaveLength(2);
    const again = markPortsUnavailable(down.state, 20);
    expect(again.events).toEqual([]);
    expect(again.state).toBe(down.state);
  });

  it("reconnection reconciles back to ready", () => {
    const first = step(emptyPortState(WS), [seen(3000, { instance: "a" })], 0);
    const down = markPortsUnavailable(first.state, 10);
    const up = step(down.state, [seen(3000, { instance: "a" })], 20);
    expect(up.events.map((event) => event.type)).toEqual(["port.updated"]);
    expect(up.state.ports[0]?.status).toBe("ready");
  });

  it("an already-unavailable missing port does not emit again", () => {
    const first = step(emptyPortState(WS), [seen(3000)], 0);
    const down = markPortsUnavailable(first.state, 10);
    const missing = step(down.state, [], 20);
    expect(missing.events).toEqual([]);
    expect(missing.state.ports[0]?.status).toBe("unavailable");
  });
});

describe("createPortRegistry", () => {
  it("notifies subscribers only for changes and supports unsubscribe", () => {
    const registry = createPortRegistry(WS, { graceMs: 0 });
    const listener = vi.fn();
    const unsubscribe = registry.subscribe(listener);

    registry.apply({ workspaceId: WS, ports: [seen(3000)] }, 0);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(registry.get(3000)?.status).toBe("ready");
    expect(registry.state().workspaceId).toBe(WS);

    registry.apply({ workspaceId: WS, ports: [seen(3000)] }, 1);
    expect(listener).toHaveBeenCalledTimes(1);

    registry.markUnavailable(2);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(registry.ports()[0]?.status).toBe("unavailable");

    unsubscribe();
    const events = registry.clear(3);
    expect(events.map((event) => event.type)).toEqual(["port.closed"]);
    expect(registry.ports()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(registry.get(3000)).toBeUndefined();
  });
});
