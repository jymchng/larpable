/**
 * Device location as a tool (user goal: "agent being able to get location of the device by asking
 * for permissions").
 *
 * ## Why this is a *permission prompt* and not a headless lookup
 *
 * The browser's Geolocation API only answers through `navigator.geolocation.getCurrentPosition`,
 * which throws the permission dialog itself. There is no way to read a position without that
 * dialog in a normal page, and no way to pre-check it beyond `navigator.permissions.query`. So the
 * "asking for permissions" half of the goal is not something this tool implements — it is what the
 * API does, and the tool's job is to *be honest about it*:
 *
 * - The user may refuse. That is a normal outcome (`denied`), stated plainly and not as an error
 *   the model should retry through.
 * - The permission may be permanently blocked for the origin, in which case retrying can never
 *   succeed and the model must be told that rather than looping.
 * - There may be no location hardware/driver at all (`POSITION_UNAVAILABLE`) — common on a desktop
 *   with no GPS and location services off.
 * - It may simply take too long (`TIMEOUT`), which is retryable and different from `denied`.
 *
 * ## What leaves the machine
 *
 * A position is the most identifying thing an agent could ask for, so the defaults are tight:
 *
 * - **Coarse by default.** `getCurrentPosition`'s result is snapped to 2 decimal places (~1.1 km)
 *   unless the model explicitly asks for `precision: "exact"`. 2 dp is the granularity where a
 *   coordinate stops identifying a building and starts identifying a town; a model doing
 *   "what is the weather where the user is" needs no more, and a model that wants a street address
 *   has to say so out loud in its tool call, where the user and the transcript can see it.
 * - **No reverse geocoding.** Coordinates only. Turning them into a street address is a second,
 *   far more exposing step that belongs to an explicit request, not a side effect of asking where
 *   the device is.
 * - **Accuracy is rounded** too, because a suspiciously precise `accuracy` in metres narrows the
 *   fix back down after the coordinates were snapped.
 *
 * ## Why it is not `readOnly: true`
 *
 * It reads nothing on disk and changes nothing — but it *does* prompt the user, and `readOnly` is
 * what the loop uses to decide a tool can run without the user's eyes on it (it is the flag the
 * approval layer and the transcript treat as "nothing happened"). A tool that pops a permission
 * dialog has happened.
 */

import { defineTool, failure, success, type AgentTool, type DeviceFix, type DeviceLocationPort } from "./types";

/** Metres-per-degree is ~111 km; 2 dp is ~1.1 km. The reason is in the module comment. */
const COARSE_PLACES = 2;

/** The maximum a tool result may say about accuracy before it stops meaning anything. */
const ACCURACY_MAX_METRES = 100_000;

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * The sentence the model reads when it may not have the position, keyed by the browser's own code.
 *
 * Each one says whether trying again can help, because that is the only decision the model has to
 * make next, and a single "could not get location" would make it retry a permanently denied
 * permission until the turn's budget runs out.
 */
/** The failing arm's reason, named once so the table and the tool cannot drift apart. */
type DeviceFailureReason = Extract<DeviceFix, { ok: false }>["reason"];

const FAILURE_TEXT: Readonly<Record<DeviceFailureReason, string>> = {
  denied:
    "The user refused the location permission. This is their decision and it is not an error — do not ask again in this turn. Continue without the location, or say what you would need it for.",
  unavailable:
    "The device could not produce a position. Location services may be off, or this machine may have no location hardware. Asking again is unlikely to help in this turn.",
  timeout:
    "The device did not answer in time. This one is worth one more try — call this tool again with a longer timeoutMs — but do not retry more than once.",
  unsupported:
    "This browser does not expose the Geolocation API, so no position can be read at all. Do not try again; continue without it.",
  refused:
    "This run has no device-location capability, so nothing was asked of the user and no position was read.",
  "not-permitted-here":
    "The page is not in a secure context (HTTPS or localhost), and browsers refuse geolocation there. No prompt was shown. Do not retry.",
  "caller-aborted": "The turn was cancelled before the device answered.",
};

