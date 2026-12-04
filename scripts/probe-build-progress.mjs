/**
 * Does the build make observable progress, and does a preview frame ever appear?
 *
 * ## Why this replaces `probe-build-stall.mjs`
 *
 * The old probe sampled `.xterm-screen` and, when the terminal stayed silent, reported the build
 * as stalled. That inference is invalid, and it is worth stating exactly why so it is not
 * repeated: `BuildManager.#exec` runs the install through `environment.execute` →
 * `kernel.spawn(..., { pty: false })`, a pair of pipes whose output is captured into a
 * `CommandLog` and returned as a string. `.xterm-screen` only ever shows the session the *user*
 * opened with `env.openShell()` (`pty: true`). So a silent terminal after a prompt is what
 * correct behaviour looks like, and terminal silence carries no information about the install.
 *
 * ## What this measures instead
 *
 * Only things the app itself renders:
 *
 * 1. `[data-testid="build-output-status"]` and its `data-state` — the build controller's own
 *    published status ("running"/"installing", "ok", "failed"). This is the app's answer, not an
 *    inference.
 * 2. Whether the status *changes* over time, and how long it stayed in one state. A status that
 *    never changes is the defect this measures; it is not by itself proof of a stall, because the
 *    install budget is 600 s and an untimed install emits nothing.
 * 3. Whether a preview `<iframe>` appears, which is the only thing that makes the Console
 *    click-through testable at all.
 * 4. Any failure sentence the app publishes (`build-output-status` text, build history rows).
 *
 * ## Exit codes
 *
 * 0 = a preview frame appeared (the build finished and published; anything downstream can be
 *     tested).
 * 1 = the build finished and FAILED, with the app's own reason (a real defect or a real
 *     environment failure — both are findings, neither is "could not look").
 * 2 = nothing could be decided inside the budget: no status ever rendered, the status was still
 *     "running" when the budget ran out, or the build succeeded and nothing published within
 *     300 s. 2 is deliberately *not* 1: "I could not look" must never be reported as "it is
 *     broken". A successful build that publishes nothing is reported as 2 with
 *     `SETTLED=ok-no-frame` rather than 1, because publishing has a budget of its own and a
 *     probe that gives up early must not accuse the app.
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
/** Total budget. Default 26 min: a 600 s install, a possible 600 s npm fallback, then a 300 s build. */
const BUDGET_MS = Number(process.env.PROBE_BUDGET_MS ?? 26 * 60_000);
/** How long to wait for the preview to publish once the build reports success. 300 s = the controller's `startTimeoutMs`. */
const PUBLISH_BUDGET_MS = Number(process.env.PROBE_PUBLISH_BUDGET_MS ?? 300_000);
const SAMPLE_MS = 15_000;
/** When the build reported success, or null. Separates "build is running" from "publishing is running". */
let publishedAt = null;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e.message)));

