// @vitest-environment jsdom
/**
 * The cold-start race: the app publishes the machine while it is still booting, and the projects
 * hook starts restoring the session (writing `/workspace/package.json` and friends) at once.
 *
 * Before `src/env/ready.ts` the first write threw `NotReadyError` — "Cannot write
 * /workspace/package.json while the environment is "booting": the guest must be ready first." —
 * and the sentence was printed under the projects list on every cold start. These tests pin the
 * fix: a write requested during boot waits and lands once the guest is ready, a failed boot is
 * left to the boot-failure UI (no projects error), and a machine that is not booting at all still
 * fails at once, because `NotReadyError` remains the answer to a programming error.
 */

import { useEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { NotReadyError } from "../src/env/environment-errors";
import { FakeEnvironment } from "../src/env/fake-environment";
import { WorkspaceBridge } from "../src/env/fs-bridge";
import { whenReady } from "../src/env/ready";
import type { EnvironmentSnapshot, EnvironmentStatus } from "../src/env/status";
import { MemoryProjectStore } from "../src/projects/store";
import { useProjects, type ProjectsControl } from "../src/ui/use-projects";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

interface Gated {
  environment: FakeEnvironment;
  /** The inner, already-booted fake: what the guest will hold once the gate opens. */
  inner: FakeEnvironment;
  set: (status: EnvironmentStatus) => void;
}

/**
 * A booted fake behind a status gate: it *reports* `booting` until the test says otherwise, so
 * the code under test sees exactly what the app sees during a cold start. File operations go to
 * the inner fake, which throws `NotReadyError` on its own if it is reached too early — the gate
 * is enforced by the wrapper's status, which is what the bridge consults.
 */
async function gated(initial: EnvironmentStatus = "booting"): Promise<Gated> {
  const inner = new FakeEnvironment();
  await inner.initialize();
  let status = initial;
  const listeners = new Set<(snapshot: EnvironmentSnapshot) => void>();
  const snapshot = (): EnvironmentSnapshot => ({ ...inner.snapshot(), status });
  const guard = (name: string): void => {
    if (status !== "ready") throw new NotReadyError(status, `${name} (reached the guest too early)`);
  };
  const overrides: Record<string, unknown> = {
    status: () => status,
    snapshot,
    onStatus: (listener: (s: EnvironmentSnapshot) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const proxy = new Proxy(inner, {
    get(target, prop) {
      if (typeof prop === "string" && prop in overrides) return overrides[prop];
      const value: unknown = Reflect.get(target, prop);
      if (typeof value !== "function") return value;
      const method = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        if (typeof prop === "string" && /File|Directory|list/.test(prop)) guard(prop);
        return method.apply(target, args);
      };
    },
  });
  return {
    environment: proxy,
    inner,
    set: (next) => {
      status = next;
      for (const listener of [...listeners]) listener(snapshot());
    },
  };
}

async function tick(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("whenReady", () => {
  it("resolves at once for a ready machine", async () => {
    const { environment } = await gated("ready");
    await expect(whenReady(environment, "write x")).resolves.toBeUndefined();
  });

  it("rejects at once for a machine that is not booting", async () => {
    for (const status of ["idle", "error", "stopped"] as const) {
      const { environment } = await gated(status);
      await expect(whenReady(environment, "write x")).rejects.toBeInstanceOf(NotReadyError);
    }
  });

  it("waits out a boot and resolves on ready", async () => {
    const { environment, set } = await gated("initializing");
    let done = false;
    const waiting = whenReady(environment, "write x").then(() => {
      done = true;
    });
    set("booting");
    await tick();
    expect(done).toBe(false);
    set("ready");
    await waiting;
    expect(done).toBe(true);
  });

  it("rejects with NotReadyError when the boot fails or the timeout passes", async () => {
    const failing = await gated();
    const failed = whenReady(failing.environment, "write x");
    failing.set("error");
    await expect(failed).rejects.toMatchObject({ code: "not-ready", status: "error" });

    const slow = await gated();
    await expect(whenReady(slow.environment, "write x", 10)).rejects.toMatchObject({
      code: "not-ready",
      status: "booting",
    });
  });
});

describe("WorkspaceBridge during boot", () => {
  it("completes a write requested mid-boot once the guest is ready", async () => {
    const { environment, inner, set } = await gated();
    const bridge = new WorkspaceBridge(environment);

    const write = bridge.write("package.json", '{"name":"my-site"}');
    await tick();
    // Nothing reached the guest yet, and nothing threw.
    await expect(inner.readFile("/workspace/package.json")).rejects.toThrow();

    set("ready");
    await write;
    expect(new TextDecoder().decode(await inner.readFile("/workspace/package.json"))).toBe(
      '{"name":"my-site"}',
    );
  });

  it("still fails at once on a machine nobody is booting", async () => {
    const { environment } = await gated("stopped");
    const bridge = new WorkspaceBridge(environment);
    await expect(bridge.write("package.json", "{}")).rejects.toBeInstanceOf(NotReadyError);
  });
});

describe("useProjects on a machine that is still booting", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    root?.unmount();
    container?.remove();
    root = null;
    container = null;
  });

  function render(environment: FakeEnvironment): () => ProjectsControl {
    let latest: ProjectsControl | null = null;
    const store = new MemoryProjectStore();
    const openStore = async () => ({ store, persistent: false });
    function Probe(): null {
      const control = useProjects({ environment, openStore, autosaveMs: 0, pollMs: 0 });
      useEffect(() => {
        latest = control;
      });
      latest = control;
      return null;
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    flushSync(() => root?.render(<Probe />));
    return () => latest as ProjectsControl;
  }

  it("restores the session after ready, with no projects error on the way", async () => {
    const { environment, inner, set } = await gated();
    const current = render(environment);

    await tick(30);
    expect(current().error).toBeNull();
    expect(current().state.active).toBeNull();

    set("ready");
    await tick(30);
    expect(current().error).toBeNull();
    expect(current().state.active).not.toBeNull();
    // The starter was written into the guest — including the package.json that used to fail.
    expect(new TextDecoder().decode(await inner.readFile("/workspace/package.json"))).toContain("{");
  });

  it("leaves a failed boot to the boot-failure UI instead of printing NotReadyError", async () => {
    const { environment, set } = await gated();
    const current = render(environment);

    await tick(30);
    set("error");
    await tick(30);
    expect(current().error).toBeNull();
  });
});
