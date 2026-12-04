import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
const root = "/root/typescript_projects/larpable";
const cache = join(homedir(), ".cache", "ms-playwright");
const dir = readdirSync(cache).filter((n) => n.startsWith("chromium-")).sort().at(-1)!;
const exe = [join(cache, dir, "chrome-linux64", "chrome"), join(cache, dir, "chrome-linux", "chrome")].find((p) => { try { readdirSync(join(p, "..")); return true; } catch { return false; } })!;
const { createServer } = await import("vite");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5198, host: "127.0.0.1", strictPort: true }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: exe, args: ["--no-sandbox"] });
for (const [name, vp, mobile] of [["desktop", { width: 1280, height: 800 }, false], ["phone", { width: 390, height: 844 }, true]] as const) {
  const ctx = await browser.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto("http://127.0.0.1:5198/?surface=workspace", { waitUntil: "domcontentloaded", timeout: 240_000 });
  await page.locator("[data-testid=workspace-header]").waitFor({ state: "attached", timeout: 240_000 }).catch(() => undefined);
  await page.waitForTimeout(6000);
  const ws = page.locator("[data-surface-pane=workspace]");
  if (!(await page.locator("[data-testid=workspace-header]").isVisible())) {
    const nav = page.getByRole("button", { name: /workspace/i }).first();
    if (await nav.count()) await nav.click().catch(() => undefined);
    await page.waitForTimeout(2000);
  }
  await page.screenshot({ path: join(root, ".claude/shots", `${name}.png`) });
  void ws;
  await ctx.close();
}
await browser.close();
await server.close();
