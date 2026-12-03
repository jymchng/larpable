/**
 * Does an icon button in the preview chrome actually paint a focus ring?
 *
 * The audit test (`tests/icon-buttons.test.tsx`) checks the *class attribute* for
 * `focus-visible:ring`. That is the right guard for a source sweep, but it cannot tell whether the
 * class does anything: a ring token that no CSS rule matches, or a rule overridden by a later
 * `outline: none`, passes the string check and shows a keyboard user nothing.
 *
 * So this measures the computed style after focusing the control with the keyboard, which is the
 * only way `:focus-visible` matches.
 */
import { chromium } from "playwright-core";

const URL = process.env.PROBE_URL ?? "http://127.0.0.1:5199/";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(URL, { waitUntil: "networkidle", timeout: 90_000 }).catch(() => undefined);
await page.waitForTimeout(3_500);

/**
 * The computed focus indicator of one control, reached by pressing Tab.
 *
 * `element.focus()` from script does NOT match `:focus-visible` in Chromium when the last input was
 * a pointer, so a scripted focus reports no ring even when the ring works — the first version of
 * this probe produced two false failures that way. Pressing Tab is the only honest test.
 */
async function measure(selector) {
  // Start from the top of the document so the Tab order is deterministic.
  await page.evaluate(() => {
    document.body.setAttribute("tabindex", "-1");
    document.body.focus();
    document.body.removeSelection?.();
  });
  let reached = false;
  for (let i = 0; i < 400; i += 1) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(
      (sel) => document.activeElement !== null && document.activeElement.matches(sel),
      selector,
    );
    if (reached) break;
  }
  return page.evaluate((args) => {
    const [sel, wasReached] = args;
    const element = document.querySelector(sel);
    if (element === null) return { found: false };
    if (!wasReached) return { found: false, unreachable: true };
    const style = getComputedStyle(element);
    return {
      found: true,
      matchesFocusVisible: element.matches(":focus-visible"),
      boxShadow: style.boxShadow,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
    };
  }, [selector, reached]);
}

// Tab into the preview chrome rather than calling focus() blind: a synthetic focus still triggers
// :focus-visible for a keyboard-reachable control, but pressing Tab proves it is reachable at all.
const results = {};
for (const selector of [
  '[data-testid="preview-copy-url"]',
  '[data-testid="preview-tab-new"]',
  '[data-testid="preview-tab-close"]',
]) {
  results[selector] = await measure(selector);
}

console.log(JSON.stringify(results, null, 2));

let failures = 0;
let checked = 0;
for (const [selector, result] of Object.entries(results)) {
  if (!result.found) {
    console.log(`${selector}: NOT REACHED — ${result.unreachable === true ? "not in the Tab order" : "not rendered"}`);
    continue;
  }
  checked += 1;
  // A ring is either a box-shadow or a non-zero outline. Both are how the two component families
  // in this app paint one, and either is a visible indicator.
  const hasShadow = result.boxShadow !== "none" && result.boxShadow.trim() !== "";
  const hasOutline = result.outlineStyle !== "none" && parseFloat(result.outlineWidth) > 0;
  const ok = result.matchesFocusVisible && (hasShadow || hasOutline);
  console.log(
    `${selector}: focus-visible=${String(result.matchesFocusVisible)} shadow=${hasShadow ? "yes" : "no"} outline=${hasOutline ? `${result.outlineWidth} ${result.outlineStyle}` : "no"} → ${ok ? "PASS" : "FAIL"}`,
  );
  if (!ok) failures += 1;
}

if (checked === 0) {
  // The trap this probe exists to avoid: reporting PASS because nothing was measured. The preview
  // chrome only renders once a preview exists, which needs a guest, so on a bare landing page the
  // honest answer is "not verified here" — not "every control is fine".
  console.log("BLOCKED: no preview chrome on screen, so nothing was measured. Open a preview first.");
  process.exitCode = 2;
} else if (failures === 0) {
  console.log(`PASS: ${String(checked)} control(s) paint an indicator`);
} else {
  console.log(`FAIL: ${String(failures)} of ${String(checked)} measured control(s) have no indicator`);
  process.exitCode = 1;
}
await browser.close();