const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(0)}s`;

await page.goto(BASE, { waitUntil: "domcontentloaded" });

// 1. Boot the machine, the way a user does: the Terminal starts it.
await page.getByRole("button", { name: /Terminal/i }).first().click().catch(() => {});
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
const ready = await page
  .waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, {
    timeout: 180_000,
  })
  .then(() => true)
  .catch(() => false);
if (!ready) {
  console.log(`[${elapsed()}] BLOCKED: the machine never reported ready`);
  await browser.close();
  process.exit(2);
}
console.log(`[${elapsed()}] machine ready`);

// 2. Show the build output pane so its status row is in the DOM, then click Install & build.
await page.evaluate(() => document.querySelector('[data-testid="sidebar-workspace-preview"]')?.click());
await page.waitForTimeout(1500);
const clicked = await page.evaluate(() => {
  const btn = document.querySelector('[data-testid="preview-install-build"]');
  if (!btn) return "no-build-button";
  btn.click();
  return "clicked";
});
console.log(`[${elapsed()}] BUILD_CLICK=${clicked}`);

/** Read only what the app renders. Nothing here infers progress from the terminal. */
async function read() {
  return page.evaluate(() => {
    const statusEl = document.querySelector('[data-testid="build-output-status"]');
    const historyRows = [...document.querySelectorAll('[data-testid="build-history-row"]')].map(
      (row) => ({ ok: row.getAttribute("data-ok"), text: (row.textContent ?? "").trim().slice(0, 200) }),
    );
    const empty = document.querySelector('[data-testid="build-output-empty"]') !== null;
    // The live detail the progress fix adds, if present. Absent is a valid reading.
    const detailEl = document.querySelector('[data-testid="build-output-detail"]');
    const elapsedEl = document.querySelector('[data-testid="build-output-elapsed"]');
    return {
      status: statusEl ? (statusEl.textContent ?? "").trim() : null,
      state: statusEl ? statusEl.getAttribute("data-state") : null,
      detail: detailEl ? (detailEl.textContent ?? "").trim().slice(0, 160) : null,
      elapsed: elapsedEl ? (elapsedEl.textContent ?? "").trim().slice(0, 80) : null,
      iframes: document.querySelectorAll("iframe").length,
      empty,
      historyRows,
      // The status bar's build segment, a second independent render of the same fact
      // (`data-testid="status-build"`, see `status-bar-view.tsx` StatusRow).
      statusBar: (document.querySelector('[data-testid="status-build"]')?.textContent ?? "")
        .trim()
        .slice(0, 120),
    };
  });
}

// 3. Sample until something decisive happens or the budget runs out.
const samples = [];
let last = null;
let settled = null; // "ok" | "failed"
while (Date.now() - started < BUDGET_MS) {
  await page.waitForTimeout(SAMPLE_MS);
  const now = await read().catch(() => null);
  if (now === null) {
    console.log(`[${elapsed()}] the page could no longer be read (navigation or crash)`);
    break;
  }
  samples.push({ at: elapsed(), ...now });
  const changed =
    last === null ||
    last.status !== now.status ||
    last.state !== now.state ||
    last.detail !== now.detail ||
    last.iframes !== now.iframes;
  if (changed) {
    console.log(
      `[${elapsed()}] state=${String(now.state)} status="${String(now.status)}"` +
        ` detail="${String(now.detail)}" elapsed="${String(now.elapsed)}"` +
        ` iframes=${now.iframes} history=${now.historyRows.length}`,
    );
  }
  last = now;
  if (now.iframes > 0) {
    settled = "frame";
    break;
  }
  if (now.state === "failed") {
    settled = "failed";
    break;
  }
  // A finished build is NOT the end of the story. `App.tsx` passes `onBuilt` to
  // `preview.refresh(result.id)`, and the controller's `startTimeoutMs` is 300 s: reading `dist/`,
  // starting a server and answering the probe all happen *after* the build reports success. An
  // earlier version of this probe broke out on `ok` and reported "no frame" — which measured its
  // own impatience, not the app. So `ok` only starts the publish budget.
  if (now.state === "ok" && publishedAt === null) {
    publishedAt = Date.now();
    console.log(`[${elapsed()}] build ok — waiting up to 300 s for the preview to publish`);
  }
  if (publishedAt !== null && Date.now() - publishedAt > PUBLISH_BUDGET_MS) {
    settled = "ok-no-frame";
    break;
  }
}

// 4. Report, with the evidence the claim needs.
const final = last ?? (await read().catch(() => null));
console.log("\n=== SUMMARY ===");
console.log(`SETTLED=${String(settled)}`);
console.log(`SAMPLES=${samples.length}`);
const statesSeen = [...new Set(samples.map((s) => String(s.state)))];
console.log(`STATES_SEEN=${JSON.stringify(statesSeen)}`);
const details = [...new Set(samples.map((s) => s.detail).filter((d) => d !== null && d !== ""))];
console.log(`DISTINCT_DETAILS=${JSON.stringify(details.slice(-6))}`);
const elapsedReadings = [...new Set(samples.map((s) => s.elapsed).filter((e) => e !== null))];
console.log(`ELAPSED_READINGS=${JSON.stringify(elapsedReadings.slice(-6))}`);
console.log(`FINAL=${JSON.stringify(final)}`);
console.log(`PAGE_ERRORS=${pageErrors.length}${pageErrors.length ? " " + pageErrors.slice(0, 2).join(" | ") : ""}`);
await page.screenshot({ path: "/tmp/build-progress.png" });
await browser.close();

if (settled === "failed") process.exit(1);
// Only a real frame is a pass. `ok-no-frame` is "the build worked and nothing published inside
// the budget", which is a fact to report, not a verdict to invent — and not a pass either.
if (settled === "frame") process.exit(0);
process.exit(2);
