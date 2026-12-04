/**
 * The two things the row-yields rule could plausibly have broken on a phone:
 *   1. does the Agent conversation still fill the stage (it lives in the row)?
 *   2. is the 85px above the panel really the workspace header, not dead space?
 *
 * Run: PROBE_URL=http://127.0.0.1:5282/ ../../.tooling/node/bin/node scripts/probe-phone-sanity.mjs
 */
import { chromium } from "playwright-core";
const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5282/";
const browser = await chromium.launch();

// 1. Agent stage on a phone: the row must still be the thing that fills the screen.
{
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  const m = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="panes-row"]');
    const agent = document.querySelector('[data-pane="agent"]');
    const r = el?.getBoundingClientRect();
    const a = agent?.getBoundingClientRect();
    return {
      stage: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage"),
      row: el === null || r === undefined ? null : { display: getComputedStyle(el).display, h: Math.round(r.height) },
      agent: agent === null || a === undefined ? null : { display: getComputedStyle(agent).display, h: Math.round(a.height) },
      viewportH: window.innerHeight,
    };
  });
  const ok = m.row !== null && m.row.display !== "none" && m.row.h > m.viewportH * 0.6;
  console.log(`SANITY agent-stage row=${JSON.stringify(m.row)} agent=${JSON.stringify(m.agent)} viewportH=${String(m.viewportH)} verdict=${ok ? "row still fills the stage" : "ROW COLLAPSED — regression"}`);
  await page.close();
}

// 2. What is the 85px above the panel, in the processes view?
{
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  await page.getByTestId("nav-tab-tools").click();
  await page.waitForTimeout(500);
  await page.getByTestId("tools-processes").click();
  await page.waitForTimeout(700);
  const m = await page.evaluate(() => {
    const main = document.querySelector('[data-testid="main-panes"]');
    const region = document.querySelector('[data-testid="bottom-panel-region"]');
    const mainRect = main?.getBoundingClientRect();
    const regionRect = region?.getBoundingClientRect();
    // What actually paints in the gap: report the element at that point.
    const probeY = (regionRect?.top ?? 0) - 40;
    const at = document.elementFromPoint(190, Math.max(0, probeY));
    return {
      mainTop: Math.round(mainRect?.top ?? 0),
      regionTop: Math.round(regionRect?.top ?? 0),
      mainH: Math.round(mainRect?.height ?? 0),
      regionH: Math.round(regionRect?.height ?? 0),
      elementInGap: at === null ? null : `${at.tagName.toLowerCase()}.${String(at.className).slice(0, 60)}`,
      gapText: at === null ? null : (at.textContent ?? "").trim().slice(0, 40),
    };
  });
  console.log(`SANITY gap-above-panel ` + JSON.stringify(m));
  await page.close();
}
await browser.close();
