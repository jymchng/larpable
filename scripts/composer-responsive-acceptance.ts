/**
 * Browser geometry acceptance for the composer at mobile portrait, short landscape, and desktop.
 * Run with `bun run acceptance:composer`. This is a layout-only check (no guest boot).
 * Safe-area custom properties are deliberately overridden in-page because headless Chromium
 * does not supply non-zero device safe-area insets; this checks layout against simulated values,
 * not native iOS/Android env() delivery.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5173").replace(/\/+$/, "");
const scenarios = [
  { name: "mobile portrait", width: 390, height: 844 },
  { name: "mobile short landscape", width: 844, height: 390 },
  { name: "desktop", width: 1280, height: 800 },
] as const;
const failures: string[] = [];
const output: string[] = [];
let server: ChildProcess | null = null;
let browser: Browser | null = null;

function check(label: string, ok: boolean, detail: string): void {
  output.push(`${ok ? "PASS" : "FAIL"} ${label} — ${detail}`);
  if (!ok) failures.push(label);
}
function chromiumPath(): string {
  const explicit = process.env.LARPABLE_CHROMIUM?.trim();
  if (explicit) return explicit;
  const cache = join(homedir(), ".cache", "ms-playwright");
  for (const rev of readdirSync(cache).filter((x) => x.startsWith("chromium-")).sort().reverse()) {
    for (const path of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const candidate = join(cache, rev, path);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error("Chromium unavailable; set LARPABLE_CHROMIUM");
}
async function ensureServer(): Promise<void> {
  try { if ((await fetch(baseUrl, { signal: AbortSignal.timeout(1500) })).ok) return; } catch { /* start below */ }
  server = spawn("bun", ["run", "dev"], { cwd: root, stdio: "inherit", env: { ...process.env, LARPABLE_DEV_HOST: "127.0.0.1" } });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(baseUrl, { signal: AbortSignal.timeout(1000) })).ok) return; } catch { /* wait */ }
    await sleep(500);
  }
  throw new Error(`Dev server did not start at ${baseUrl}`);
}

try {
  await ensureServer();
  mkdirSync(join(root, "docs", "evidence"), { recursive: true });
  browser = await chromium.launch({ executablePath: chromiumPath(), headless: true });
  output.push(`Browser: Chromium ${browser.version()}`);
  for (const size of scenarios) {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, isMobile: size.width < 600 });
    try {
      await page.goto(baseUrl, { waitUntil: "load" });
      // Below `lg` the sidebar is a sheet: open it from the header first.
      if (size.width < 1024) {
        const toggle = page.locator("[data-testid=shell-sidebar-toggle]").first();
        await toggle.waitFor({ state: "visible", timeout: 30000 });
        await toggle.click();
      }
      const nav = page.locator("[data-testid=sidebar-nav-workspace]:visible").first();
      await nav.waitFor({ state: "visible", timeout: 30000 });
      await nav.click();
      const input = page.locator("[data-testid=chat-input]").first();
      const send = page.locator("[data-testid=chat-send]").first();
      await input.waitFor({ state: "visible", timeout: 30000 });
      await page.addStyleTag({ content: ":root { --safe-bottom: 24px; --safe-left: 12px; --safe-right: 12px; }" });
      const metrics = await page.evaluate(() => {
        const input = document.querySelector<HTMLElement>("[data-testid=chat-input]");
        const send = document.querySelector<HTMLElement>("[data-testid=chat-send]");
        const form = document.querySelector<HTMLElement>("[data-testid=chat-form]");
        const pane = document.querySelector<HTMLElement>("[data-pane=agent]");
        if (!input || !send || !form || !pane) return null;
        const rect = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { x:r.x, y:r.y, right:r.right, bottom:r.bottom, width:r.width, height:r.height }; };
        return { input: rect(input), send: rect(send), form: rect(form), pane: rect(pane), inputVisible: getComputedStyle(input).visibility === "visible" && getComputedStyle(input).display !== "none", sendVisible: getComputedStyle(send).visibility === "visible" && getComputedStyle(send).display !== "none", safeBottom: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-bottom")) || 0, viewport: { width: innerWidth, height: innerHeight }, overflowActions: document.querySelectorAll("[data-testid=chat-overflow], [data-testid=composer-overflow]").length };
      });
      check(`${size.name}: composer nodes measured`, metrics !== null, metrics ? `${size.width}x${size.height}` : "missing composer or agent pane");
      if (metrics) {
        check(`${size.name}: prompt and Send are visible`, metrics.inputVisible && metrics.sendVisible && metrics.send.width > 0 && metrics.send.height > 0, `input=${JSON.stringify(metrics.input)} send=${JSON.stringify(metrics.send)}`);
        check(`${size.name}: controls fit inside agent pane`, metrics.input.x >= metrics.pane.x && metrics.send.right <= metrics.pane.right + 1 && metrics.form.bottom <= metrics.pane.bottom + 1 && metrics.input.right < metrics.send.x + 1, `pane=${JSON.stringify(metrics.pane)} form=${JSON.stringify(metrics.form)}`);
        check(`${size.name}: composer clears simulated safe-bottom inset`, metrics.form.bottom <= metrics.pane.bottom - metrics.safeBottom + 1 || metrics.pane.bottom < metrics.viewport.height - metrics.safeBottom, `form bottom ${metrics.form.bottom.toFixed(1)}, pane bottom ${metrics.pane.bottom.toFixed(1)}, simulated inset ${metrics.safeBottom}px`);
        output.push(`INFO ${size.name}: overflow actions present=${metrics.overflowActions}; current composer exposes Send only (no overflow menu/actions).`);
      }
      await page.screenshot({ path: join(root, "docs", "evidence", `composer-${size.name.replaceAll(" ", "-")}.png`), fullPage: false }).catch(() => undefined);
    } finally { await page.close(); }
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  output.push(`ERROR ${failures.at(-1)}`);
} finally {
  await browser?.close();
  (server as ChildProcess | null)?.kill("SIGTERM");
}
console.log(output.join("\n"));
console.log(`\n[composer] ${failures.length === 0 ? "PASS" : "FAIL"}: ${failures.length} failure(s)`);
if (failures.length) process.exitCode = 1;
