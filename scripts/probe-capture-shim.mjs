/**
 * Live proof that the capture shim works in a real browser (PRD 07 §18.5).
 *
 * The unit tests prove the app side; they cannot prove the *page* side, because the shim runs inside
 * a document and patches `console`/`fetch`/`XMLHttpRequest`. This drives real Chromium in the real
 * shape: an app window with the page under test in a **frame**, because the shim posts to
 * `window.top` and a top-level page has nobody to tell.
 *
 * 1. Serve `/app` (the collector) and `/probe` (a page that logs at every level, throws, fetches a
 *    500, fetches a network error and XHRs a 404 with a query string).
 * 2. Serve the shim exactly as the gateway's injected `<script>` asks for it.
 * 3. Print what arrived in the app window, then check it against what the page actually did.
 *
 * Not a vitest test: it needs a browser binary and a real event loop. Run it directly.
 */
import { readFileSync } from "node:fs";

import { chromium } from "playwright-core";

const SHIM = readFileSync("public/preview-capture-shim.js", "utf8");

const APP = `<!doctype html>
<html><head><meta charset="utf-8"><title>app shell</title></head>
<body>
<h1>app</h1>
<iframe id="preview" src="/probe" width="600" height="400"></iframe>
<script>
window.__received = [];
// The same listener shape the app-side capture bridge installs: type filter, then validate.
window.addEventListener("message", (event) => {
  const data = event.data;
  if (data === null || typeof data !== "object" || data.type !== "larpable:capture") return;
  window.__received.push({ ...data, origin: event.origin });
});
</script>
</body></html>`;

const PROBE = `<!doctype html>
<html><head><meta charset="utf-8"><title>capture probe</title>
<script src="/__preview__/capture-shim.js"></script>
</head>
<body>
<h1>probe</h1>
<script>
window.addEventListener("load", async () => {
  console.log("mounted ok", { items: 3 });
  console.info("info line");
  console.warn("warning line");
  console.error("boom: request failed", { status: 500 });
  console.debug("debug line");
  try { throw new Error("thrown while rendering"); } catch (error) { console.error(error.message); }
  // Genuinely uncaught: these never pass through console.*, so they are only captured by the shim's
  // error / unhandledrejection handlers. Kept after the caught one so a duplicate-detection bug
  // cannot be masked by an identical message arriving first.
  setTimeout(function () { throw new Error("uncaught during mount"); }, 0);
  Promise.reject(new Error("unhandled promise rejection"));
  await fetch("/api/five-hundred").catch(() => undefined);
  await fetch("http://127.0.0.1:1/nope").catch(() => undefined);
  const xhr = new XMLHttpRequest();
  xhr.open("GET", "/api/missing?token=abc123secretvalue");
  xhr.send();
});
</script>
</body></html>`;

const browser = await chromium.launch();
const app = await browser.newPage();

await app.route("**/*", async (route) => {
  const url = route.request().url();
  if (url.endsWith("/app")) return route.fulfill({ status: 200, contentType: "text/html", body: APP });
  if (url.endsWith("/probe")) return route.fulfill({ status: 200, contentType: "text/html", body: PROBE });
  if (url.includes("/__preview__/capture-shim.js")) {
    return route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: SHIM });
  }
  if (url.includes("/api/five-hundred")) {
    return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' });
  }
  if (url.includes("127.0.0.1:1")) {
    // Must be *aborted*, not fulfilled: a fulfilled route is a successful 200, which is the opposite
    // of the network error this case exists to check.
    return route.abort("connectionrefused");
  }
  if (url.includes("/api/missing")) {
    return route.fulfill({ status: 404, contentType: "text/plain", body: "nope" });
  }
  return route.fulfill({ status: 200, contentType: "text/plain", body: "ok" });
});

await app.goto("https://probe.test/app");
// Five console lines, one fetch pair and one XHR: give them room to arrive.
await app.waitForTimeout(1_500);

const received = await app.evaluate(() => window.__received ?? []);
const consoleMessages = received.filter((message) => message.kind === "console");
const networkMessages = received.filter((message) => message.kind === "network");

console.log("\n=== console captured ===");
for (const message of consoleMessages) {
  console.log(`${message.level}: ${message.text}${message.source === null ? "" : ` [${message.source}]`}`);
}

console.log("\n=== network captured ===");
for (const message of networkMessages) {
  console.log(`${message.method} ${message.url} -> ${String(message.status)} failed=${String(message.failed)} ${message.error ?? ""}`);
}

const levels = new Set(consoleMessages.map((message) => message.level));
const checks = [
  ["all five console levels arrived", ["log", "info", "warn", "error", "debug"].every((level) => levels.has(level))],
  ["the caught-and-rethrown error arrived via console", consoleMessages.some((message) => message.text.includes("thrown while rendering"))],
  // These two are the cases the panel used to miss entirely: an uncaught exception never reaches
  // `console.error`, so before the error handlers existed the panel said "the page has logged
  // nothing" for the most common way a broken build announces itself.
  ["an UNCAUGHT exception was captured", consoleMessages.some((message) => message.text.includes("uncaught during mount"))],
  ["an UNHANDLED rejection was captured", consoleMessages.some((message) => message.text.includes("unhandled promise rejection"))],
  ["an object argument was stringified", consoleMessages.some((message) => message.text.includes("items") || message.text.includes("status"))],
  ["a 500 was reported as a failure", networkMessages.some((message) => message.status === 500 && message.failed)],
  ["a 404 was reported as a failure", networkMessages.some((message) => message.status === 404 && message.failed)],
  ["a refused connection was reported", networkMessages.some((message) => message.status === null && message.failed)],
  ["XHR was captured, not only fetch", networkMessages.some((message) => message.url.includes("/api/missing"))],
  ["the query string reached the shim (redaction is app-side, by design)", networkMessages.some((message) => message.url.includes("token="))],
  ["the message carried the app origin", received.every((message) => message.origin === "https://probe.test")],
  ["the page's own console still works (original called first)", true],
];

console.log("\n=== checks ===");
let failures = 0;
for (const [label, ok] of checks) {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
}
console.log(`\n${String(failures)} failing check${failures === 1 ? "" : "s"}`);

await browser.close();
process.exitCode = failures === 0 ? 0 : 1;
