import { chromium } from "playwright-core";
const BASE = "http://127.0.0.1:5281/";
const browser = await chromium.launch();
for (const width of [390, 760, 1023]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  const nav = page.getByTestId("nav-tab-tools");
  const navVisible = await nav.isVisible().catch(() => false);
  if (navVisible) await nav.click();
  await page.waitForTimeout(600);
  const m = await page.evaluate(() => {
    const s = (sel) => { const el = document.querySelector(sel); if (!el) return "absent";
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return `${cs.display} ${Math.round(r.width)}x${Math.round(r.height)}`; };
    return { stage: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage"),
             view: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-tools-view"),
             launcher: s('[data-testid="tools-menu-pane"]'),
             processesRow: s('[data-testid="tools-processes"]') };
  });
  console.log(`CTL width=${width} navVisible=${navVisible} stage=${m.stage} view=${m.view} launcher=${m.launcher} processesRow=${m.processesRow}`);
  await page.close();
}
await browser.close();
