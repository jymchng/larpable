/**
 * "Under Tools, all the accordions are bottom aligned."
 *
 * Measures where each Tools launcher row sits inside the menu, and where the menu's content sits
 * inside its pane: a row is bottom-aligned if the space above the first row is large and the space
 * below the last is ~0.
 *
 * Run: PROBE_URL=http://127.0.0.1:5290/ ../../.tooling/node/bin/node scripts/probe-tools-menu-align.mjs
 */
import { chromium } from "playwright-core";
const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5290/";
const browser = await chromium.launch();

for (const vp of [{ n: "phone-390", w: 390, h: 844 }, { n: "narrow-900", w: 900, h: 800 }, { n: "phone-landscape", w: 844, h: 390 }]) {
  const page = await browser.newPage({ viewport: { width: vp.w, height: vp.h } });
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  const nav = page.getByTestId("nav-tab-tools");
  const navVisible = await nav.isVisible().catch(() => false);
  if (navVisible) { await nav.click(); await page.waitForTimeout(700); }

  const m = await page.evaluate(() => {
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
      return { y: Math.round(r.y), h: Math.round(r.height), w: Math.round(r.width) }; };
    const pane = document.querySelector('[data-testid="tools-menu-pane"]');
    const menu = pane?.firstElementChild ?? null;
    const rows = [...document.querySelectorAll('[data-testid^="tools-"]')].filter((el) => el.tagName === "BUTTON");
    const rowBoxes = rows.map((el) => ({ id: el.getAttribute("data-testid"), ...box(el) }));
    const paneBox = box(pane);
    const menuBox = box(menu);
    return {
      stage: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage"),
      view: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-tools-view"),
      paneBox, menuBox,
      menuClass: menu?.className ?? null,
      paneClass: pane?.className ?? null,
      rows: rowBoxes,
      spaceAboveFirst: rowBoxes.length && paneBox && menuBox ? rowBoxes[0].y - (menuBox.y) : null,
      spaceBelowLast: rowBoxes.length && paneBox ? (menuBox.y + menuBox.h) - (rowBoxes.at(-1).y + rowBoxes.at(-1).h) : null,
    };
  });
  console.log(`TOOLSALIGN ${vp.n} ` + JSON.stringify(m));
  await page.screenshot({ path: `/tmp/processes-layout/toolsalign-${vp.n}.png` });
  await page.close();
}
await browser.close();
