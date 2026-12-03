// @vitest-environment jsdom
/**
 * When a runtime went away (PRD 08 §10).
 *
 * These tests exist because the failure they prevent is silent: a long build that stays green after
 * the machine died, or — the other way — a boot that marks the previous session's finished work as
 * "lost". Both are wrong "when" bugs, and neither is visible in a sync test of the registry.
 */

import { describe, expect, it } from "vitest";

import { runtimeDownReason } from "../src/ui/runtime-transition";

describe("runtimeDownReason", () => {
  it("reports a machine that was ready and is no longer", () => {
    expect(runtimeDownReason("ready", "stopped")).toBe("stopped");
    expect(runtimeDownReason("ready", "error")).toBe("lost");
    expect(runtimeDownReason("ready", "initializing")).toBe("lost");
  });

  it("does not fire on a machine that was never ready", () => {
    // First mount is `idle`; a boot in progress has never had a process to lose. Reconciling here
    // would mark a previous session's finished work as lost.
    expect(runtimeDownReason("idle", "booting")).toBeNull();
    expect(runtimeDownReason("initializing", "error")).toBeNull();
    expect(runtimeDownReason("idle", "ready")).toBeNull();
  });

  it("does not fire while the machine stays ready", () => {
    // The common case: hundreds of renders while a build runs. Firing on any of them would relabel
    // processes that are still perfectly alive.
    expect(runtimeDownReason("ready", "ready")).toBeNull();
  });

  it("does not fire while the machine stays down", () => {
    // Otherwise a single outage would reconcile on every render of it.
    expect(runtimeDownReason("error", "error")).toBeNull();
    expect(runtimeDownReason("stopped", "error")).toBeNull();
  });

  it("treats only an explicit stop as a stop", () => {
    // "Lost" is the honest word for anything we did not ask for; narrowing it to a shutdown would
    // make an unexpected crash look deliberate.
    expect(runtimeDownReason("ready", "stopped")).toBe("stopped");
    for (const status of ["error", "idle", "booting", "initializing"] as const) {
      expect(runtimeDownReason("ready", status)).toBe("lost");
    }
  });

  it("reports a second outage after a reconnect, not just the first", () => {
    // A machine that comes back and dies again must reconcile again; a latch that only fires once
    // would leave the second outage's processes claiming to run.
    expect(runtimeDownReason("ready", "error")).toBe("lost");
    expect(runtimeDownReason("error", "ready")).toBeNull();
    expect(runtimeDownReason("ready", "error")).toBe("lost");
  });
});

// ---------------------------------------------------------------------------
// The hook, against a real React root.
//
// The pure function above is easy; the hook is where the `when` actually lives, and its bug mode is
// "never fires" — an effect that does not run leaves the registry claiming dead processes are alive,
// and nothing throws. So it is exercised through React rather than trusted.
// ---------------------------------------------------------------------------

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { EnvironmentStatus } from "../src/env/status";
import { useRuntimeDownReason } from "../src/ui/runtime-transition";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mountHook(status: EnvironmentStatus): {
  seen: (RuntimeDownReason | null)[];
  update: (next: EnvironmentStatus) => Promise<void>;
  unmount: () => void;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const seen: (RuntimeDownReason | null)[] = [];
  let root: Root | null = null;

  function Probe({ value }: { value: EnvironmentStatus }) {
    const reason = useRuntimeDownReason(value);
    // Recording during render is the simplest way to see every value the hook produced, including
    // the `null`s that prove it did *not* fire.
    seen.push(reason);
    return null;
  }

  act(() => {
    root = createRoot(container);
    root.render(<Probe value={status} />);
  });

  return {
    seen,
    update: async (next) => {
      await act(async () => {
        root!.render(<Probe value={next} />);
      });
    },
    unmount: () => {
      act(() => root?.unmount());
      container.remove();
    },
  };
}

describe("useRuntimeDownReason", () => {
  it("reports the outage once, when the machine goes down", async () => {
    const probe = mountHook("ready");
    expect(probe.seen.filter((value) => value !== null)).toEqual([]);

    await probe.update("error");
    expect(probe.seen.at(-1)).toBe("lost");
    probe.unmount();
  });

  it("does not report anything for a boot that was never ready", async () => {
    // The common false positive: a page load starts at `idle`, and reconciling there would relabel
    // finished work from a previous session as lost.
    const probe = mountHook("idle");
    await probe.update("booting");
    await probe.update("initializing");
    expect(probe.seen.filter((value) => value !== null)).toEqual([]);
    probe.unmount();
  });

  it("clears the reason once the machine is back, so a second outage is reported too", async () => {
    const probe = mountHook("ready");
    await probe.update("error");
    expect(probe.seen.at(-1)).toBe("lost");

    await probe.update("ready");
    expect(probe.seen.at(-1)).toBeNull();

    await probe.update("stopped");
    expect(probe.seen.at(-1)).toBe("stopped");
    probe.unmount();
  });

  it("fires for a page that booted from idle and later lost the machine", async () => {
    // The most common real path, and the one a naive latch gets wrong: the page loads at `idle`,
    // the guest boots to `ready`, the user's build runs, and then the machine dies. If the "was it
    // ready" flag is not updated on the way *up*, this outage is silent.
    const probe = mountHook("idle");
    await probe.update("booting");
    await probe.update("ready");
    expect(probe.seen.filter((value) => value !== null)).toEqual([]);

    await probe.update("error");
    expect(probe.seen.at(-1)).toBe("lost");
    probe.unmount();
  });

  it("distinguishes a deliberate shutdown from a lost connection", async () => {
    const probe = mountHook("ready");
    await probe.update("stopped");
    expect(probe.seen.at(-1)).toBe("stopped");
    probe.unmount();
  });
});
