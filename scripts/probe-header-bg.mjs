/**
 * Measure the landing header's painted background in real Chromium.
 *
 * "Transparent" is a claim about the computed colour, not about the absence of a class in the
 * markup — an ancestor or a CSS rule can paint it. So this reads what the browser actually
 * resolved at the header, its ancestors, and behind it.
 */
import { chromium } from "playwright-core";

const URL = process.env.PROBE_URL ?? "http://127.0.0.1:5199/";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));

await page.goto(URL, { waitUntil: "networkidle", timeout: 90_000 }).catch(() => undefined);
await page.waitForTimeout(4_000);

const report = await page.evaluate(() => {
  const transparent = (color) =>
    color === "transparent" || color === "rgba(0, 0, 0, 0)" || /rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(color);

  const describe = (element) => {
    if (element === null) return null;
    const style = getComputedStyle(element);
    return {
      tag: element.tagName.toLowerCase(),
      surface: element.getAttribute("data-surface") ?? null,
      shellChrome: element.hasAttribute("data-shell-chrome"),
      background: style.backgroundColor,
      backgroundImage: style.backgroundImage === "none" ? null : style.backgroundImage.slice(0, 60),
      backdropFilter: style.backdropFilter === "none" ? null : style.backdropFilter,
      borderBottom: `${style.borderBottomWidth} ${style.borderBottomStyle} ${style.borderBottomColor}`,
      transparent: transparent(style.backgroundColor) && style.backgroundImage === "none",
    };
  };

  const surfaces = [...document.querySelectorAll("[data-surface]")].map((element) => element.getAttribute("data-surface"));
  const WORKSPACE = "workspace";
  const headers = [...document.querySelectorAll("header")].map((header) => {
    const box = header.getBoundingClientRect();
    return { ...describe(header), visible: box.width > 0 && box.height > 0, top: Math.round(box.top), height: Math.round(box.height) };
  });

  // What is painted *behind* the header at its centre: walk down from the topmost element.
  const centre = document.elementFromPoint(window.innerWidth / 2, 24);
  const behindChain = [];
  for (let element = centre; element !== null && behindChain.length < 6; element = element.parentElement) {
    behindChain.push(describe(element));
  }

  return {
    surfaces,
    shellChromeHeaders: headers.filter((header) => header.shellChrome),
    allHeaders: headers,
    behindChain,
    bodyBackground: getComputedStyle(document.body).backgroundColor,
  };
});

console.log("surfaces present:", JSON.stringify(report.surfaces));
console.log("body background:", report.bodyBackground);
console.log("\n=== header[data-shell-chrome] ===");
for (const header of report.shellChromeHeaders) {
  console.log(JSON.stringify(header, null, 2));
}
console.log("\n=== all headers (visible?) ===");
for (const header of report.allHeaders) {
  console.log(`${header.tag} surface=${String(header.surface)} visible=${String(header.visible)} bg=${header.background} img=${String(header.backgroundImage)} border-b=${header.borderBottom}`);
}
console.log("\n=== painted behind the top centre ===");
for (const element of report.behindChain) {
  if (element === null) continue;
  console.log(`${element.tag} surface=${String(element.surface)} bg=${element.background} img=${String(element.backgroundImage)}`);
}

const opaqueShellHeaders = report.shellChromeHeaders.filter((header) => !header.transparent);
const opaqueVisible = report.allHeaders.filter((header) => header.visible && !header.transparent);
console.log("\n=== verdict ===");
console.log("shell-chrome headers found:", report.shellChromeHeaders.length);
console.log("opaque shell-chrome headers:", opaqueShellHeaders.length);
console.log("opaque VISIBLE headers (any kind):", opaqueVisible.length, opaqueVisible.map((h) => `${h.surface ?? "shell"} ${h.background} img=${String(h.backgroundImage)} backdrop=${String(h.backdropFilter)}`));
console.log(
  opaqueShellHeaders.length === 0
    ? "PASS: every shell-chrome header paints nothing (transparent)"
    : `FAIL: ${opaqueShellHeaders.map((header) => `${header.surface ?? "?"} ${header.background}`).join(", ")}`,
);
console.log("page errors:", errors.length === 0 ? "none" : errors.slice(0, 2));

await browser.close();
