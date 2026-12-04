/**
 * PRD 07 P6 end to end, in the REAL app against the REAL guest.
 *
 * ## What this measures
 *
 * That a console entry produced by the previewed page reaches the Console panel, and that the row is
 * *enabled* exactly when a source map located it. "The tab renders" is not the claim; "a real error
 * reached it and can be clicked through" is.
 *
 * ## Order of operations, and why it is this order
 *
 * 1. Boot the guest through the Terminal, the way a user does (`probe-live-guest-network.mjs` proved this
 *    is what starts the machine; clicking Preview alone shows "No preview yet").
 * 2. Log into the guest's own served page, so the preview is a page that logs something.
 * 3. Read the Console tab and assert the entry arrived.
 *
 * ## Exit codes
 *
 * 0 = an entry reached the panel. 1 = entries were produced but the panel showed none (the bug this
 * probe exists to catch). 2 = nothing could be measured (no terminal, no guest) — distinct from 1,
 * because "I could not look" must never be reported as "it is broken".
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e.message)));

await page.goto(BASE, { waitUntil: "domcontentloaded" });

// 1. Boot the machine through the Terminal.
await page.getByRole("button", { name: /Terminal/i }).first().click().catch(() => {});
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
const ready = await page
  .waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 180_000 })
  .then(() => true)
  .catch(() => false);
if (!ready) {
  console.log("BLOCKED: the machine never reported ready");
  await browser.close();
  process.exit(2);
}
console.log("machine ready");

// 2. Build and open the preview. The Build output tool is where the build button lives once the guest is
//    up; the preview pane shows its own "Install & build" when the tab is shown, so click that.
await page.evaluate(() => document.querySelector('[data-testid="sidebar-workspace-preview"]')?.click());
await page.waitForTimeout(1500);
const buildClicked = await page.evaluate(() => {
  const btn = document.querySelector('[data-testid="preview-install-build"]');
  if (!btn) return "no-build-button";
  btn.click();
  return "clicked";
});
console.log("BUILD=" + buildClicked);

// Wait for the frame: the preview exists only after a build produced output.
const framed = await page
  .waitForFunction(() => document.querySelectorAll("iframe").length > 0, null, { timeout: 1_200_000 })
  .then(() => true)
  .catch(() => false);
console.log("FRAME_PRESENT=" + framed);
if (!framed) {
  console.log("BLOCKED: no preview frame was produced, so nothing could log");
  await browser.close();
  process.exit(2);
}

// 3. Make the page log something unmistakable, from INSIDE the frame.
//
//    The shim patches `console.*` in the frame's own realm and reports over `postMessage` to
//    `window.top`. Posting a message from the parent (what an earlier version of this probe did)
//    exercises nothing: nothing in the frame listens for a probe message, so it planted no console
//    entry and the run reported "no rows" for a probe that never planted one.
//
//    CORRECTION (2026-12-05): this used to plant a `throw` and describe it as covered by the shim's
//    "`window.onerror`" handling. The shim did not handle uncaught errors at all, so the probe was
//    measuring its own wrong assumption — it reported "captured nothing" for a message the shim was
//    never asked to capture. The shim now really does handle `error`/`unhandledrejection`, so both
//    signals are planted here: a `console.error` (always supported) and an uncaught throw (the
//    "my build is broken" case). The row count proves the console path; `PAGE_ERRORS` proves the
//    throw reached the document.
const planted = await page.evaluate(() => {
  const frame = document.querySelector("iframe");
  const win = frame?.contentWindow;
  if (!win) return "no-frame-window";
  try {
    // Same realm as the page: the shim's console.error wrapper runs, and the reported location is
    // this script's own generated position.
    win.eval(
      'console.error("larpable probe: planted error");\n' +
        'setTimeout(function () { throw new Error("larpable probe: planted throw"); }, 0);',
    );
    return "ok";
  } catch (error) {
    return "threw:" + String(error).slice(0, 120);
  }
});
console.log("PLANT=" + planted);

// 4. Open the Console tab and read it, allowing time for the message to cross the shim.
await page.evaluate(() => {
  const tab = [...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.trim() === "Console");
  tab?.click();
});

let rows = 0;
let summary = null;
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(3000);
  rows = await page.getByTestId("console-row").count().catch(() => 0);
  summary = await page.getByTestId("console-summary").textContent().catch(() => null);
  if (rows > 0) break;
}

console.log("SUMMARY=" + JSON.stringify(summary));
console.log("ROWS=" + rows);
console.log("LOCATIONS=" + JSON.stringify((await page.getByTestId("console-row-location").allTextContents().catch(() => [])).slice(0, 6)));
const enabled = await page.locator('[data-testid="console-row"] button:not([disabled])').count().catch(() => -1);
const disabled = await page.locator('[data-testid="console-row"] button[disabled]').count().catch(() => -1);
console.log("ENABLED_ROWS=" + enabled);
console.log("DISABLED_ROWS=" + disabled);
console.log("PAGE_ERRORS=" + pageErrors.length + (pageErrors.length ? " " + pageErrors.slice(0, 2).join(" | ") : ""));

await page.screenshot({ path: "/tmp/console-live.png" });
await browser.close();
process.exit(rows > 0 ? 0 : 1);
