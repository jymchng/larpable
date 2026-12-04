// Negative control: prove the probe's verdict can go red, by painting a header before measuring.
import { chromium } from "playwright-core";
const BASE = "http://127.0.0.1:5199/";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}?surface=landing`, { waitUntil: "networkidle", timeout: 90_000 });
await page.waitForTimeout(2000);
// Paint the shell header the way a regression would (a stray bg-* class or a rule).
await page.evaluate(() => {
  for (const h of document.querySelectorAll("header")) h.style.backgroundColor = "rgb(30, 30, 30)";
});
const opaque = await page.evaluate(() => [...document.querySelectorAll("header")]
  .filter((h) => { const r = h.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
  .filter((h) => { const s = getComputedStyle(h); return !(s.backgroundColor === "rgba(0, 0, 0, 0)"); }).length);
console.log("visible headers now opaque:", opaque, opaque > 0 ? "-> probe would FAIL (correct)" : "-> probe is blind (BAD)");
await browser.close();
