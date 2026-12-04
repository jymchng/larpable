/**
 * Does the "known inconsistency" actually exist?
 *
 * The evidence doc records, as an open item, that "at a 20 px root font size the Tools launcher
 * row is reachable in a window narrower than 64rem while the desktop band is shown — the two
 * mechanisms disagree about which layout is active". That is a claim about a specific window range,
 * so it can be disproved rather than repeated: sweep the boundary at a 20 px root and print, for
 * every width, whether the phone launcher and the desktop band are each painted.
 *
 * The two mechanisms, stated:
 *   - the launcher section is `lg:hidden`           -> visible below min-width 64rem
 *   - the phone block is `max-width: 1023.98px`
 * Both are media queries, so both `rem`s resolve against the initial 16 px, not the root font.
 * If that reasoning is right, the two edges coincide at any root size and there is no window in
 * which both (or neither) is painted. If it is wrong, this prints the range where they diverge.
 *
 * Run: PROBE_URL=http://127.0.0.1:5281/ ../../.tooling/node/bin/node scripts/probe-launcher-boundary.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5281/";
const ROOT_PX = Number(process.env.PROBE_ROOT_PX ?? "20");
const WIDTHS = process.env.PROBE_WIDTHS
  ? process.env.PROBE_WIDTHS.split(",").map(Number)
  : [960, 1000, 1020, 1023, 1024, 1025, 1040, 1100, 1280, 1500];

const browser = await chromium.launch();

const painted = (page) =>
  page.evaluate(() => {
    const state = (sel) => {
      const el = document.querySelector(sel);
      if (el === null) return { present: false, w: 0, h: 0, display: "absent" };
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const visible = r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
      return { present: true, w: Math.round(r.width), h: Math.round(r.height), display: cs.display, visible };
    };
    return {
      rootFontPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      viewport: window.innerWidth,
      phoneBlockActive: window.matchMedia("(max-width: 1023.98px)").matches,
      lgActive: window.matchMedia("(min-width: 64rem)").matches,
      // `lg` resolved in a media query vs an element's own 64rem: these are the numbers that
      // decide the whole question.
      stage: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage") ?? null,
      toolsView: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-tools-view") ?? null,
      backBar: state('[data-testid="tools-back-bar"]'),
      launcher: state('[data-testid="tools-menu-pane"]'),
      band: state('[data-testid="bottom-panel-region"]'),
      panel: state('[data-testid="processes-panel"]'),
    };
  });

const rows = [];
for (const width of WIDTHS) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.addInitScript((px) => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.style.fontSize = `${String(px)}px`;
    });
  }, ROOT_PX);
  // Band on, and the Processes view selected, before the app reads preferences.
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    const current = JSON.parse(localStorage.getItem("larpable.preferences.v1") ?? "{}");
    localStorage.setItem(
      "larpable.preferences.v1",
      JSON.stringify({ ...current, bottomPanelOpen: true }),
    );
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2600);
  // Choose the Processes view the way each layout offers it: launcher row on a phone, sidebar
  // row on the desktop. Then measure — a click that is not offered must not be forced.
  const launcherRow = page.getByTestId("tools-processes");
  const sidebarRow = page.getByTestId("sidebar-workspace-processes");
  // The launcher only exists inside the Tools stage, so on a phone the Tools tab comes first.
  // (The first version of this probe skipped that step and reported "neither painted" for every
  // phone width — a probe error that looked exactly like a product defect. Positive control: the
  // `clicked`/`stage` values below are printed, so an unreached stage cannot pass for a finding.)
  const phoneNav = page.getByTestId("nav-tab-tools");
  let clicked = "none";
  if (await phoneNav.isVisible().catch(() => false)) {
    await phoneNav.click();
    await page.waitForTimeout(500);
  }
  const launcherOffered = await launcherRow.isVisible().catch(() => false);
  const sidebarOffered = await sidebarRow.isVisible().catch(() => false);
  if (launcherOffered) {
    await launcherRow.click();
    clicked = "launcher";
  } else if (sidebarOffered) {
    await sidebarRow.click();
    clicked = "sidebar";
  }
  await page.waitForTimeout(700);

  const m = await painted(page);
  // The question is whether a person can SEE the panel. The launcher and the desktop band are two
  // of the ways to reach it; on a phone the band is `max-lg:hidden` by design, so "band not
  // painted" is only a defect if the panel is not painted either.
  const both = m.launcher.visible && m.band.visible;
  const reachable = m.panel.visible;
  const verdict = !reachable ? "UNREACHABLE" : both ? "BOTH_PAINTED" : "ok";
  rows.push({ width, ...m, verdict });
  console.log(
    `BOUNDARY width=${String(width)} root=${String(m.rootFontPx)} verdict=${verdict} ` +
      `phoneBlock=${String(m.phoneBlockActive)} lg=${String(m.lgActive)} ` +
      `launcher=${m.launcher.display}/${String(m.launcher.visible)}(${String(m.launcher.w)}x${String(m.launcher.h)}) ` +
      `band=${m.band.display}/${String(m.band.visible)}(${String(m.band.w)}x${String(m.band.h)}) ` +
      `clicked=${clicked} stage=${String(m.stage)} view=${String(m.toolsView)} ` +
      `backBar=${m.backBar.display} panel=${m.panel.display}(${String(m.panel.w)}x${String(m.panel.h)})`,
  );
  await page.close();
}

const broken = rows.filter((r) => r.verdict !== "ok");
console.log(
  broken.length === 0
    ? `RESULT root=${String(ROOT_PX)}px: no width paints both the launcher and the desktop band, ` +
        `and none paints neither. The recorded inconsistency does not reproduce at this root size.`
    : `RESULT root=${String(ROOT_PX)}px: ${String(broken.length)} width(s) disagree — ` +
        broken.map((r) => `${String(r.width)}px=${r.verdict}`).join(", "),
);

await browser.close();