/** The fixed-shape text for one fix, built in one place so the tool and a future caller agree. */
export function describeFix(fix: DeviceFix): string {
  // `??` rather than a non-null assertion: the record is exhaustive over the union, but
  // `noUncheckedIndexedAccess` types the lookup as possibly-absent, and a missing sentence should
  // degrade to something honest rather than crash the turn.
  if (!fix.ok) return FAILURE_TEXT[fix.reason] ?? "The device's location could not be read.";

  const lines = [
    `Latitude: ${String(fix.latitude)}`,
    `Longitude: ${String(fix.longitude)}`,
  ];
  if (fix.accuracyMetres !== null) {
    lines.push(`Accurate to about ${String(fix.accuracyMetres)} m.`);
  }
  if (fix.precision === "coarse") {
    lines.push(
      "These coordinates are deliberately rounded to roughly a kilometre, which is enough to know what region the user is in. If you need the device's exact position, ask again with precision \"exact\" so the request is visible to the user.",
    );
  }
  if (fix.timestamp !== null) {
    lines.push(`Reading taken at ${new Date(fix.timestamp).toISOString()}.`);
  }
  return lines.join("\n");
}

export const deviceLocationTool: AgentTool = defineTool(
  {
    name: "device_location",
    description:
      "Ask the user's browser for the device's current geographic position. The browser shows the user a permission prompt, which they may refuse — a refusal is a normal answer, not a failure to route around. Returns latitude/longitude rounded to about 1 km by default; pass precision \"exact\" only when the task genuinely needs street-level detail. Raises a permission dialog, so do not call it speculatively.",
    // Not read-only: it prompts the user. See the module comment.
    readOnly: false,
    parameters: {
      type: "object",
      description: "device_location arguments",
      properties: {
        precision: {
          type: "string",
          enum: ["coarse", "exact"],
          description:
            "`coarse` (default) rounds to ~1 km and is right for \"what is the weather here\". `exact` returns the device's own coordinates and is visible to the user as an explicit request.",
        },
        timeoutMs: {
          type: "number",
          description:
            "How long to wait for the device, in milliseconds. Defaults to 15000. A timeout is the one failure worth retrying once.",
        },
      },
      required: [],
    },
  },
  async (args, context) => {
    const port: DeviceLocationPort | null | undefined = context.deviceLocation;
    if (port == null) {
      return failure(FAILURE_TEXT.refused, { reason: "refused" });
    }

    if (context.signal?.aborted === true) {
      return failure(FAILURE_TEXT["caller-aborted"], { reason: "caller-aborted" });
    }

    const precision = args["precision"] === "exact" ? "exact" : "coarse";
    const rawTimeout = args["timeoutMs"];
    const timeoutMs =
      typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.min(rawTimeout, 60_000)
        : 15_000;

    const fix = await port.currentPosition({ precision, timeoutMs, signal: context.signal });
    if (!fix.ok) {
      // Reported as a failure so the model must read it, but the *content* says whether retrying
      // can help — that distinction is the whole reason each reason has its own sentence.
      return failure(describeFix(fix), { reason: fix.reason });
    }

    // Snap here rather than trusting the port: the rounding is a promise the tool makes to the
    // transcript, and a second implementation of the port must not be able to widen it silently.
    const snapped: DeviceFix =
      fix.precision === "coarse"
        ? {
            ...fix,
            latitude: round(fix.latitude, COARSE_PLACES),
            longitude: round(fix.longitude, COARSE_PLACES),
            // Floor at 100 m, never 0: `Math.round(12 / 100) * 100` is 0, and "accurate to 0 m" is a
            // claim of perfection made about a coordinate that was moved by up to a kilometre. A test
            // caught this — the first version rounded and reported exactly that.
            accuracyMetres:
              fix.accuracyMetres === null
                ? null
                : Math.min(Math.max(Math.round(fix.accuracyMetres / 100) * 100, 100), ACCURACY_MAX_METRES),
          }
        : fix;

    return success(describeFix(snapped), snapped);
  },
);
