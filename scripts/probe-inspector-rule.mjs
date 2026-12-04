/**
 * Is the inspector split rule still attached to anything?
 *
 * `globals.css` recomputes the agent pane's basis when the inspector is open, so a 1024px window
 * does not leave the preview a 150px strip. It was written as `[data-inspector-open="true"] >
 * [data-pane="agent"]` — a direct child of `main`. The panes moved one level down into
 * `[data-testid="panes-row"]`, which makes that combinator match nothing. This measures both forms
 * rather than reasoning about it.
 *
 * Run: PROBE_URL=http://127.0.0.1:5281/ ../../.tooling/node/bin/node scripts/probe-inspector-rule.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5281/";
const browser = await chromium.launch();

for (const width of [1024, 1280, 1500]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  // The inspector is a *preference*, not a stage: `inspectorVisible` comes from
  // `preferences.inspectorOpen`, so it is set before the app reads it. (Clicking a sidebar row
  // cannot open it — the first version of this probe clicked a test-id that does not exist and
  // measured the rule with the inspector shut, which proves nothing: `agentBasis: "50%"` is the
  // correct value when the rule is inactive.)
  await page.evaluate(() => {
    const current = JSON.parse(localStorage.getItem("larpable.preferences.v1") ?? "{}");
    localStorage.setItem("larpable.preferences.v1", JSON.stringify({ ...current, inspectorOpen: true }));
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  // Positive control: if the inspector did not open, the numbers below are meaningless.
  const open = await page.evaluate(
    () => document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-inspector-open"),
  );
  if (open !== "true") {
    console.log(`INSPECT width=${String(width)} CONTROL_FAILED inspectorOpen=${String(open)} — not measuring`);
    await page.close();
    continue;
  }

  const m = await page.evaluate(() => {
    const main = document.querySelector('[data-testid="main-panes"]');
    const agent = document.querySelector('[data-pane="agent"]');
    const preview = document.querySelector('[data-pane="preview"]');
    const box = (el) => (el === null ? null : Math.round(el.getBoundingClientRect().width));
    return {
      inspectorOpen: main?.getAttribute("data-inspector-open") ?? null,
      stage: main?.getAttribute("data-stage") ?? null,
      // The two forms, counted against the live DOM.
      oldFormMatches: document.querySelectorAll('[data-inspector-open="true"] > [data-pane="agent"]').length,
      newFormMatches: document.querySelectorAll(
        '[data-inspector-open="true"] > [data-testid="panes-row"] > [data-pane="agent"]',
      ).length,
      agentBasis: agent === null ? null : getComputedStyle(agent).flexBasis,
      agentShare: agent === null ? null : getComputedStyle(agent).getPropertyValue("--agent-share").trim(),
      agentW: box(agent),
      previewW: box(preview),
    };
  });
  console.log(`INSPECT width=${String(width)} ` + JSON.stringify(m));
  await page.close();
}
await browser.close();
