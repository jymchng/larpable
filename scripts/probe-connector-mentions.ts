/**
 * Real-browser probe for `@` mentions of connectors (user request: `@<my-plugin>` /
 * `@<my-skill>`, e.g. `@Lauren Framework` where "Lauren Framework" is an MCP server).
 *
 * Everything here happens in Chromium against the development server, with the real connector
 * service and real IndexedDB: a connector is *added through the UI* (name "Lauren Framework",
 * server URL), then the workspace composer is asked for `@Laur`, and the menu is read from the
 * DOM. That is the only way to know the whole chain — connector storage → `@` menu → insertion →
 * submission → prompt block — works outside a jsdom double.
 *
 * Known limit: adding a connector does not *connect* it (a real MCP handshake needs a live
 * server), so the probe asserts the honest "Not connected" status rather than claiming the tools
 * became available.
 *
 * Usage: bun scripts/probe-connector-mentions.ts [--url http://127.0.0.1:5173] [--headed]
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const urlArg = args.indexOf("--url");
const baseUrl = (urlArg === -1 ? (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5273") : args[urlArg + 1]!).replace(/\/+$/, "");
const headed = args.includes("--headed");

function chromiumPath(): string {
  const explicit = process.env.LARPABLE_CHROMIUM?.trim();
  if (explicit) return explicit;
  const cache = join(homedir(), ".cache", "ms-playwright");
  for (const rev of readdirSync(cache).filter((entry) => entry.startsWith("chromium-")).sort().reverse()) {
    for (const candidate of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const path = join(cache, rev, candidate);
      if (existsSync(path)) return path;
    }
  }
  throw new Error("Chromium unavailable; set LARPABLE_CHROMIUM");
}

let server: ChildProcess | null = null;
async function ensureServer(): Promise<void> {
  try {
    if ((await fetch(baseUrl, { signal: AbortSignal.timeout(1500) })).ok) return;
  } catch {
    /* start one below */
  }
  server = spawn("bunx", ["vite", "--config", "vite.worktree.config.ts", "--port", "5273", "--strictPort"], {
    cwd: root,
    stdio: "ignore",
    env: { ...process.env, LARPABLE_DEV_HOST: "127.0.0.1" },
  });
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      if ((await fetch(baseUrl, { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch {
      /* wait */
    }
    await sleep(500);
  }
  throw new Error(`Dev server did not start at ${baseUrl}`);
}

const failures: string[] = [];
function check(label: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${label} — ${detail}`);
  if (!ok) failures.push(label);
}

const testId = (id: string): string => `[data-testid="${id}"]`;

async function openConnectors(page: Page): Promise<void> {
  await page.click(testId("sidebar-nav-connectors"));
  await page.waitForSelector(testId("connectors-page"), { timeout: 20_000 });
}

async function addConnector(page: Page, name: string, url: string): Promise<void> {
  const add = (await page.$(testId("connectors-add"))) ?? (await page.$(testId("connectors-empty-add")));
  if (add === null) throw new Error("no Add connector control on the Connectors page");
  await add.click();
  await page.fill(testId("add-connector-name"), name);
  await page.fill(testId("add-connector-url"), url);
  await page.click(testId("add-connector-submit"));
  // The dialog closes on success; a visible error means the add was refused.
  await page.waitForFunction(
    (selector) => document.querySelector(selector) === null,
    testId("add-connector-submit"),
    { timeout: 20_000 },
  );
}

async function main(): Promise<void> {
  await ensureServer();
  const browser: Browser = await chromium.launch({ executablePath: chromiumPath(), headless: !headed });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // Two messages are known noise, and both were measured on the deploy *before* this feature
    // (the 2feab06 permalink), so counting them would report a regression that is not one:
    // - unkernel's `[host] …` / `[net] …` lines (it logs through `console.warn`, which the browser
    //   surfaces at error level on this site);
    // - a missing `/distros/…` asset, which is the local worktree's business (`public/distros` is
    //   gitignored) and not the composer's.
    if (text.startsWith("[host] ") || text.startsWith("[net] ")) return;
    if (text.includes("Failed to load resource")) return;
    consoleErrors.push(text);
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  try {
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    // The landing page's hero composer: the same component, and it works before the machine boots.
    await page.waitForSelector(testId("landing-composer"), { timeout: 60_000 });

    await openConnectors(page);
    await addConnector(page, "Lauren Framework", "https://mcp.lauren.dev/framework");
    check("connector added through the UI", (await page.textContent(testId("connectors-page")))?.includes("Lauren Framework") === true, baseUrl);

    // Back to the composer: the landing page's hero composer is the same component, and what the
    // probe needs is that the connector saved by the Connectors page reaches the `@` menu.
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    const input = await page.waitForSelector(testId("landing-composer-input"), { timeout: 60_000 });
    await input.click();
    await page.keyboard.type("@Laur");
    await page.waitForSelector(testId("composer-mentions"), { timeout: 20_000 });

    const rows = await page.$$eval(`${testId("composer-mentions")} [role="option"]`, (nodes) =>
      nodes.map((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim()),
    );
    console.log("menu:", JSON.stringify(rows));
    check("the @ menu offers the connector by name", rows.some((row) => row.includes("Lauren Framework")), rows.join(" | "));
    check("the row says it is not connected yet", rows.some((row) => row.includes("Not connected")), rows.join(" | "));
    const heading = (await page.textContent(testId("composer-mentions"))) ?? "";
    check("the menu is the connectors-and-files menu", heading.includes("Connectors, skills and files"), heading.slice(0, 80));

    // Pick it with the keyboard, as a user would.
    await page.keyboard.press("Enter");
    const value = await input.inputValue();
    check("picking inserts the whole name, space included", value === "@Lauren Framework ", JSON.stringify(value));

    // The menu stays a connector's while the name is being typed further.
    await input.click();
    await page.keyboard.press("Control+A");
    await page.keyboard.type("@Lauren Fra");
    await page.waitForSelector(testId("composer-mentions"), { timeout: 20_000 });
    const midRows = await page.$$eval(`${testId("composer-mentions")} [role="option"]`, (nodes) => nodes.map((node) => node.textContent ?? ""));
    check("a partially typed multi-word name still matches", midRows.some((row) => row.includes("Lauren Framework")), midRows.join(" | "));

    // Finish the name so the draft holds a complete mention, then look at the count.
    await page.keyboard.press("Enter");
    // The mention is context, not an attachment: it is counted, and inspecting it says why it
    // cannot be used yet (adding a connector does not connect it).
    const summary = await page.getAttribute(testId("composer-context-summary"), "aria-label");
    check("the summary counts the named connector", summary?.includes("1 connector or skill") === true, String(summary));
    await page.click(testId("composer-context-summary"));
    await page.waitForSelector(testId("composer-context-mention"), { timeout: 10_000 });
    const detail = await page.textContent(testId("composer-context-mention-detail"));
    check("the inspector says it is not usable yet", detail?.includes("Not usable right now: Not connected") === true, String(detail));

    check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | ") || "none");
  } finally {
    await page.close();
    await browser.close();
    if (server !== null) server.kill("SIGTERM");
  }

  if (failures.length > 0) {
    console.error(`\n${String(failures.length)} check(s) failed: ${failures.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("\nall checks passed");
  }
}

await main();
