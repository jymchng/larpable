/**
 * The rem-vs-px gap: Tailwind's `lg` is 64rem, `globals.css`'s phone block is `max-width:
 * 1023.98px`. At the browser's default 16 px root those are the same edge; raise the root font
 * size (an accessibility setting, not an exotic one) and they separate. In the zone between them
 * neither the `lg:` utilities nor the px phone rules apply.
 *
 * The question this answers: in that zone, can a person still reach the Processes panel? The
 * pre-fix audit found a gap at 1100 px with a 20 px root; this re-measures it against the fixed
 * code, and reports which mechanism hides what.
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5273/";
const browser = await chromium.launch();

const state = (page) =>
  page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { w: Math.round(r.width), h: Math.round(r.height), display: cs.display };
    };
    return {
      rootFontPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      viewport: window.innerWidth,
      // Which media queries are live, stated directly rather than inferred from a class.
      phoneBlockActive: window.matchMedia("(max-width: 1023.98px)").matches,
      tailwindLgActive: window.matchMedia("(min-width: 64rem)").matches,
      stage: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage") ?? null,
      toolsView: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-tools-view") ?? null,
      region: box('[data-testid="bottom-panel-region"]'),
      panel: box('[data-testid="processes-panel"]'),
      toolsMenu: box('[data-testid="tools-menu-pane"]'),
      agent: box('[data-pane="agent"]'),
    };
  });

for (const rootPx of [16, 20]) {
  for (const width of [1100, 1280, 1500]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    // Force the root font size before the app's styles resolve.
    await page.addInitScript((px) => {
      document.addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.fontSize = `${String(px)}px`;
      });
    }, rootPx);
    await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    // The band must be on for a desktop measurement to be meaningful; the sidebar route does this
    // itself, but this probe wants the geometry, not the route.
    await page.evaluate(() => {
      const current = JSON.parse(localStorage.getItem("larpable.preferences.v1") ?? "{}");
      localStorage.setItem("larpable.preferences.v1", JSON.stringify({ ...current, bottomPanelOpen: true }));
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    // Reach the view the only way a phone can, then re-open on the desktop regaining the width.
    const menuRow = page.getByTestId("tools-processes");
    if (await menuRow.isVisible().catch(() => false)) {
      await menuRow.click().catch(() => {});
      await page.waitForTimeout(800);
    } else {
      const sidebarRow = page.getByTestId("sidebar-workspace-processes");
      if (await sidebarRow.isVisible().catch(() => false)) {
        await sidebarRow.click().catch(() => {});
        await page.waitForTimeout(800);
      }
    }
    const measured = await state(page);
    console.log(
      `GAP root=${String(rootPx)}px width=${String(width)}=` + JSON.stringify(measured),
    );
    await page.screenshot({ path: `/tmp/processes-layout/gap-${String(rootPx)}px-${String(width)}.png` });
    await page.close();
  }
}

await browser.close();
