/**
 * The Processes view, measured in a real browser after the layout fix.
 *
 * Every claim this file checks was a *broken measurement* before the fix, so each line prints a
 * number rather than a verdict:
 *
 * 1. `?surface=workspace` — the workspace is a surface, not a default; a probe that forgets this
 *    measures the landing page and reports "nothing is painted" for everything.
 * 2. Desktop: the sidebar's Processes row opens the band. The row is the route the fix added; the
 *    band must then be the row's *width* and sit *below* the panes (it used to be a 369 px column
 *    at x=1131 beside them, and opening it crushed the preview to 0 px).
 * 3. Phone (390x844): the Tools stage -> Processes tap must paint the panel. Before the fix the
 *    allow-list re-showed the bottom region for `build` only, so the phone view was blank.
 * 4. The row's own type: the command must be larger than the meta line, and both must be mono —
 *    "ugly" was 10-11.5 px of same-size text with four 32 px buttons flush to the edge.
 *
 * The guest is booted (the registry needs a shell to have something to list). One boot, then the
 * viewports are re-measured by resizing, so the run costs one kernel start.
 *
 *   PROBE_URL=http://127.0.0.1:5273/ node scripts/probe-processes-layout.mjs [outDir]
 */
import { mkdirSync } from "node:fs";

import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
const outDir = process.argv[2] ?? "/tmp/processes-layout";
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });

const paneState = () =>
  page.evaluate(() => {
    const round = (n) => Math.round(n);
    const box = (el) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { w: round(r.width), h: round(r.height), x: round(r.x), y: round(r.y), display: cs.display };
    };
    const painted = (el) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
    };
    const main = document.querySelector('[data-testid="main-panes"]');
    const region = document.querySelector('[data-testid="bottom-panel-region"]');
    const panel = document.querySelector('[data-testid="processes-panel"]');
    const row = document.querySelector('[data-testid="panes-row"]');
    return {
      stage: main?.getAttribute("data-stage") ?? null,
      toolsView: main?.getAttribute("data-tools-view") ?? null,
      surface: document.querySelector("[data-surface]")?.getAttribute("data-surface") ?? null,
      panesRow: box(row),
      region: box(region),
      regionPainted: painted(region),
      panel: box(panel),
      panelPainted: painted(panel),
      preview: box(document.querySelector('[data-pane="preview"]')),
      inspector: box(document.querySelector('[data-pane="inspector"]')),
      agent: box(document.querySelector('[data-pane="agent"]')),
      toolsMenuPainted: painted(document.querySelector('[data-testid="tools-menu-pane"]')),
      rowCount: document.querySelectorAll('[data-testid="process-row"]').length,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      horizontalOverflow:
        document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
    };
  });

/** The row's type hierarchy and the action cluster, as computed styles. */
const rowType = () =>
  page.evaluate(() => {
    const px = (v) => Number.parseFloat(v);
    const font = (el) => {
      if (el === null) return null;
      const cs = getComputedStyle(el);
      return {
        size: px(cs.fontSize),
        family: cs.fontFamily.split(",")[0].replace(/["']/g, ""),
        numeric: cs.fontVariantNumeric,
        colour: cs.color,
      };
    };
    const row = document.querySelector('[data-testid="process-row"]');
    if (row === null) return null;
    const box = (el) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x) };
    };
    const buttons = [...row.querySelectorAll("button")];
    return {
      command: font(row.querySelector('[data-testid="process-command"]')),
      status: font(row.querySelector('[data-testid="process-status"]')),
      duration: font(row.querySelector('[data-testid="process-duration"]')),
      kind: font(row.querySelector('[data-testid="process-kind"]')),
      rowBox: box(row),
      dotPainted: box(row.querySelector('[data-tone]')),
      buttons: buttons.map((b) => ({
        box: box(b),
        tone: b.getAttribute("data-tone"),
        label: (b.getAttribute("aria-label") ?? "").slice(0, 28),
      })),
      buttonExtent: (() => {
        if (buttons.length === 0) return null;
        const first = buttons[0].getBoundingClientRect();
        const last = buttons[buttons.length - 1].getBoundingClientRect();
        return {
          fromRowRight: Math.round(row.getBoundingClientRect().right - last.right),
          span: Math.round(last.right - first.left),
          count: buttons.length,
        };
      })(),
      truncatedCommand: (() => {
        const el = row.querySelector('[data-testid="process-command"]');
        return el === null ? null : el.scrollWidth > el.clientWidth + 1;
      })(),
    };
  });

const goto = async (search) => {
  await page.goto(new URL(search, BASE).toString(), { waitUntil: "domcontentloaded" });
};

