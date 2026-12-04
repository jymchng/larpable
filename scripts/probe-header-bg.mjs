/**
 * Measure the painted background of every header, on every surface, in real Chromium.
 *
 * "Transparent" is a claim about the computed colour, not about the absence of a class in the markup —
 * an ancestor or a CSS rule can paint it, and a header that is transparent on Home can be opaque in the
 * workspace. So this walks all five surfaces (`?surface=` is the app's own deep link) and reads what the
 * browser actually resolved at each header.
 *
 * ## The defect this probe had, and why it now exits non-zero
 *
 * The first version passed whenever it found no opaque header — including when it found *no header at
 * all*, which is what happened when the dev server was down. It printed "PASS: every shell-chrome header
 * paints nothing" against a blank page, and that vacuous PASS was nearly committed as evidence. A
 * measurement that cannot fail is not evidence, so:
 *
 *   - exit 0 → every header on every surface paints nothing, and at least one header was found;
 *   - exit 1 → some header paints something opaque (the reported defect);
 *   - exit 2 → BLOCKED: no header was found anywhere, so nothing was measured.
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5199/";
const SURFACES = ["landing", "projects", "workspace", "connectors", "settings"];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));

const transparent = (color) =>
  color === "transparent" || color === "rgba(0, 0, 0, 0)" || /rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(color);

/** Every visible header on the current surface, with what it paints. */
const measure = () =>
  page.evaluate(() => {
    const isTransparent = (color) =>
      color === "transparent" || color === "rgba(0, 0, 0, 0)" || /rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(color);
    return [...document.querySelectorAll("header")].map((header) => {
      const style = getComputedStyle(header);
      const box = header.getBoundingClientRect();
      return {
        surface: header.closest("[data-surface]")?.getAttribute("data-surface") ?? null,
        shellChrome: header.hasAttribute("data-shell-chrome"),
        testid: header.getAttribute("data-testid") ?? null,
        visible: box.width > 0 && box.height > 0,
        background: style.backgroundColor,
        backgroundImage: style.backgroundImage === "none" ? null : style.backgroundImage.slice(0, 60),
        backdropFilter: style.backdropFilter === "none" ? null : style.backdropFilter,
        borderBottom: `${style.borderBottomWidth} ${style.borderBottomStyle} ${style.borderBottomColor}`,
        transparent: isTransparent(style.backgroundColor) && style.backgroundImage === "none",
      };
    });
  });

let found = 0;
const opaque = [];

for (const surface of SURFACES) {
  const url = `${BASE}?surface=${surface}`;
  await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 }).catch(() => undefined);
  await page.waitForTimeout(2_500);
  const headers = await measure();
  const visible = headers.filter((header) => header.visible);
  found += visible.length;

  console.log(`\n=== ?surface=${surface} === (${String(visible.length)} visible header(s))`);
  for (const header of visible) {
    const id = header.testid ?? (header.shellChrome ? "[data-shell-chrome]" : header.surface ?? "?");
    console.log(`  ${id} bg=${header.background} img=${String(header.backgroundImage)} backdrop=${String(header.backdropFilter)} border-b=${header.borderBottom}`);
    if (!header.transparent) opaque.push({ surface, id, ...header });
  }
  if (visible.length === 0) console.log("  (no visible header on this surface)");
}

console.log("\n=== verdict ===");
if (found === 0) {
  // The failure that shipped as a PASS once. Nothing was measured, so nothing can be concluded.
  console.log("BLOCKED: no visible header was found on any surface — nothing was measured.");
  console.log("Is the dev server up? (PROBE_URL=%s)", BASE);
  await browser.close();
  process.exit(2);
}
console.log(`visible headers measured: ${found}`);
console.log(`opaque headers: ${opaque.length}`, opaque.map((header) => `${header.surface}/${header.id} ${header.background} img=${String(header.backgroundImage)} backdrop=${String(header.backdropFilter)}`));
console.log("page errors:", errors.length === 0 ? "none" : errors.slice(0, 2));
console.log(
  opaque.length === 0
    ? "PASS: every visible header on every surface paints nothing (transparent)"
    : "FAIL: a header paints a background",
);
await browser.close();
process.exit(opaque.length === 0 ? 0 : 1);
