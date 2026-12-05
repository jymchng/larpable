/**
 * The device's location, over `navigator.geolocation` (user goal: the agent can get the device's
 * location by asking for permission).
 *
 * This is the adapter half of `DeviceLocationPort`; the tool owns what to *say* about a fix and
 * this owns how to *get* one. Everything here is the browser's own behaviour, and the interesting
 * part is that the Geolocation API has four ways to fail and they are not interchangeable:
 *
 * | `GeolocationPositionError.code` | What it means | Can the model fix it? |
 * | --- | --- | --- |
 * | `1` `PERMISSION_DENIED` | the user refused, or the origin is blocked | no — asking again will not prompt |
 * | `2` `POSITION_UNAVAILABLE` | no hardware, or location services off | no |
 * | `3` `TIMEOUT` | the device did not answer in time | **yes**, once, with a longer timeout |
 *
 * Collapsing those into one "could not get location" is what makes an agent retry a permanently
 * denied permission until the turn runs out, so they are mapped through separately.
 *
 * Two things this deliberately does **not** do:
 *
 * - **No reverse geocoding.** Coordinates only. A street address is a second, far more exposing
 *   step and belongs to an explicit request, not a side effect.
 * - **No `getCurrentPosition` on an insecure origin.** Browsers remove the API entirely outside a
 *   secure context; that is reported as `not-permitted-here` rather than `unsupported`, because the
 *   fix (serve over HTTPS/localhost) is different from "this browser cannot do it".
 *
 * `getCurrentPosition` has no abort parameter, so `signal` is honoured by settling the promise
 * ourselves: the browser will still be finishing its own request when the turn is gone, and the
 * result is discarded rather than allowed to resolve a turn that has been cancelled.
 */

import type { DeviceFix, DeviceLocationPort } from "@/agent/tools/types";

/** How many decimal places to keep. The tool also snaps; this is the port's own guard. */
const COARSE = 2;

function snap(value: number, precision: "coarse" | "exact"): number {
  if (precision === "exact") return value;
  const factor = 10 ** COARSE;
  return Math.round(value * factor) / factor;
}

/** Map the browser's numeric code to the reason the tool distinguishes. */
function reasonFor(code: number): Extract<DeviceFix, { ok: false }>["reason"] {
  switch (code) {
    case 1:
      return "denied";
    case 2:
      return "unavailable";
    case 3:
      return "timeout";
    default:
      // A code that is not one of the three documented ones is not something to guess about, and
      // retrying is harmless, so it is reported as a timeout rather than as final.
      return "timeout";
  }
}

/**
 * Build the port over a live `navigator`.
 *
 * Takes the navigator rather than reading the global so a jsdom test can hand in a fake without
 * stubbing the whole `window`, and so a caller can pass `null` where there is no navigator at all.
 */
export function createDeviceLocationPort(navigatorLike: Navigator | null): DeviceLocationPort {
  return {
    async currentPosition({ precision, timeoutMs, signal }): Promise<DeviceFix> {
      if (signal?.aborted === true) return { ok: false, reason: "caller-aborted" };
      // `geolocation` is absent outside a secure context, and in a browser that lacks the API.
      // `isSecureContext` tells the two apart so the message can be actionable.
      const geolocation = navigatorLike?.geolocation ?? null;
      if (geolocation === null) {
        const secure = (globalThis as { isSecureContext?: boolean }).isSecureContext;
        return { ok: false, reason: secure === false ? "not-permitted-here" : "unsupported" };
      }

      return await new Promise<DeviceFix>((resolve) => {
        let settled = false;
        const finish = (fix: DeviceFix): void => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(fix);
        };
        const onAbort = (): void => finish({ ok: false, reason: "caller-aborted" });
        signal?.addEventListener("abort", onAbort, { once: true });

        geolocation.getCurrentPosition(
          (position) => {
            const coords = position.coords;
            finish({
              ok: true,
              latitude: snap(coords.latitude, precision),
              longitude: snap(coords.longitude, precision),
              // `accuracy` is always present in the spec but 0 would read as "perfect", so a
              // non-finite or non-positive value becomes null ("the device did not say").
              accuracyMetres:
                Number.isFinite(coords.accuracy) && coords.accuracy > 0 ? Math.round(coords.accuracy) : null,
              precision,
              timestamp: Number.isFinite(position.timestamp) ? position.timestamp : null,
            });
          },
          (error) => finish({ ok: false, reason: reasonFor(error.code) }),
          { enableHighAccuracy: precision === "exact", timeout: timeoutMs, maximumAge: 0 },
        );
      });
    },
  };
}
