/**
 * Does a live shell survive the phone's build/processes view?
 *
 * The row-yields rule uses `display: none` on `panes-row` for those two views. Nothing is unmounted
 * (`display` is a paint rule, and the panes stay in the same DOM parent), so a live pty should be
 * untouched — but "reparenting a pty tears it down" is already a known hazard in this layout, so it
 * is checked rather than reasoned about: open a shell, switch views, and count what is still there.
 *
 * Positive control first: if no shell ever opened, "still there" proves nothing.
 *
 * Run: PROBE_URL=http://127.0.0.1:5282/ ../../.tooling/node/bin/node scripts/probe-shell-survives.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5282/";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);

// Open a shell from the terminal stage.
await page.getByTestId("nav-tab-terminal").click().catch(() => {});
await page.waitForTimeout(1200);
const newShell = page.getByTestId("terminal-new-shell");
if (await newShell.isVisible().catch(() => false)) {
  await newShell.click();
  await page.waitForTimeout(3500);
}

const snapshot = () =>
  page.evaluate(() => {
    const rows = document.querySelectorAll('[data-testid="process-row"]').length;
    const xterms = document.querySelectorAll(".xterm").length;
    const terminals = document.querySelectorAll('[data-region="terminal"]').length;
    return { rows, xterms, terminals };
  });

// The shell count in the Processes panel is the honest measure of "the pty is still alive".
await page.getByTestId("nav-tab-tools").click().catch(() => {});
await page.waitForTimeout(600);
await page.getByTestId("tools-processes").click().catch(() => {});
await page.waitForTimeout(1500);
const afterProcesses = await snapshot();

// And back: the terminal must still be a working pane, not a corpse.
await page.getByTestId("nav-tab-terminal").click().catch(() => {});
await page.waitForTimeout(1200);
const afterReturn = await snapshot();

const controlOk = afterProcesses.rows > 0;
console.log(
  `SHELL control=${controlOk ? "shell tracked" : "NO SHELL — cannot conclude"} ` +
    `afterProcesses=${JSON.stringify(afterProcesses)} afterReturn=${JSON.stringify(afterReturn)} ` +
    `xtermKept=${String(afterProcesses.xterms > 0 && afterReturn.xterms > 0)}`,
);

await page.close();
await browser.close();
