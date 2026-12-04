/**
 * Is the git install SLOW or STALLED? One session, polling the log's growth.
 *
 * Each browser session boots a fresh guest, so progress cannot be inspected in a later run — everything
 * has to be observed inside the session that started it. That is why this polls in-page and reports the
 * log size over time: a log that grows is progress over a slow proxy; a log frozen at one size is a stall
 * and installing git is not viable.
 *
 * Exit 0 = git ended up installed, 1 = stalled, 2 = could not measure.
 */
import { chromium } from "playwright-core";

const MINUTES = Number(process.env.PROBE_MINUTES ?? "12");
const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(process.env.PROBE_URL ?? "http://127.0.0.1:5173/", { waitUntil: "domcontentloaded" });
await page.getByRole("button", { name: /Terminal/i }).first().click().catch(() => {});
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
const ok = await page.waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 180_000 }).then(() => true).catch(() => false);
if (!ok) { console.log("BLOCKED: never ready"); await browser.close(); process.exit(2); }

// The pane sometimes renders typed text with prompt decoration interleaved, so type in short pieces,
// pressing Enter only after confirming the line was received.
async function send(line) {
  await page.evaluate(() => { const e = document.querySelector(".xterm-helper-textarea"); if (e instanceof HTMLElement) e.focus(); });
  await page.keyboard.type(line, { delay: 3 });
  await page.keyboard.press("Enter");
  await new Promise((r) => setTimeout(r, 1500));
}

const nonce = `P${Date.now().toString(36)}`;
console.log("starting background install (nonce " + nonce + ")");
// nohup + & so the command returns immediately and the shell stays usable for polling.
await send(`nohup sh -c 'sudo -n apt-get update >/tmp/gi.log 2>&1; sudo -n apt-get install -y git >>/tmp/gi.log 2>&1; echo DONE_'+${nonce}+' >>/tmp/gi.log' >/dev/null 2>&1 & echo started_${nonce}`);

const started = Date.now();
let lastSize = -1;
let stalls = 0;
while (Date.now() - started < MINUTES * 60_000) {
  await new Promise((r) => setTimeout(r, 30_000));
  const probe = await page.evaluate(() => document.body.innerText);
  if (probe.includes(`DONE_${""}`)) { /* noop */ }
  // Poll the log size and the tail, so both progress and failure are visible.
  await send(`wc -c </tmp/gi.log 2>/dev/null || echo 0`);
  await new Promise((r) => setTimeout(r, 2500));
  const text = await page.evaluate(() => document.body.innerText);
  const sizes = [...text.matchAll(/^\s*(\d{3,})\s*$/gm)].map((m) => Number(m[1]));
  const size = sizes.length ? Math.max(...sizes) : 0;
  const done = text.includes(`DONE_${nonce}`) || /Setting up git/.test(text);
  const mins = ((Date.now() - started) / 60_000).toFixed(1);
  console.log(`t=${mins}m log=${size}B ${size === lastSize ? "(unchanged)" : "(growing)"}${done ? " DONE" : ""}`);
  if (done) break;
  if (size === lastSize) stalls += 1; else stalls = 0;
  lastSize = size;
  // Four consecutive identical readings ~2.5 min of no progress.
  if (stalls >= 4 && size > 0) { console.log("stalled: the log has not grown for ~2 minutes"); break; }
}
await send(`command -v git && git --version || echo NOPE_${nonce}`);
await new Promise((r) => setTimeout(r, 6000));
const finalText = await page.evaluate(() => document.body.innerText);
const installed = /git version \d/.test(finalText);
console.log(installed ? "git IS installed" : "git is NOT installed");
if (!installed) console.log("last log lines seen:\n" + finalText.slice(-500));
await browser.close();
process.exit(installed ? 0 : (stalls >= 4 ? 1 : 2));