// ---- Boot the guest once, and give the registry two rows to show. ----------------------
await goto("/?surface=workspace");
await page
  .waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 240_000 })
  .catch(() => false);
// A shell tab has to exist before anything can be tracked: `ProcessRegistry.track` is called by
// `trackTerminalProcess` at the end of the pty's setup, so a probe that types into a terminal it
// never opened measures an empty list and reports "no rows" as if the panel were broken. The first
// run of this script did exactly that.
await page.getByTestId("terminal-new-shell").click({ timeout: 30_000 }).catch((error) => {
  console.log("BOOT_new_shell=failed " + String(error).slice(0, 120));
});
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 120_000 }).catch(() => {});
await page.evaluate(() => document.querySelector(".xterm-helper-textarea")?.focus());
await page.waitForTimeout(1500);
await page.keyboard.type("sleep 900 & echo probe-long-running");
await page.keyboard.press("Enter");
await page.waitForTimeout(2000);
await page.keyboard.type("echo probe-finished");
await page.keyboard.press("Enter");
await page.waitForTimeout(2000);
console.log(
  "BOOT_shells=" +
    JSON.stringify(
      await page.evaluate(() => ({
        xtermPainted: (() => {
          const el = document.querySelector(".xterm");
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })(),
        transcript: (document.querySelector('[data-region="terminal"]')?.innerText ?? "").slice(-200),
      })),
    ),
);

// ---- Desktop: the sidebar's Processes row is the route. -------------------------------
const sidebarRow = page.getByTestId("sidebar-workspace-processes");
const sidebarRowPainted = await sidebarRow
  .evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  })
  .catch(() => null);
console.log("DESKTOP_sidebar_processes_row_painted=" + String(sidebarRowPainted));
await sidebarRow.click({ timeout: 10_000 }).catch((error) => {
  console.log("DESKTOP_sidebar_click=failed " + String(error).slice(0, 120));
});
await page.waitForTimeout(1500);
console.log("DESKTOP_after_click=" + JSON.stringify(await paneState()));
console.log("DESKTOP_row_type=" + JSON.stringify(await rowType()));
await page.screenshot({ path: `${outDir}/processes-desktop-1500.png` });

// ---- Is the band *below* the panes, and the row's full width? -------------------------
const geometry = await paneState();
console.log(
  "DESKTOP_band_vs_row=" +
    JSON.stringify({
      regionWidthCoversRow: geometry.region !== null && geometry.panesRow !== null
        ? geometry.region.w - geometry.panesRow.w
        : null,
      regionBelowPanes: geometry.region !== null && geometry.panesRow !== null
        ? geometry.region.y - (geometry.panesRow.y + geometry.panesRow.h)
        : null,
      previewWidth: geometry.preview?.w ?? null,
      previewPainted: (geometry.preview?.w ?? 0) > 0 && (geometry.preview?.h ?? 0) > 0,
      rowHeight: geometry.panesRow?.h ?? null,
      regionHeight: geometry.region?.h ?? null,
    }),
);

// ---- Phone: Tools stage -> Processes must paint the panel. ----------------------------
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(900);
await page.getByTestId("nav-tab-tools").click({ timeout: 10_000 }).catch((error) => {
  console.log("PHONE_tools_tab=failed " + String(error).slice(0, 120));
});
await page.waitForTimeout(1200);
console.log("PHONE_after_tools_tab=" + JSON.stringify(await paneState()));

await page.getByTestId("tools-processes").click({ timeout: 10_000 }).catch((error) => {
  console.log("PHONE_processes_tap=failed " + String(error).slice(0, 120));
});
await page.waitForTimeout(1500);
console.log("PHONE_after_processes=" + JSON.stringify(await paneState()));
console.log("PHONE_row_type=" + JSON.stringify(await rowType()));
await page.screenshot({ path: `${outDir}/processes-phone-390.png` });

// ---- Desktop again, through the phone's own route: does the band still span? ---------
await page.setViewportSize({ width: 1500, height: 950 });
await page.waitForTimeout(1200);
const backToDesktop = await paneState();
console.log(
  "DESKTOP_after_resize=" +
    JSON.stringify({
      stage: backToDesktop.stage,
      toolsView: backToDesktop.toolsView,
      panelPainted: backToDesktop.panelPainted,
      region: backToDesktop.region,
      rowCount: backToDesktop.rowCount,
      horizontalOverflow: backToDesktop.horizontalOverflow,
    }),
);

// ---- The narrow laptop: the width that failed before (900 px). -----------------------
await page.setViewportSize({ width: 900, height: 800 });
await page.waitForTimeout(900);
console.log("NARROW_after_resize=" + JSON.stringify(await paneState()));
await page.screenshot({ path: `${outDir}/processes-narrow-900.png` });

await browser.close();
