/**
 * Where does capture break? One run, every link in the chain measured.
 *
 * `probe-console-live.mjs` says "no rows reached the panel" but cannot say *why*. There are at least
 * four distinct breaks that all look identical from the panel:
 *
 *   1. the shim URL 404s inside the frame (wrong path);
 *   2. the shim loads but the service worker module did not start, so `__larpableCaptureInstalled`
 *      is never set;
 *   3. the shim installed but its `postMessage` is refused by the bridge (`trusted` / origin);
 *   4. the bridge kept the entry but the panel is not subscribed to it.
 *
 * A probe that reports only (4) sends you hunting in the panel for a bug in (1). So this one records,
 * in order: whether the frame is controlled by the worker, whether the shim script was requested and
 * what status it got, whether the shim marked the frame, and — from inside the frame — whether the
 * shim's own post arrives at the top window.
 *
 * Exit: 0 = the chain is intact to the panel, 1 = a link broke (named in the output), 2 = could not
 * measure (no frame / no guest).
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });

const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e.message)));

// Every request the frame makes for a shim, with its status. This is link 1.
const shimRequests = [];
page.on("response", (response) => {
  const url = response.url();
  if (url.includes("capture-shim") || url.includes("ws-shim")) {
    shimRequests.push(`${String(response.status())} ${url}`);
  }
});

// What the bridge receives. Instrumented on the app window BEFORE the frame exists, so nothing is
// missed: if the shim posts and this never fires, the break is in the shim or its target; if it
// fires and the panel is still empty, the break is downstream in the app.
const messages = [];
await page.exposeFunction("__probeNote", (line) => {
  messages.push(line);
});

await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.evaluate(() => {
  window.addEventListener("message", (event) => {
    const data = event.data;
    const kind = typeof data === "object" && data !== null ? (data.type ?? data.kind ?? "?") : typeof data;
    window.__probeNote(`message type=${String(kind)} origin=${event.origin}`);
  });
});

const guarded = async (label, fn) => {
  try {
    return await fn();
  } catch (error) {
    console.log(`${label}=ERROR ${String(error).slice(0, 160)}`);
    return null;
  }
};

// Boot the guest through the Terminal, the documented way.
await guarded("TERMINAL", async () => {
  await page.getByRole("button", { name: /Terminal/i }).first().click({ timeout: 30_000 });
  await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 });
  return "ok";
});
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

// Is the preview worker registered at all? Link 0: without it the shim URL cannot resolve.
console.log(
  "SW_REGISTERED=" +
    String(
      await page.evaluate(async () => {
        const regs = await navigator.serviceWorker.getRegistrations();
        return regs.map((r) => `${r.scope}|active=${String(r.active !== null)}`).join(",") || "none";
      }),
    ),
);

// Build, exactly as the live probe does.
await page.evaluate(() => document.querySelector('[data-testid="sidebar-workspace-preview"]')?.click());
await page.waitForTimeout(1500);
console.log(
  "BUILD=" +
    (await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="preview-install-build"]');
      if (!btn) return "no-build-button";
      btn.click();
      return "clicked";
    })),
);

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

// Leg 2: the frame's own realm, and what the shim did there.
const frameState = await page.evaluate(() => {
  const frame = document.querySelector("iframe");
  const win = frame?.contentWindow;
  if (!win) return { error: "no-frame-window" };
  const out = {};
  try {
    out.src = String(frame.src).slice(0, 80);
    out.captureInstalled = Boolean(win.__larpableCaptureInstalled);
    out.hasOpen = typeof win.open;
  } catch (error) {
    out.error = String(error).slice(0, 120);
  }
  return out;
});
console.log("FRAME=" + JSON.stringify(frameState));

// Does the shim's own post reach the top window? This separates "shim never ran" from
// "shim ran but its message is refused".
const throughShim = await page.evaluate(() => {
  const frame = document.querySelector("iframe");
  const win = frame?.contentWindow;
  if (!win) return "no-frame-window";
  try {
    win.eval('console.error("probe: via console.error")');
    return "called";
  } catch (error) {
    return "threw:" + String(error).slice(0, 100);
  }
});
console.log("THROUGH_SHIM=" + throughShim);
await page.waitForTimeout(2000);
console.log("MESSAGES_SEEN=" + messages.length);
console.log("MESSAGES=" + JSON.stringify(messages.slice(0, 8)));
console.log("SHIM_REQUESTS=" + JSON.stringify(shimRequests.slice(0, 8)));

// Finally, the panel.
await page.evaluate(() => {
  const tab = [...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.trim() === "Console");
  tab?.click();
});
let rows = 0;
for (let i = 0; i < 15; i++) {
  await page.waitForTimeout(2000);
  rows = await page.getByTestId("console-row").count().catch(() => 0);
  if (rows > 0) break;
}
console.log("ROWS=" + String(rows));
console.log(
  "SUMMARY=" +
    JSON.stringify(await page.getByTestId("console-summary").textContent().catch(() => null)),
);
console.log("PAGE_ERRORS=" + String(pageErrors.length));

await page.screenshot({ path: "/tmp/console-diag.png" });
await browser.close();
process.exit(rows > 0 ? 0 : 1);
