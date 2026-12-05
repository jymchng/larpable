/**
 * `device_location` (user goal: the agent can get the device's location by asking for permission).
 *
 * The point of these tests is not "a number came back". It is the four things that make this tool
 * safe to hand a model:
 *
 * 1. **A refusal is an answer, not a failure to work around.** `denied` must read as the user's
 *    decision and must *not* invite a retry, because a model that retries a permanently denied
 *    permission burns the turn and nags the user.
 * 2. **Only `timeout` invites a retry**, and once. The four other failures each say something
 *    different about what to do next; collapsing them is the defect this file exists to prevent.
 * 3. **The coordinates are rounded by default**, and the rounding happens *in the tool* so a second
 *    port implementation cannot widen it. `precision: "exact"` is the only way to get the raw fix,
 *    and it is visible in the call the user can read.
 * 4. **No port means the tool is not offered at all**, so the model is never told it can ask a user
 *    who is not there.
 */

import { describe, expect, it } from "vitest";

import { describeFix, deviceLocationTool } from "../src/agent/tools/device-location";
import { toolsFor } from "../src/agent/tools";
import { ProcessRegistry } from "../src/agent/tools/processes";
import type { DeviceFix, DeviceLocationPort } from "../src/agent/tools/types";
import { FakeEnvironment } from "../src/env/fake-environment";

function port(answer: DeviceFix | ((options: { precision: string; timeoutMs: number }) => DeviceFix)): DeviceLocationPort & {
  calls: { precision: string; timeoutMs: number }[];
} {
  const calls: { precision: string; timeoutMs: number }[] = [];
  return {
    calls,
    async currentPosition(options) {
      calls.push({ precision: options.precision, timeoutMs: options.timeoutMs });
      return typeof answer === "function" ? answer(options) : answer;
    },
  };
}

function context(deviceLocation: DeviceLocationPort | null): Parameters<typeof deviceLocationTool.run>[1] {
  return {
    environment: new FakeEnvironment(),
    root: "/workspace",
    build: null,
    netlify: null,
    preview: null,
    browser: null,
    deviceLocation,
    processes: new ProcessRegistry(),
  };
}

const EXACT_FIX: DeviceFix = {
  ok: true,
  latitude: 51.50735, // London, to 5 dp — precise enough to identify a street
  longitude: -0.12776,
  accuracyMetres: 12,
  precision: "exact",
  timestamp: 1_700_000_000_000,
};

