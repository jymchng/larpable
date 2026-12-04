/**
 * Does the phone's Process manager get the whole stage, or half of it with a blank top?
 *
 * A design review reported "~380 px of blank stage above a half-height panel" at 390x844. The
 * claim is checkable: measure the row wrapper and the band, and how much of the stage the panel
 * actually fills. Run before and after the rule that makes the row yield when its view lives
 * entirely in the band.
 *
 * Run: PROBE_URL=http://127.0.0.1:5282/ ../../.tooling/node/bin/node scripts/probe-phone-band-split.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5282/";
const VIEWPORTS = [
  { name: "phone-390", width: 390, height: 844 },
  { name: "phone-landscape", width: 844, height: 390 },
  { name: "narrow-900", width: 900, height: 700 },
];

const browser = await chromium.launch();

for (const vp of VIEWPORTS) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  const nav = page.getByTestId("nav-tab-tools");
  const navVisible = await nav.isVisible().catch(() => false);
  if (navVisible) {
    await nav.click();
    await page.waitForTimeout(500);
  }
  const row = page.getByTestId("tools-processes");
  const rowVisible = await row.isVisible().catch(() => false);
  if (rowVisible) {
    await row.click();
    await page.waitForTimeout(700);
  }

  const m = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        y: Math.round(r.y),
        h: Math.round(r.height),
        w: Math.round(r.width),
        display: cs.display,
      };
    };
    const main = document.querySelector('[data-testid="main-panes"]');
    return {
      stage: main?.getAttribute("data-stage") ?? null,
      toolsView: main?.getAttribute("data-tools-view") ?? null,
      main: rect('[data-testid="main-panes"]'),
      panesRow: rect('[data-testid="panes-row"]'),
      region: rect('[data-testid="bottom-panel-region"]'),
      panel: rect('[data-testid="processes-panel"]'),
    };
  });

  // The positive control: if the route was never taken, "row is absent" means nothing.
  const routed = m.stage === "tools" && m.toolsView === "processes" && m.panel !== null && m.panel.h > 10;
  if (!routed) {
    console.log(`SPLIT ${vp.name} CONTROL_FAILED ` + JSON.stringify(m));
    await page.close();
    continue;
  }

  // How much of the stage the panel fills, and how much stage sits blank above it.
  const stageTop = m.main === null ? 0 : m.main.y;
  const stageH = m.main === null ? 0 : m.main.h;
  const panelTop = m.panel === null ? 0 : m.panel.y;
  const blankAbove = Math.max(0, panelTop - stageTop);
  console.log(
    `SPLIT ${vp.name} ` +
      `row=${m.panesRow === null ? "absent" : `${m.panesRow.display} ${String(m.panesRow.h)}px`} ` +
      `panel=${String(m.panel?.h)}px blankAbove=${String(blankAbove)}px ` +
      `stageH=${String(stageH)} fill=${String(stageH === 0 ? 0 : Math.round(((m.panel?.h ?? 0) / stageH) * 100))}%`,
  );
  await page.screenshot({ path: `/tmp/processes-layout/split-${vp.name}.png` });
  await page.close();
}

await browser.close();
