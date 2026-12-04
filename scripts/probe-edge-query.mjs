/**
 * Which media query is actually the edge, at a raised root font size?
 *
 * The previous probe reported `phoneBlockActive: false` at 1100 px with a 20 px root yet the
 * region was still painted — which contradicts the obvious explanation (max-lg is rem-based too,
 * so it should hide). Rather than reason about cascade order, ask the browser which queries match
 * and which declaration wins.
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5273/";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });

await page.addInitScript(() => {
  document.addEventListener("DOMContentLoaded", () => {
    document.documentElement.style.fontSize = "20px";
  });
});
await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await page.evaluate(() => {
  const current = JSON.parse(localStorage.getItem("larpable.preferences.v1") ?? "{}");
  localStorage.setItem("larpable.preferences.v1", JSON.stringify({ ...current, bottomPanelOpen: true }));
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await page.getByTestId("sidebar-workspace-processes").click().catch(() => {});
await page.waitForTimeout(1200);

const report = await page.evaluate(() => {
  const queries = {
    "phone block (max-width: 1023.98px)": "(max-width: 1023.98px)",
    "tailwind max-lg (max-width: 63.999rem)": "(max-width: 63.999rem)",
    "tailwind lg (min-width: 64rem)": "(min-width: 64rem)",
    "rem 64 = px?": "(min-width: 64rem) and (max-width: 1280px)",
  };
  const matches = Object.fromEntries(
    Object.entries(queries).map(([label, query]) => [label, window.matchMedia(query).matches]),
  );
  const region = document.querySelector('[data-testid="bottom-panel-region"]');
  const cs = getComputedStyle(region);
  const r = region.getBoundingClientRect();
  return {
    viewport: window.innerWidth,
    rootFontPx: getComputedStyle(document.documentElement).fontSize,
    matches,
    // 64rem in CSS px, as the browser computes it.
    sixtyFourRemPx: (() => {
      const probe = document.createElement("div");
      probe.style.width = "64rem";
      probe.style.position = "absolute";
      document.body.append(probe);
      const px = probe.getBoundingClientRect().width;
      probe.remove();
      return Math.round(px);
    })(),
    region: { display: cs.display, w: Math.round(r.width), h: Math.round(r.height) },
    tailwindClassesOnRegion: region.className,
  };
});

console.log("EDGE=" + JSON.stringify(report, null, 1));
await browser.close();
