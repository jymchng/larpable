import { chromium } from "playwright-core";
const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
await p.goto(BASE, { waitUntil: "domcontentloaded" });
await p.getByRole("button", { name: /Terminal/i }).first().click().catch(() => {});
await p.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60000 }).catch(() => {});
const ready = await p.waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 180000 }).then(() => true).catch(() => false);
console.log("READY=" + ready);
await p.evaluate(() => document.querySelector('[data-testid="sidebar-workspace-preview"]')?.click());
await p.waitForTimeout(1500);
await p.evaluate(() => document.querySelector('[data-testid="preview-install-build"]')?.click());
for (let i = 0; i < 14; i++) {
  await p.waitForTimeout(15000);
  const s = await p.evaluate(() => ({
    iframes: document.querySelectorAll("iframe").length,
    pane: (document.querySelector('[data-testid="preview-pane"]')?.innerText ?? "").slice(0, 200).replace(/\n+/g, " | "),
    build: (document.querySelector('[data-testid="build-output"]')?.innerText ?? "").slice(0, 200).replace(/\n+/g, " | "),
  }));
  console.log(`t+${(i + 1) * 15}s ` + JSON.stringify(s));
  if (s.iframes > 0) break;
}
await b.close();
