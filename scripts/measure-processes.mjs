/**
 * Measure the Processes panel as rendered, so "ugly" becomes numbers.
 *
 * Two passes, because the earlier probe found the panel at 0x0 — which was `display:none`, not a
 * layout bug. Pass 1 opens Tools -> Processes exactly as a user would and records which ancestor
 * is hidden. Pass 2 forces the panel visible (the `bottomPanelOpen` preference) and measures the
 * real geometry: font sizes, colours, contrast, overflow, and the action row's alignment.
 *
 * Usage: node scripts/measure-processes.mjs [outDir]
 */
import { mkdirSync } from "node:fs";

import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
const outDir = process.argv[2] ?? "/tmp/processes-shots";
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
await page.goto(BASE, { waitUntil: "domcontentloaded" });

await page.getByRole("button", { name: /Terminal/i }).first().click().catch(() => {});
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
await page
  .waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 180_000 })
  .catch(() => false);

// Seed rows through the terminal (the registry tracks shells), including one that finished and one
// still running, so both affordances are exercised.
await page.evaluate(() => document.querySelector(".xterm-helper-textarea")?.focus());
await page.keyboard.type("sleep 900 & echo long-running");
await page.keyboard.press("Enter");
await page.waitForTimeout(1500);
await page.keyboard.type("echo finished-command");
await page.keyboard.press("Enter");
await page.waitForTimeout(1500);

const openProcesses = async () => {
  await page.evaluate(() => {
    const trigger = [...document.querySelectorAll("button")].find((el) => /Tools/i.test(el.textContent ?? ""));
    trigger?.click();
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelector('[data-testid="tools-processes"]')?.click());
  await page.waitForTimeout(1200);
};

await openProcesses();

/** Which ancestor of the panel is display:none, if any. */
const hiddenBy = await page.evaluate(() => {
  const panel = document.querySelector('[data-testid="processes-panel"]');
  if (panel === null) return { present: false, chain: [] };
  const chain = [];
  let node = panel;
  while (node !== null && node !== document.documentElement) {
    const cs = getComputedStyle(node);
    const r = node.getBoundingClientRect();
    chain.push({
      tag: node.tagName,
      testid: node.getAttribute("data-testid"),
      pane: node.getAttribute("data-pane"),
      display: cs.display,
      w: Math.round(r.width),
      h: Math.round(r.height),
    });
    node = node.parentElement;
  }
  return { present: true, chain };
});
console.log("PASS1_DEFAULT_PREFS=" + JSON.stringify(hiddenBy, null, 2));

const wait = (ms) => page.waitForTimeout(ms);

// Pass 2: turn the bottom panel on the way the app's own toggle does, then re-open Processes.
await page.evaluate(() => {
  const current = JSON.parse(localStorage.getItem("larpable.preferences.v1") ?? "{}");
  localStorage.setItem("larpable.preferences.v1", JSON.stringify({ ...current, bottomPanelOpen: true }));
});
await page.reload({ waitUntil: "domcontentloaded" });
await wait(3000);
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
await page
  .waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 180_000 })
  .catch(() => false);
await page.evaluate(() => document.querySelector(".xterm-helper-textarea")?.focus());
await page.keyboard.type("sleep 900 & echo long-running-b");
await page.keyboard.press("Enter");
await wait(1200);
await page.keyboard.type("echo finished-b");
await page.keyboard.press("Enter");
await wait(1500);
await openProcesses();

await page.screenshot({ path: `${outDir}/processes-forced-desktop.png` });
console.log("SHOT " + `${outDir}/processes-forced-desktop.png`);

const measure = await page.evaluate(() => {
  const px = (n) => Math.round(n * 10) / 10;
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { w: px(r.width), h: px(r.height), x: px(r.x), y: px(r.y) };
  };
  /** Relative luminance from an `oklch(...)` / `rgb(...)` computed colour, via the canvas. */
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  const luminance = (css) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    const channel = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const contrast = (a, b) => {
    const l1 = luminance(a);
    const l2 = luminance(b);
    const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  };
  const surface = (el) => {
    let node = el;
    while (node !== null) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg !== "rgba(0, 0, 0, 0)" && !bg.startsWith("oklch(0 0 0 / 0")) return bg;
      node = node.parentElement;
    }
    return getComputedStyle(document.body).backgroundColor;
  };

  const panel = document.querySelector('[data-testid="processes-panel"]');
  const rows = [...document.querySelectorAll('[data-testid="process-row"]')];
  const describe = (el) => {
    const cs = getComputedStyle(el);
    const bg = surface(el);
    return {
      text: (el.textContent ?? "").slice(0, 46),
      box: box(el),
      font: `${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily.split(",")[0].replace(/"/g, "")}`,
      weight: cs.fontWeight,
      tracking: cs.letterSpacing,
      colour: cs.color,
      contrast: contrast(cs.color, bg),
      clipped: el.scrollWidth > el.clientWidth + 1,
      truncatedText: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
      tabular: cs.fontVariantNumeric,
    };
  };

  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    panel: panel === null ? null : { box: box(panel), scrollH: panel.scrollHeight, clientH: panel.clientHeight },
    region: (() => {
      const region = document.querySelector('[data-testid="bottom-panel-region"]');
      return region === null ? null : { box: box(region), cls: region.className };
    })(),
    rowCount: rows.length,
    rows: rows.map((row) => ({
      box: box(row),
      cls: row.className,
      status: row.getAttribute("data-status"),
      kind: row.getAttribute("data-kind"),
      parts: [...row.querySelectorAll("[data-testid]")].filter((el) => el.tagName !== "LI").map(describe),
      buttons: [...row.querySelectorAll("button")].map((b) => ({
        label: (b.getAttribute("aria-label") ?? "").slice(0, 30),
        box: box(b),
        tone: b.getAttribute("data-tone"),
      })),
      buttonRowHeight: (() => {
        const group = row.querySelector("button")?.parentElement;
        return group === null ? null : box(group);
      })(),
    })),
  };
});

console.log("PASS2_FORCED=" + JSON.stringify(measure, null, 2));
await browser.close();
