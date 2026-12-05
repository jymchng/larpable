/**
 * The Geolocation adapter (user goal: the agent can get the device's location by asking for
 * permission).
 *
 * What is worth testing here is the *mapping*, because that is where a real browser's behaviour gets
 * translated into the decision the model makes next:
 *
 * - the three `GeolocationPositionError` codes are not interchangeable (`1` final, `2` final,
 *   `3` retryable), and a wrong mapping turns a refusal into a retry loop;
 * - `enableHighAccuracy` must follow `precision`, or an "exact" request is quietly coarse;
 * - a cancelled turn must resolve as cancelled, not hang until the device answers — the API has no
 *   abort parameter, so this is the adapter's job.
 *
 * A fake navigator is used rather than stubbing `window`, so the same code path a browser takes is
 * the one under test.
 */

import { describe, expect, it, vi } from "vitest";

import { createDeviceLocationPort } from "../src/ui/device-location-port";

interface FakeCall {
  success: (position: unknown) => void;
  failure: (error: { code: number }) => void;
  options: PositionOptions | undefined;
}

/** A navigator whose `getCurrentPosition` records its arguments and answers when told to. */
function fakeNavigator(): { navigator: Navigator; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const navigator = {
    geolocation: {
      getCurrentPosition: (
        success: (position: unknown) => void,
        failure: (error: { code: number }) => void,
        options?: PositionOptions,
      ) => {
        calls.push({ success, failure, options });
      },
    },
  } as unknown as Navigator;
  return { navigator, calls };
}

const POSITION = {
  coords: { latitude: 51.50735, longitude: -0.12776, accuracy: 12.4 },
  timestamp: 1_700_000_000_000,
};

describe("createDeviceLocationPort", () => {
  it("passes enableHighAccuracy with the precision, so exact is not quietly coarse", async () => {
    const { navigator, calls } = fakeNavigator();
    const port = createDeviceLocationPort(navigator);

    const exact = port.currentPosition({ precision: "exact", timeoutMs: 5000 });
    expect(calls[0]?.options).toMatchObject({ enableHighAccuracy: true, timeout: 5000, maximumAge: 0 });
    calls[0]!.success(POSITION);
    await exact;

    const coarse = port.currentPosition({ precision: "coarse", timeoutMs: 9000 });
    expect(calls[1]?.options).toMatchObject({ enableHighAccuracy: false, timeout: 9000 });
    calls[1]!.success(POSITION);
    await coarse;
  });

  it("rounds a coarse fix to 2 dp and leaves an exact one alone", async () => {
    const { navigator, calls } = fakeNavigator();
    const port = createDeviceLocationPort(navigator);

    const coarse = port.currentPosition({ precision: "coarse", timeoutMs: 1000 });
    calls[0]!.success(POSITION);
    expect(await coarse).toMatchObject({ latitude: 51.51, longitude: -0.13 });

    const exact = port.currentPosition({ precision: "exact", timeoutMs: 1000 });
    calls[1]!.success(POSITION);
    expect(await exact).toMatchObject({ latitude: 51.50735, longitude: -0.12776 });
  });

  it("maps each GeolocationPositionError code to its own reason, not one shared failure", async () => {
    const { navigator, calls } = fakeNavigator();
    const port = createDeviceLocationPort(navigator);
    const expected = ["denied", "unavailable", "timeout", "timeout"] as const;

    for (const [index, reason] of expected.entries()) {
      const attempt = port.currentPosition({ precision: "coarse", timeoutMs: 1000 });
      // Codes 1, 2, 3 and an undocumented 4 — the last must not be guessed at as final.
      calls[index]!.failure({ code: [1, 2, 3, 4][index]! });
      expect(await attempt).toEqual({ ok: false, reason });
    }
  });

  it("reports a missing API as unsupported in a secure context, and actionable otherwise", async () => {
    const insecure = { navigator: null as Navigator | null };
    const original = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");

    Object.defineProperty(globalThis, "isSecureContext", { value: false, configurable: true });
    expect(await createDeviceLocationPort(insecure.navigator).currentPosition({ precision: "coarse", timeoutMs: 1 })).toEqual(
      // One is "serve this over HTTPS/localhost"; the other is "this browser cannot".
      { ok: false, reason: "not-permitted-here" },
    );

    Object.defineProperty(globalThis, "isSecureContext", { value: true, configurable: true });
    expect(await createDeviceLocationPort(insecure.navigator).currentPosition({ precision: "coarse", timeoutMs: 1 })).toEqual({
      ok: false,
      reason: "unsupported",
    });

    if (original === undefined) delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
    else Object.defineProperty(globalThis, "isSecureContext", original);
  });

  it("settles as cancelled when the turn is aborted, without waiting for the device", async () => {
    const { navigator, calls } = fakeNavigator();
    const port = createDeviceLocationPort(navigator);
    const controller = new AbortController();

    const attempt = port.currentPosition({ precision: "coarse", timeoutMs: 60_000, signal: controller.signal });
    controller.abort();
    // The device has not answered and never will in this test: the promise must still settle.
    expect(await attempt).toEqual({ ok: false, reason: "caller-aborted" });

    // A late success is discarded rather than resolving a turn that is already gone.
    calls[0]!.success(POSITION);
  });

  it("does not ask the device at all when the signal is already aborted", async () => {
    const { navigator, calls } = fakeNavigator();
    const port = createDeviceLocationPort(navigator);
    const controller = new AbortController();
    controller.abort();

    expect(await port.currentPosition({ precision: "coarse", timeoutMs: 1, signal: controller.signal })).toEqual({
      ok: false,
      reason: "caller-aborted",
    });
    // No permission prompt was raised, which is the point.
    expect(calls).toHaveLength(0);
  });

  it("treats a non-positive or non-finite accuracy as unknown, never as exact", async () => {
    const { navigator, calls } = fakeNavigator();
    const port = createDeviceLocationPort(navigator);

    for (const [index, accuracy] of [0, Number.NaN].entries()) {
      const attempt = port.currentPosition({ precision: "coarse", timeoutMs: 1 });
      calls[index]!.success({ ...POSITION, coords: { ...POSITION.coords, accuracy } });
      // 0 would read as "accurate to nothing", which is the opposite of what it means here.
      expect(await attempt).toMatchObject({ ok: true, accuracyMetres: null });
    }
  });

  it("removes its abort listener once it has settled, so a long turn cannot accumulate them", async () => {
    const { navigator, calls } = fakeNavigator();
    const port = createDeviceLocationPort(navigator);
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");

    const attempt = port.currentPosition({ precision: "coarse", timeoutMs: 1, signal: controller.signal });
    calls[0]!.success(POSITION);
    await attempt;

    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });
});
