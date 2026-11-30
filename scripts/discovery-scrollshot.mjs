#!/usr/bin/env node
// discovery-scrollshot: checkpoint screenshots for pages that scroll in an INNER
// container (Larpable's landing is a pane inside the app shell; `window.scrollY`
// never moves). It is the Scrolltide skill's `scripts/scrollshot.mjs` adapted at
// exactly one point — the scroll driver — so the checkpoint discipline (step in
// half-screen increments, settle, shoot, compare hashes, probe sideways/fonts/
// ground/errors) stays the skill's own.
//
//   node scripts/discovery-scrollshot.mjs <url | folder> [out-dir] [options]
//
//   --stops 0,10,20,...        checkpoints, as % of the CONTAINER's scrollable height
//   --selector [data-testid="landing-surface"]   the scroll container
//   --wait 900                 ms to settle at each checkpoint
//   --settle 1500              ms after load before the first checkpoint
//   --only desktop|mobile      one viewport instead of both
//   --reduced                  also run a prefers-reduced-motion pass
//
// Exit code 1 when something blocking turned up.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};
const SWITCHES = new Set(["--reduced"]);
const positional = argv.filter(
  (a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--") && !SWITCHES.has(argv[i - 1])),
);
const target = positional[0];
if (!target) {
  console.log("usage: node scripts/discovery-scrollshot.mjs <url|folder> [out-dir] [--stops ...] [--selector css] [--only desktop|mobile] [--reduced]");
  process.exit(2);
}
const outDir = resolve(positional[1] ?? "shots");
const stops = flag("stops", "0,10,20,30,40,50,60,70,80,90,100").split(",").map(Number).filter((n) => n >= 0 && n <= 100);
const wait = Number(flag("wait", 900));
const settle = Number(flag("settle", 1500));
const only = flag("only", "");
const selector = flag("selector", '[data-testid="landing-surface"]');
const reduced = argv.includes("--reduced");

const VIEWS = [
  { name: "desktop", viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
  { name: "mobile", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
].filter((v) => !only || v.name === only);

async function loadChromium() {
  const bases = [join(process.cwd(), "noop.js"), import.meta.url];
  for (const base of bases) {
    for (const name of ["playwright", "playwright-core"]) {
      try {
        const mod = await import(pathToFileURL(createRequire(base).resolve(name)).href);
        const chromium = mod.chromium ?? mod.default?.chromium;
        if (chromium) return chromium;
      } catch {}
    }
  }
  return null;
}

/* -------------------------------------------------------- in-page probes */

const pad = (n) => String(n).padStart(3, "0");
const sha = (buf) => createHash("sha1").update(buf).digest("hex");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Scroll the INNER container the way scrollshot.mjs scrolls the window. */
const SCROLL_CONTAINER = ({ selector: sel, to }) => {
  const el = document.querySelector(sel);
  if (el === null) throw new Error(`scroll container not found: ${sel}`);
  return new Promise((done) => {
    const from = el.scrollTop;
    const max = el.scrollHeight - el.clientHeight;
    const steps = Math.max(1, Math.min(60, Math.ceil(Math.abs(to - from) / (el.clientHeight * 0.5))));
    let i = 0;
    const step = () => {
      i += 1;
      el.scrollTop = from + ((to - from) * i) / steps;
      if (i >= steps) requestAnimationFrame(() => requestAnimationFrame(done));
      else requestAnimationFrame(step);
    };
    if (max <= 0) return done();
    step();
  });
};

const PROBE = (sel) => {
  const el = document.querySelector(sel);
  const family = (f) => f.family.replace(/["']/g, "");
  const loadedFonts = [...new Set([...document.fonts].filter((f) => f.status === "loaded").map(family))];
  const declaredFonts = new Set([...document.fonts].map(family));
  const h1 = document.querySelector("h1");
  const h1Font = h1 ? getComputedStyle(h1).fontFamily.split(",")[0].replace(/["']/g, "").trim() : null;
  const generic = ["serif", "sans-serif", "monospace", "system-ui", "cursive", "fantasy", "ui-sans-serif", "ui-serif", "ui-monospace"];
  const elRect = el?.getBoundingClientRect();
  const visible = el !== null && elRect.height > 100;
  // Sideways probe inside the container (the page itself never scrolls).
  const vw = document.documentElement.clientWidth;
  let sideways = false;
  let culprits = [];
  if (visible) {
    sideways = el.scrollWidth > el.clientWidth + 1;
    if (sideways) {
      culprits = [...el.querySelectorAll("*")]
        .filter((c) => c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().right > elRect.right + 1)
        .slice(0, 6)
        .map((c) => c.tagName.toLowerCase() + "." + String(c.className).split(/\s+/).slice(0, 2).join("."));
    }
  }
  return {
    containerFound: el !== null,
    containerVisible: visible,
    scrollHeight: el ? el.scrollHeight : 0,
    clientHeight: el ? el.clientHeight : 0,
    scrollTop: el ? el.scrollTop : 0,
    loadedFonts,
    h1: h1 ? { text: h1.textContent.trim().slice(0, 80), font: h1Font, fontDeclared: declaredFonts.has(h1Font), fontLoaded: generic.includes(h1Font) || loadedFonts.includes(h1Font) } : null,
    sideways: { sideways, culprits },
    brokenImages: [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.src).map((i) => i.src.slice(-120)),
    ground: { html: getComputedStyle(document.documentElement).backgroundColor, body: getComputedStyle(document.body).backgroundColor },
  };
};

/* ------------------------------------------------------------ one viewport */

async function run(browser, url, view, { stopsFor, motion, label }) {
  const context = await browser.newContext({
    viewport: view.viewport,
    isMobile: view.isMobile,
    hasTouch: view.hasTouch,
    deviceScaleFactor: 1,
    reducedMotion: motion,
  });
  const page = await context.newPage();
  const log = { consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [], abortedRequests: 0 };
  const favicon = (u) => /\/favicon\.ico(\?|$)/.test(u ?? "");
  page.on("console", (m) => m.type() === "error" && !favicon(m.location()?.url) && log.consoleErrors.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => log.pageErrors.push(String(e.message).slice(0, 300)));
  page.on("requestfailed", (r) => {
    const why = r.failure()?.errorText ?? "failed";
    // The machine's boot fetch streams the distro image; an aborted range request is
    // the page closing mid-stream, not a broken asset (same rule as the skill's script).
    if (why.includes("ERR_ABORTED")) log.abortedRequests += 1;
    else if (!favicon(r.url())) log.failedRequests.push(`${why} ${r.url().slice(0, 160)}`);
  });
  page.on("response", (r) => r.status() >= 400 && !favicon(r.url()) && log.httpErrors.push(`${r.status()} ${r.url().slice(0, 160)}`));

  const shots = [];
  await page.goto(url, { waitUntil: "commit", timeout: 45000 });
  await page.waitForLoadState("load", { timeout: 45000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await pause(settle);

  // Re-measure before every stop: a late layout settle (font swap, boot state)
  // can change the container's scrollable height after load, and a stale max
  // would both aim wrong and report false "could not scroll" notes.
  const measureMax = () =>
    page.evaluate(
      (sel) => {
        const el = document.querySelector(sel);
        return el ? Math.max(0, el.scrollHeight - el.clientHeight) : 0;
      },
      selector,
    );
  let previous = null;
  for (const s of stopsFor) {
    const max = await measureMax();
    const y = Math.round((max * s) / 100);
    await page.evaluate(SCROLL_CONTAINER, { selector, to: y });
    await pause(wait);
    const at = await page.evaluate((sel) => document.querySelector(sel)?.scrollTop ?? 0, selector);
    // The bottom can settle under us between the measure and the scroll; judge
    // "reached" against the height as it is NOW.
    const nowMax = await measureMax();
    const target = Math.min(y, nowMax);
    const file = join(outDir, `${label}-${pad(s)}.png`);
    const buf = await page.screenshot({ path: file });
    const hash = sha(buf);
    shots.push({ stop: `${s}%`, file, scrollTop: at, reached: Math.abs(at - target) <= Math.max(4, nowMax * 0.01), sameAsPrevious: previous !== null && hash === previous });
    previous = hash;
  }

  const probe = await page.evaluate(PROBE, selector);
  await context.close();
  return { viewport: `${view.viewport.width}x${view.viewport.height}`, motion, shots, ...probe, ...log };
}

/* ---------------------------------------------------------------- main */

const chromium = await loadChromium();
if (!chromium) {
  console.error("playwright-core not resolvable from this project.");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const url = /^https?:\/\//.test(target) ? target : null;
let server = null;
let page0 = null;
if (url === null) {
  // Serve the folder statically (the built dist/), with SPA fallback to index.html.
  const http = await import("node:http");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const base = resolve(target);
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2", ".map": "application/json", ".txt": "text/plain" };
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://local").pathname);
    let file = path.resolve(base, "." + p);
    if (existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!existsSync(file) && !path.extname(p)) file = path.join(base, "index.html");
    if (!existsSync(file)) return res.writeHead(404).end();
    const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  page0 = `http://127.0.0.1:${server.address().port}/`;
} else {
  page0 = url;
}

const report = { target: page0, at: new Date().toISOString(), stops, views: {} };
let browser;
try {
  browser = await chromium.launch();
  for (const view of VIEWS) report.views[view.name] = await run(browser, page0, view, { stopsFor: stops, motion: "no-preference", label: view.name });
  if (reduced) report.views.reduced = await run(browser, page0, VIEWS[0], { stopsFor: [0, 50, 100], motion: "reduce", label: "reduced" });
} finally {
  await browser?.close();
  server?.close();
}
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));

/* ------------------------------------------------------------ summary */

const blocking = [];
const notes = [];
for (const [name, v] of Object.entries(report.views)) {
  const tag = `[${name}]`;
  if (!v.containerFound) blocking.push(`${tag} scroll container ${selector} not found`);
  else if (!v.containerVisible) blocking.push(`${tag} scroll container not visible`);
  if (v.pageErrors.length) blocking.push(`${tag} ${v.pageErrors.length} script error(s): ${v.pageErrors[0]}`);
  if (v.consoleErrors.length) blocking.push(`${tag} ${v.consoleErrors.length} console error(s): ${v.consoleErrors[0]}`);
  if (v.failedRequests.length) blocking.push(`${tag} ${v.failedRequests.length} failed request(s): ${v.failedRequests[0]}`);
  if (v.httpErrors.length) blocking.push(`${tag} ${v.httpErrors.length} HTTP error(s): ${v.httpErrors[0]}`);
  if (v.brokenImages.length) blocking.push(`${tag} ${v.brokenImages.length} broken image(s): ${v.brokenImages[0]}`);
  if (v.sideways.sideways) blocking.push(`${tag} the container scrolls sideways; culprits: ${v.sideways.culprits.join("; ")}`);
  if (v.h1 && !v.h1.fontLoaded && v.h1.fontDeclared) blocking.push(`${tag} h1's web font "${v.h1.font}" never loaded`);
  const same = v.shots.filter((s) => s.sameAsPrevious).map((s) => s.stop);
  if (same.length) notes.push(`${tag} identical to the previous checkpoint at ${same.join(", ")}: a stage that should move may be stuck`);
  const missed = v.shots.filter((s) => s.reached === false).map((s) => s.stop);
  if (missed.length) notes.push(`${tag} could not scroll to ${missed.join(", ")}`);
  if (/rgba\(0, 0, 0, 0\)|transparent/.test(v.ground.html) && /rgba\(0, 0, 0, 0\)|transparent/.test(v.ground.body)) notes.push(`${tag} no background colour on html/body`);
}

console.log(`\ndiscovery-scrollshot  ${page0}`);
const d = report.views.desktop ?? report.views.mobile;
if (d) {
  console.log(`container ${d.clientHeight}px visible of ${d.scrollHeight}px  ·  ${(d.scrollHeight / d.clientHeight).toFixed(1)} screens  ·  h1 "${d.h1?.text}" in ${d.h1?.font} (loaded: ${d.h1?.fontLoaded})`);
  console.log(`fonts loaded: ${d.loadedFonts.join(", ") || "none"}`);
}
console.log(`\nshots in ${outDir}`);
for (const [name, v] of Object.entries(report.views)) console.log(`  ${name.padEnd(8)} ${v.shots.map((s) => s.file.split("/").pop()).join("  ")}`);
console.log(blocking.length ? `\nBLOCKING (${blocking.length})\n  ${blocking.join("\n  ")}` : "\nnothing blocking");
if (notes.length) console.log(`\nnotes\n  ${notes.join("\n  ")}`);
process.exit(blocking.length ? 1 : 0);
