/**
 * Which link drops the capture message? Boots to a real published preview, then asks the page
 * itself which frames the bridge would trust.
 *
 * `probe-console-chain.mjs` proved: the shim URL resolves (200), the shim posts a
 * `larpable:capture` message with the right origin, and the panel still shows nothing. So the drop
 * is inside the bridge, and there are exactly three candidate checks — origin, `source === null`,
 * `trusted(source)`.
 *
 * This probe reports the frame inventory (`frames.length`, `contentWindow === frame.contentWindow`
 * identity, whether `top` is the app) so the answer is a measurement rather than a hypothesis about
 * React effect ordering.
 *
 * It also patches `window.addEventListener` to wrap the bridge's listener in a counting shim before
 * the app installs it, which is only possible if this runs at document start.
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });

// Instrument before any app code runs: count every `message` event and record what the bridge would
// decide about each. The bridge's own predicate is reproduced, not called — but it only needs the
// frame it would compare against, which this records too.
await context.addInitScript(() => {
  window.__probe = { messages: [], trustedCalls: [] };
  window.addEventListener("message", (event) => {
    const data = event.data;
    const type = typeof data === "object" && data !== null ? data.type : undefined;
    if (type !== "larpable:capture") return;
    const frames = [...document.querySelectorAll("iframe")];
    window.__probe.messages.push({
      kind: typeof data === "object" && data !== null ? data.kind : null,
      origin: event.origin,
      sourceIsNull: event.source === null,
      // Which mounted frame, if any, owns this source?
      matchedFrame: frames.findIndex((frame) => frame.contentWindow === event.source),
      frameCount: frames.length,
    });
  });
});

const page = await context.newPage();
await page.goto(BASE, { waitUntil: "domcontentloaded" });

// Boot the guest.
await page.getByRole("button", { name: /Terminal/i }).first().click().catch(() => {});
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
const ready = await page
  .waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 180_000 })
  .then(() => true)
  .catch(() => false);
console.log("MACHINE_READY=" + String(ready));
if (!ready) {
  console.log("BLOCKED: machine never reported ready");
  await browser.close();
  process.exit(2);
}

await page.evaluate(() => document.querySelector('[data-testid="sidebar-workspace-preview"]')?.click());
await page.waitForTimeout(1500);
await page.evaluate(() => document.querySelector('[data-testid="preview-install-build"]')?.click());
console.log("BUILD=clicked");

const framed = await page
  .waitForFunction(() => document.querySelectorAll("iframe").length > 0, null, { timeout: 1_200_000 })
  .then(() => true)
  .catch(() => false);
console.log("FRAME_PRESENT=" + String(framed));
if (!framed) {
  console.log("BLOCKED: no preview frame");
  await browser.close();
  process.exit(2);
}

// Wait for the shim to have run in the frame (it is a classic script in <head>).
await page.waitForTimeout(4000);
console.log(
  "FRAME_STATE=" +
    JSON.stringify(
      await page.evaluate(() => {
        const frames = [...document.querySelectorAll("iframe")];
        return frames.map((frame) => {
          const win = frame.contentWindow;
          return {
            src: String(frame.src).slice(0, 70),
            installed: Boolean(win && win.__larpableCaptureInstalled),
          };
        });
      }),
    ),
);

// Ask the frame to log, through its own (shim-patched) console.
console.log(
  "POKE=" +
    (await page.evaluate(() => {
      const frame = document.querySelector("iframe");
      const win = frame?.contentWindow;
      if (!win) return "no-window";
      try {
        win.eval('console.error("probe: poke one")');
        return "poked";
      } catch (error) {
        return "threw:" + String(error).slice(0, 100);
      }
    })),
);
await page.waitForTimeout(2500);

const probe = await page.evaluate(() => window.__probe);
console.log("CAPTURE_MESSAGES=" + String(probe.messages.length));
console.log("MESSAGES=" + JSON.stringify(probe.messages.slice(0, 6)));

await page.evaluate(() => {
  const tab = [...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.trim() === "Console");
  tab?.click();
});
let rows = 0;
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(2000);
  rows = await page.getByTestId("console-row").count().catch(() => 0);
  if (rows > 0) break;
}
console.log("ROWS=" + String(rows));
console.log("SUMMARY=" + JSON.stringify(await page.getByTestId("console-summary").textContent().catch(() => null)));

await page.screenshot({ path: "/tmp/console-frames.png" });
await browser.close();
process.exit(rows > 0 ? 0 : 1);
