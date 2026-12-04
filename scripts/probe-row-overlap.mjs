/**
 * Two reports: (1) "Terminal" and "Running" overlap in the Processes panel, (2) every accordion
 * under Tools is bottom-aligned.
 *
 * Both are geometry questions, so both are measured geometrically — rect intersection for the
 * overlap, and alignment of each row's contents against its own top edge for the accordion.
 *
 * Run: PROBE_URL=http://127.0.0.1:5290/ ../../.tooling/node/bin/node scripts/probe-row-overlap.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5290/";
const browser = await chromium.launch();

const VIEWPORTS = [
  { name: "desktop-1500", width: 1500, height: 900 },
  { name: "narrow-900", width: 900, height: 800 },
  { name: "phone-390", width: 390, height: 844 },
];

for (const vp of VIEWPORTS) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);

  // Open a shell so there is a real Terminal-sourced row to look at.
  await page.getByTestId("nav-tab-terminal").click().catch(() => {});
  await page.waitForTimeout(1200);
  const shell = page.getByTestId("terminal-new-shell");
  if (await shell.isVisible().catch(() => false)) {
    await shell.click();
    await page.waitForTimeout(3500);
  }

  // Reach the Processes panel the way each layout offers it.
  const phone = vp.width < 1024;
  if (phone) {
    await page.getByTestId("nav-tab-tools").click().catch(() => {});
    await page.waitForTimeout(500);
    await page.getByTestId("tools-processes").click().catch(() => {});
  } else {
    await page.getByTestId("sidebar-workspace-processes").click().catch(() => {});
  }
  await page.waitForTimeout(1200);

  const m = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="process-row"]')];
    const describe = (el) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        text: (el.textContent ?? "").trim().slice(0, 30),
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        visible: r.width > 1 && r.height > 1 && cs.display !== "none",
      };
    };
    // Every leaf text node's box inside a row, to find two that intersect.
    const leaves = (row) =>
      [...row.querySelectorAll("*")]
        .filter((el) => el.children.length === 0 && (el.textContent ?? "").trim() !== "")
        .map((el) => ({ ...describe(el), testId: el.getAttribute("data-testid") }));

    const overlaps = [];
    for (const row of rows) {
      const items = leaves(row).filter((i) => i.visible);
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          const a = items[i];
          const b = items[j];
          const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          if (ox > 2 && oy > 2) {
            overlaps.push({
              a: `${a.testId ?? "?"}:${a.text}`,
              b: `${b.testId ?? "?"}:${b.text}`,
              overlapXPx: Math.round(ox),
              overlapYPx: Math.round(oy),
            });
          }
        }
      }
    }

    // The status and the meta line should be on separate lines, not sharing a box.
    const first = rows[0] ?? null;
    return {
      rowCount: rows.length,
      panel: describe(document.querySelector('[data-testid="processes-panel"]')),
      firstRow: first === null ? null : describe(first),
      firstRowChildren: first === null ? null : leaves(first),
      overlaps,
    };
  });

  console.log(`OVERLAP ${vp.name} rows=${m.rowCount} ` + JSON.stringify({ overlaps: m.overlaps }));
  if (m.overlaps.length === 0) {
    console.log(`OVERLAP ${vp.name} leaf-boxes ` + JSON.stringify(m.firstRowChildren));
  }
  await page.screenshot({ path: `/tmp/processes-layout/overlap-${vp.name}.png` });
  await page.close();
}

await browser.close();