describe("device_location: what the model is told", () => {
  it("rounds a coarse fix to about a kilometre, and says that it did", async () => {
    const fix: DeviceFix = { ...EXACT_FIX, precision: "coarse" };
    const result = await deviceLocationTool.run({}, context(port(fix)));

    expect(result.ok).toBe(true);
    // 2 dp: 51.51 / -0.13 — the town, not the building.
    expect(result.data).toMatchObject({ latitude: 51.51, longitude: -0.13 });
    // The model is told why the numbers look blunt, so it does not report "the user is at 51.51".
    expect(result.content).toContain("rounded to roughly a kilometre");
  });

  it("returns the device's own coordinates when the model asks for exact, and says so in the call", async () => {
    const p = port(EXACT_FIX);
    const result = await deviceLocationTool.run({ precision: "exact" }, context(p));

    expect(p.calls).toEqual([{ precision: "exact", timeoutMs: 15_000 }]);
    expect(result.data).toMatchObject({ latitude: 51.50735, longitude: -0.12776 });
    // Nothing in the answer claims the numbers were blurred.
    expect(result.content).not.toContain("rounded to roughly a kilometre");
  });

  it("rounds accuracy as well, so a precise metre count cannot undo the snapped coordinates", async () => {
    const fix: DeviceFix = { ...EXACT_FIX, precision: "coarse", accuracyMetres: 12 };
    const result = await deviceLocationTool.run({}, context(port(fix)));
    // 12 m rounds to the nearest 100 — it would be absurd to say "accurate to 12 m" about a
    // coordinate that has been moved by up to a kilometre.
    expect(result.data).toMatchObject({ accuracyMetres: 100 });
  });

  it("treats a refusal as the user's decision, and does not invite a retry", async () => {
    const result = await deviceLocationTool.run({}, context(port({ ok: false, reason: "denied" })));

    expect(result.ok).toBe(false);
    expect(result.content).toContain("refused");
    expect(result.content).toMatch(/not an error/i);
    expect(result.content).toMatch(/do not ask again/i);
    // The single most important absence: nothing here tells the model to try again.
    expect(result.content).not.toMatch(/call this tool again/i);
  });

  it("says a timeout is the one failure worth retrying, and only once", async () => {
    const result = await deviceLocationTool.run({}, context(port({ ok: false, reason: "timeout" })));
    expect(result.ok).toBe(false);
    expect(result.content).toMatch(/one more try/i);
    expect(result.content).toMatch(/do not retry more than once/i);
  });

  it("gives each unrecoverable failure its own next step, rather than one generic message", async () => {
    const reasons = ["unavailable", "unsupported", "not-permitted-here"] as const;
    const texts = await Promise.all(
      reasons.map(async (reason) => (await deviceLocationTool.run({}, context(port({ ok: false, reason })))).content),
    );
    // All different: a shared "could not get location" is exactly the collapse that makes a model
    // loop on a permission it can never get.
    expect(new Set(texts).size).toBe(reasons.length);
    // And none of them invites another attempt.
    for (const text of texts) expect(text).not.toMatch(/call this tool again/i);
  });

  it("refuses without prompting when the run has no location port", async () => {
    const result = await deviceLocationTool.run({}, context(null));
    expect(result.ok).toBe(false);
    expect(result.content).toContain("nothing was asked of the user");
  });

  it("honours a cancelled turn before asking the device", async () => {
    const p = port(EXACT_FIX);
    const controller = new AbortController();
    controller.abort();
    const result = await deviceLocationTool.run({}, { ...context(p), signal: controller.signal });
    expect(result.ok).toBe(false);
    // The device was never asked — a cancelled turn must not raise a permission dialog.
    expect(p.calls).toEqual([]);
  });

  it("clamps a caller's timeout so a model cannot hold the turn open indefinitely", async () => {
    const p = port(EXACT_FIX);
    await deviceLocationTool.run({ timeoutMs: 10_000_000 }, context(p));
    expect(p.calls[0]?.timeoutMs).toBe(60_000);
  });

  it("falls back to the default timeout for a nonsense value", async () => {
    for (const bad of [-1, 0, Number.NaN, "soon", null]) {
      const p = port(EXACT_FIX);
      await deviceLocationTool.run({ timeoutMs: bad }, context(p));
      expect(p.calls[0]?.timeoutMs, `timeoutMs=${String(bad)}`).toBe(15_000);
    }
  });

  it("is not marked read-only, because it prompts the user", () => {
    // `readOnly` is what the loop treats as "nothing happened". A permission dialog happened.
    expect(deviceLocationTool.definition.readOnly).toBe(false);
  });
});

describe("device_location is offered only when it can be answered", () => {
  it("is absent from the tool list when there is no location port", () => {
    const names = toolsFor({
      environment: new FakeEnvironment(),
      root: "/workspace",
      build: null,
      netlify: null,
      preview: null,
      browser: null,
      processes: new ProcessRegistry(),
    }).map((tool) => tool.definition.name);

    expect(names).not.toContain("device_location");
  });

  it("is present when a port exists", () => {
    const names = toolsFor({
      environment: new FakeEnvironment(),
      root: "/workspace",
      build: null,
      netlify: null,
      preview: null,
      browser: null,
      deviceLocation: port(EXACT_FIX),
      processes: new ProcessRegistry(),
    }).map((tool) => tool.definition.name);

    expect(names).toContain("device_location");
  });
});

describe("describeFix", () => {
  it("renders an exact fix with its accuracy and timestamp", () => {
    const text = describeFix(EXACT_FIX);
    expect(text).toContain("Latitude: 51.50735");
    expect(text).toContain("Accurate to about 12 m");
    expect(text).toContain(new Date(EXACT_FIX.timestamp!).toISOString());
  });

  it("omits accuracy rather than printing null, and never prints 0 m", () => {
    const text = describeFix({ ...EXACT_FIX, accuracyMetres: null });
    expect(text).not.toContain("Accurate");
    expect(text).not.toContain("0 m");
  });
});
