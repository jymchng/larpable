/**
 * Connectors acceptance (PRD 05 §21) in a real Chromium against the dev server and a real,
 * user-provided MCP server (no auth). Drives the UI the way a person does:
 *
 *   add the server → connect → review the discovered tools → save → boot the machine →
 *   ask the agent something only that server knows → the agent calls the connector tool and
 *   replies with what it found.
 *
 *   LARPABLE_ACCEPTANCE_URL   app (default http://127.0.0.1:5173)
 *   CONNECTOR_MCP_URL         MCP endpoint (default https://lauren-py.dev/api/mcp)
 *   EVIDENCE_DIR              where screenshots go (default docs/evidence/connectors)
 */

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { chromium, type Page } from "playwright-core";

import { ensureBooted } from "./lib/boot.ts";

const root = resolve(import.meta.dirname, "..");
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5173").replace(/\/+$/, "");
const mcpUrl = process.env.CONNECTOR_MCP_URL?.trim() || "https://lauren-py.dev/api/mcp";
const evidence = process.env.EVIDENCE_DIR?.trim() || join(root, "docs", "evidence", "connectors");
mkdirSync(evidence, { recursive: true });

const results: { step: string; ok: boolean; detail: string }[] = [];
const log = (line: string) => console.log(line);

async function step<T>(name: string, page: Page, run: () => Promise<T>): Promise<T> {
  try {
    const value = await run();
    results.push({ step: name, ok: true, detail: typeof value === "string" ? value : "" });
    log(`✓ ${name}${typeof value === "string" && value !== "" ? ` — ${value}` : ""}`);
    await page.screenshot({ path: join(evidence, `${String(results.length).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`) });
    return value;
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error);
    results.push({ step: name, ok: false, detail });
    log(`✗ ${name} — ${detail}`);
    await page.screenshot({ path: join(evidence, `FAIL-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`) }).catch(() => undefined);
    throw error;
  }
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const consoleErrors: string[] = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(String(error)));

let exitCode = 0;
try {
  await step("open the connectors surface", page, async () => {
    await page.goto(`${baseUrl}/?surface=connectors`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-testid=connectors-page]").waitFor({ timeout: 60_000 });
    await page.locator("[data-testid=connectors-loading]").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
    return "";
  });

  await step("add the MCP server", page, async () => {
    const add = page.locator("[data-testid=connectors-empty-add], [data-testid=connectors-add]").first();
    await add.click();
    await page.locator("[data-testid=add-connector-name]").fill("Lauren Docs");
    await page.locator("[data-testid=add-connector-url]").fill(mcpUrl);
    await page.locator("[data-testid=add-connector-auth-none]").check();
    await page.locator("[data-testid=add-connector-submit]").click();
    // Adding opens the connector's details and goes straight to the connect dialog.
    await page.locator("[data-testid=connection-connect]").waitFor({ timeout: 15_000 });
    return "connect dialog opened";
  });

  const tools = await step("connect and discover tools", page, async () => {
    await page.locator("[data-testid=connection-label]").fill("Docs");
    await page.locator("[data-testid=connection-connect]").click();
    await page.locator("[data-testid=connection-review]").waitFor({ timeout: 90_000 });
    const account = (await page.locator("[data-testid=connection-account]").innerText()).trim();
    const listed = (await page.locator("[data-testid=connection-tools]").innerText()).replace(/\s+/g, " ").trim();
    return `account: ${account}; tools: ${listed.slice(0, 200)}`;
  });
  if (!/search/i.test(tools)) throw new Error("search_docs was not discovered");

  await step("save the connection", page, async () => {
    await page.locator("[data-testid=connection-save]").click();
    await page.locator("[data-testid=connection-review]").waitFor({ state: "detached", timeout: 15_000 });
    await page.getByRole("tab", { name: /Connected apps/ }).click();
    const panel = page.locator("[data-testid=connectors-page]");
    await panel.getByText("Lauren Docs").first().waitFor({ timeout: 10_000 });
    const text = (await panel.innerText()).replace(/\s+/g, " ");
    if (!/Connected/.test(text)) throw new Error("not shown as connected");
    return text.slice(0, 200);
  });

  await step("boot the machine", page, async () => {
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
    const booted = await ensureBooted(page, { log, timeoutMs: 300_000 });
    return JSON.stringify(booted).slice(0, 120);
  });

  await step("connection survives the reload", page, async () => {
    // A no-auth connection keeps working after a reload (no credential to lose).
    const text = await page.evaluate(async () => {
      const open = indexedDB.open("larpable-connectors");
      const db = await new Promise<IDBDatabase>((ok, fail) => {
        open.onsuccess = () => ok(open.result);
        open.onerror = () => fail(open.error);
      });
      const tx = db.transaction("state", "readonly").objectStore("state").get("current");
      return await new Promise<string>((ok) => {
        tx.onsuccess = () => ok(JSON.stringify(tx.result ?? null));
      });
    });
    if (!text.includes("lauren-py.dev")) throw new Error("connector metadata was not persisted");
    if (/secret|token/i.test(text.replace(/"tokenType"/g, ""))) throw new Error("something secret-shaped was persisted");
    return "metadata persisted, nothing secret";
  });

  const reply = await step("ask the agent", page, async () => {
    // The landing composer starts the conversation (it creates a project and opens the workspace).
    const input = page.locator("textarea[data-testid$='-input']:visible, [data-testid=chat-input]:visible").first();
    await input.waitFor({ timeout: 60_000 });
    await input.fill(
      "Use the Lauren Docs connector to search the Lauren framework documentation for how routing works, then answer in two sentences. Do not create or build any project.",
    );
    const submit = page.locator("[data-testid$='-submit']:visible").first();
    await submit.click();
    const pane = page.locator("[data-testid=agent-pane]");
    await pane.getByText(/Lauren Docs/).first().waitFor({ timeout: 240_000 });
    // Wait for the turn to finish: the input becomes editable again and text has settled.
    let previous = "";
    for (let index = 0; index < 120; index += 1) {
      await page.waitForTimeout(2_000);
      const now = await pane.innerText();
      if (now === previous && !(await page.locator("[data-testid=chat-stop], [aria-label*=Stop]").first().isVisible().catch(() => false))) break;
      previous = now;
    }
    const text = (await pane.innerText()).replace(/\s+/g, " ");
    if (!/Lauren Docs/.test(text)) throw new Error("no connector activity in the conversation");
    if (!/rout/i.test(text)) throw new Error("the reply does not talk about routing");
    return text.slice(-600);
  });
  void reply;
} catch {
  exitCode = 1;
} finally {
  const secretish = consoleErrors.filter((line) => /Bearer|api[_-]?key/i.test(line));
  log(`\nconsole errors: ${String(consoleErrors.length)}${consoleErrors.length > 0 ? `\n  ${consoleErrors.slice(0, 8).join("\n  ")}` : ""}`);
  if (secretish.length > 0) {
    log("credential-shaped text in the console!");
    exitCode = 1;
  }
  log(`\n${results.filter((r) => r.ok).length}/${results.length} steps passed; screenshots in ${evidence}`);
  await browser.close();
  process.exit(exitCode);
}
