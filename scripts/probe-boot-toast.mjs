/**
 * What does the app actually say while the machine boots? Measured, not asserted from source.
 *
 * Navigates to the workspace (which asks the machine to boot), then reads every toast message and its
 * tone class from the live DOM over several seconds. Exits non-zero if the kernel's boot chain leaks
 * into any toast, and exits 2 if no toast was observed at all (a measurement that found nothing cannot
 * conclude anything).
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5199/";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

await page.goto(`${BASE}?surface=workspace`, { waitUntil: "networkidle", timeout: 90_000 }).catch(() => undefined);

const seen = new Map();
for (let tick = 0; tick < 12; tick += 1) {
  await page.waitForTimeout(1_000);
  const now = await page.evaluate(() => {
    // A Sonner-style toast region: any element with role=status carrying text, plus data-tone.
    const nodes = [...document.querySelectorAll("[data-sonner-toast], [role='status'], [data-toast]")];
    return nodes
      .map((node) => ({
        text: (node.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
        tone: node.getAttribute("data-tone") ?? node.getAttribute("data-type") ?? null,
      }))
      .filter((toast) => toast.text.length > 0);
  });
  for (const toast of now) seen.set(`${String(toast.tone)}|${toast.text}`, toast);
}

const toasts = [...seen.values()];
console.log("distinct toasts observed:", toasts.length);
for (const toast of toasts) console.log(`  [${String(toast.tone)}] ${toast.text}`);

const leaked = toasts.filter((toast) => /Booting debian|compiled|Verifying shell|Starting the Linux machine/i.test(toast.text));
const booting = toasts.filter((toast) => /Preparing systems/i.test(toast.text));

if (toasts.length === 0) {
  console.log("BLOCKED: no toast was observed, so nothing can be concluded (is the app serving?)");
  await browser.close();
  process.exit(2);
}
console.log("\nleaked boot-chain words:", leaked.length, leaked.map((t) => t.text));
console.log("'Preparing systems' toasts:", booting.length, booting.map((t) => `[${String(t.tone)}] ${t.text}`));
console.log(
  leaked.length === 0 ? "PASS: no toast narrates the boot chain" : "FAIL: a toast narrates the boot chain",
);
await browser.close();
process.exit(leaked.length === 0 ? 0 : 1);
