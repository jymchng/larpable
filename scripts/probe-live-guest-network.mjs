/**
 * In the REAL app (browser, `wisp` network), can the guest reach the network — and therefore install git?
 *
 * `probe-guest-apt.mjs` used `network: "direct"`, the Node-only backend, and got DNS_FAIL. The app uses
 * `network: "wisp"`, so that result says nothing about what a user gets. This asks the real thing.
 *
 * Exit 0 = the guest is online and `git` is installable at runtime (PRD 09 §8 is a bootstrap step),
 * exit 1 = the guest is offline (the distro conclusion stands), exit 2 = no terminal (measured nothing).
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5173/";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(BASE, { waitUntil: "domcontentloaded" });

// Boot the machine the way a user does: it starts on demand.
// The sidebar control may be a button or a link depending on the surface, so try both and then WAIT for
// the xterm input to exist. Assuming it is already there is what made an earlier run of this probe throw
// a click-timeout on a textarea that simply had not mounted yet.
await page.getByRole("button", { name: /Terminal/i }).first().click().catch(() => {});
await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
const ready = await page
  .waitForFunction(() => /Linux: Ready|Linux is ready/i.test(document.body.innerText), null, { timeout: 180_000 })
  .then(() => true)
  .catch(() => false);
if (!ready) { console.log("BLOCKED: the machine never reported ready"); await browser.close(); process.exit(2); }
console.log("machine is ready; typing into the terminal");

const term = page.locator(".xterm-helper-textarea").first();
if (!(await term.count())) { console.log("BLOCKED: no terminal input found"); await browser.close(); process.exit(2); }

const send = async (line) => {
  // Focus through the DOM rather than `click()`: Playwright's click scrolls the target into view and can
  // time out on the xterm helper textarea while the pane is still animating in, which is what made two
  // earlier runs of this probe throw instead of measuring.
  // Re-focus before EVERY line: the xterm helper textarea loses focus after a command runs, and typing
  // into an unfocused terminal silently does nothing — which would make the probe report "the marker
  // never appeared" for what is really "the keystrokes went nowhere".
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.evaluate(() => {
      const el = document.querySelector(".xterm-helper-textarea");
      if (el instanceof HTMLElement) el.focus();
    });
    await page.keyboard.type(line, { delay: 2 });
    await page.keyboard.press("Enter");
    // Confirm the keystrokes reached the terminal by finding the line in the transcript.
    await new Promise((r) => setTimeout(r, 1200));
    const landed = await page.evaluate((needle) => document.body.innerText.includes(needle), line.slice(0, 14));
    if (landed) return;
  }
  console.log(`WARNING: could not confirm the terminal received: ${line.slice(0, 40)}`);
};
// One marker per answer, tagged with a NONCE, so a leftover from an earlier run can never be mistaken
// for this run's result. The first version of this probe printed both markers because `timeout … && … ||
// …` ran the `||` arm when `timeout` was killed, and it then reported "ONLINE" off a string that was
// also present for the failure — a vacuous pass, which is the exact failure this file exists to avoid.
const nonce = `N${Date.now().toString(36)}`;
// The marker must NOT appear literally in the typed command: the terminal echoes what is typed, so a
// literal `echo N0_OK` puts `N0_OK` in the transcript before the shell ever runs. Building it from a
// variable means the echoed line reads `${m}_OK` and only the *result* line contains the real marker.
await send(`m=${nonce}; if timeout 25 getent hosts deb.debian.org >/dev/null 2>&1; then echo "\${m}_OK"; else echo "\${m}_NO"; fi`);
await new Promise((r) => setTimeout(r, 30000));
const text = await page.evaluate(() => document.body.innerText);
const dnsOk = new RegExp(`${nonce}_OK`).test(text);
const dnsFail = new RegExp(`${nonce}_NO`).test(text);
console.log(`transcript shows ${nonce}_OK=${String(dnsOk)} ${nonce}_NO=${String(dnsFail)}`);
if (dnsOk && dnsFail) { console.log("BLOCKED: both markers present, so the shell chain was ambiguous"); await browser.close(); process.exit(2); }
await browser.close();
if (dnsOk) {
  console.log("guest is ONLINE in the real app; now installing git to test the §8 prerequisite");
  const n2 = `I${Date.now().toString(36)}`;
  // 90 s: an apt install of this size over a proxied connection is slow, and a probe that gives up early
  // would report "not installable" for something that was merely not finished yet.
  await send(`i=${n2}; (sudo -n apt-get update -qq && sudo -n apt-get install -y -qq git) >/tmp/apt.log 2>&1; command -v git >/dev/null && echo "\${i}_YES" || { echo "\${i}_NO"; tail -3 /tmp/apt.log; }`);
  await new Promise((r) => setTimeout(r, 240000));
  const t2 = await page.evaluate(() => document.body.innerText);
  const yes = new RegExp(`${n2}_YES`).test(t2);
  const no = new RegExp(`${n2}_NO`).test(t2);
  console.log(`install: ${n2}_YES=${String(yes)} ${n2}_NO=${String(no)}`);
  if (yes) { console.log("git INSTALLED at runtime — PRD 09 §8 is a bootstrap step, not a distro rebuild"); await browser.close(); process.exit(0); }
  if (no) { console.log("git install FAILED"); await browser.close(); process.exit(1); }
  console.log("BLOCKED: installation outcome not observed"); await browser.close(); process.exit(2);
}
if (dnsFail) { console.log("guest is OFFLINE in the real app"); process.exit(1); }
console.log("BLOCKED: neither marker appeared, so nothing was measured");
process.exit(2);
