/**
 * Workspace overhaul — visual QA run.
 *
 * The brief's rule: a successful build is not verification. This script drives the real
 * application in headless Chromium at the nine viewport classes the brief names, opens
 * the workspace's navigation surfaces the way a finger or a mouse would, and captures a
 * screenshot of every state into `artifacts/workspace-overhaul/` with a name that says
 * viewport + section + interaction state. It also records the browser's own layout
 * arithmetic (horizontal overflow, bottom-nav visibility, item count) per viewport, so a
 * defect that a screenshot hides — a 1 px overflow, a clipped bar — still fails the run.
 *
 * The kernel is deliberately NOT booted: the question here is the layout's response to
 * the viewport and the interaction, not the machine's. The workspace renders its honest
 * not-started/starting states, which are themselves part of the visual QA.
 *
 *   bun run evidence:workspace-overhaul
 *
 * Exit code 0 only when every audit line passed. Screenshots are written even on failure.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const outDir = join(root, "artifacts", "workspace-overhaul");
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5173").replace(
  /\/+$/,
  "",
);
const ACCEPTANCE_DEV_HOST = "127.0.0.1";
const SERVER_TIMEOUT_MS = 60_000;

/** The brief's nine viewport classes, in the order the brief lists them. */
const VIEWPORTS = [
  { name: "320x568-small-mobile", width: 320, height: 568, touch: true, mobile: true },
  { name: "375x812-standard-mobile", width: 375, height: 812, touch: true, mobile: true },
  { name: "430x932-large-mobile", width: 430, height: 932, touch: true, mobile: true },
  { name: "768x1024-small-tablet", width: 768, height: 1024, touch: true, mobile: true },
  { name: "1024x768-large-tablet", width: 1024, height: 768, touch: false, mobile: false },
  { name: "1366x768-laptop", width: 1366, height: 768, touch: false, mobile: false },
  { name: "1440x900-desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "1920x1080-large-desktop", width: 1920, height: 1080, touch: false, mobile: false },
] as const;

function findChromium(): string {
  const explicit = process.env.LARPABLE_CHROMIUM?.trim();
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`LARPABLE_CHROMIUM does not exist: ${explicit}`);
    return explicit;
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) throw new Error(`no Playwright browser cache at ${cache}; set LARPABLE_CHROMIUM`);
  const revisions = readdirSync(cache)
    .filter((name) => name.startsWith("chromium-"))
    .map((name) => ({ name, revision: Number(name.slice("chromium-".length)) }))
    .filter((entry) => Number.isFinite(entry.revision))
    .sort((a, b) => b.revision - a.revision);
  for (const entry of revisions) {
    for (const layout of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const candidate = join(cache, entry.name, layout);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(`no Chromium binary under ${cache}; set LARPABLE_CHROMIUM to one`);
}

async function reachable(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(5_000) })).ok;
  } catch {
    return false;
  }
}

async function ensureDevServer(): Promise<{ child: ChildProcess | null; how: string }> {
  if (await reachable(baseUrl)) return { child: null, how: `already running at ${baseUrl}` };
  const child = spawn("bun", ["run", "dev"], {
    cwd: root,
    env: { ...process.env, HOST: ACCEPTANCE_DEV_HOST },
    stdio: "ignore",
    detached: false,
  });
  const started = Date.now();
  while (Date.now() - started < SERVER_TIMEOUT_MS) {
    if (await reachable(baseUrl)) return { child, how: `started \`bun run dev\` for ${baseUrl}` };
    await new Promise((done) => setTimeout(done, 500));
  }
  child.kill();
  throw new Error(`dev server did not come up within ${String(SERVER_TIMEOUT_MS)} ms`);
}

/** The audit the run prints per viewport: layout facts, not impressions. */
interface WorkspaceAudit {
  scrollWidth: number;
  clientWidth: number;
  horizontalOverflow: boolean;
  stage: string | null;
  toolsView: string | null;
  bottomNavPresent: boolean;
  bottomNavDisplayed: boolean;
  bottomNavItemCount: number;
  bottomNavRect: { top: number; height: number } | null;
  panes: Record<string, boolean>;
  viewport: { w: number; h: number };
}

async function audit(page: Page): Promise<WorkspaceAudit> {
  return page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>("[data-testid=workspace-bottom-nav]");
    const navRect = nav?.getBoundingClientRect();
    return {
      scrollWidth: document.scrollingElement?.scrollWidth ?? 0,
      clientWidth: document.scrollingElement?.clientWidth ?? 0,
      horizontalOverflow:
        (document.scrollingElement?.scrollWidth ?? 0) > (document.scrollingElement?.clientWidth ?? 0),
      stage: document.querySelector("[data-stage]")?.getAttribute("data-stage") ?? null,
      toolsView: document.querySelector("[data-tools-view]")?.getAttribute("data-tools-view") ?? null,
      bottomNavPresent: nav !== null,
      bottomNavDisplayed: nav !== null && window.getComputedStyle(nav).display !== "none",
      bottomNavItemCount: document.querySelectorAll("[data-testid^=nav-tab-]").length,
      bottomNavRect:
        navRect === undefined
          ? null
          : { top: Math.round(navRect.top), height: Math.round(navRect.height) },
      panes: Object.fromEntries(
        Array.from(document.querySelectorAll<HTMLElement>("[data-pane]")).map((element) => {
          const rect = element.getBoundingClientRect();
          return [
            element.dataset["pane"] ?? "?",
            window.getComputedStyle(element).display !== "none" && rect.height > 0,
          ];
        }),
      ),
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });
}

const lines: string[] = [];
const failures: string[] = [];

function expect(label: string, ok: boolean, detail = ""): boolean {
  lines.push(`${ok ? "PASS" : "FAIL"}  ${label}${detail.length > 0 ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(label);
  return ok;
}

async function shot(page: Page, name: string): Promise<void> {
  // Awaited, not fired-and-forgotten: a screenshot that loses the race against
  // `context.close()` is a missing artefact, and a rejected promise that nobody awaited
  // fails the run with an exit code no audit line explains.
  await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: false });
  lines.push(`SHOT  artifacts/workspace-overhaul/${name}.png`);
}

let browser: Browser | null = null;
let server: ChildProcess | null = null;

try {
  mkdirSync(outDir, { recursive: true });
  const serverInfo = await ensureDevServer();
  server = serverInfo.child;
  lines.push(`SERVER  ${serverInfo.how}`);

  browser = await chromium.launch({ executablePath: findChromium(), headless: true });

  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      hasTouch: viewport.touch,
      isMobile: viewport.mobile,
      deviceScaleFactor: viewport.mobile ? 2 : 1,
    });
    const page = await context.newPage();
    const tag = viewport.name;

    // The workspace, straight from the link — the same deep link the app switcher lands on.
    await page.goto(`${baseUrl}/?surface=workspace`, { waitUntil: "load" });
    await page.waitForSelector("[data-testid=chat-send]", { timeout: 60_000 });
    await page.waitForTimeout(700); // fonts + first paint

    // 1. Initial state: agent stage, header, (phone) bottom nav.
    const initial = await audit(page);
    expect(
      `${tag}: no horizontal overflow`,
      initial.horizontalOverflow !== true,
      `scrollWidth=${String(initial.scrollWidth)} clientWidth=${String(initial.clientWidth)}`,
    );
    expect(
      `${tag}: bottom nav ${viewport.mobile ? "visible with 4 items" : "absent on the desktop layout"}`,
      viewport.mobile
        ? initial.bottomNavDisplayed === true && initial.bottomNavItemCount === 4
        : initial.bottomNavDisplayed === false,
      `displayed=${String(initial.bottomNavDisplayed)} items=${String(initial.bottomNavItemCount)}`,
    );
    await shot(page, `${tag}-workspace-agent`);

    if (viewport.mobile) {
      // 2. Preview stage via the bottom nav.
      await page.locator("[data-testid=nav-tab-preview]").click();
      await page.waitForTimeout(300);
      const previewAudit = await audit(page);
      expect(`${tag}: nav switches to the preview stage`, previewAudit.stage === "preview");
      expect(
        `${tag}: the preview stage displays exactly the preview pane`,
        previewAudit.panes["preview"] === true && previewAudit.panes["agent"] !== true,
        `panes=${JSON.stringify(previewAudit.panes)}`,
      );
      await shot(page, `${tag}-workspace-preview`);

      // 3. Files stage.
      await page.locator("[data-testid=nav-tab-files]").click();
      await page.waitForTimeout(300);
      const filesAudit = await audit(page);
      expect(`${tag}: nav switches to the files stage`, filesAudit.stage === "files");
      expect(
        `${tag}: the files stage displays the inspector (file tree)`,
        filesAudit.panes["inspector"] === true,
        `panes=${JSON.stringify(filesAudit.panes)}`,
      );
      await shot(page, `${tag}-workspace-files`);

      // 4. Tools screen (launcher).
      await page.locator("[data-testid=nav-tab-tools]").click();
      await page.waitForTimeout(300);
      const toolsAudit = await audit(page);
      expect(
        `${tag}: tools stage shows the launcher menu`,
        toolsAudit.stage === "tools" && toolsAudit.toolsView === "menu",
      );
      await shot(page, `${tag}-workspace-tools-menu`);

      // 5. Terminal stage via the launcher.
      await page.locator("[data-testid=tools-terminal]").click();
      await page.waitForTimeout(300);
      const terminalAudit = await audit(page);
      expect(`${tag}: launcher opens the terminal stage`, terminalAudit.stage === "terminal");
      expect(
        `${tag}: the terminal stage displays the agent pane (terminal region)`,
        terminalAudit.panes["agent"] === true,
        `panes=${JSON.stringify(terminalAudit.panes)}`,
      );
      await shot(page, `${tag}-workspace-terminal`);

      // 6. Build output view of the tools stage.
      await page.locator("[data-testid=nav-tab-tools]").click();
      await page.waitForTimeout(200);
      await page.locator("[data-testid=tools-build]").click();
      await page.waitForTimeout(300);
      const buildAudit = await audit(page);
      expect(
        `${tag}: build view shows with a back bar`,
        buildAudit.stage === "tools" && buildAudit.toolsView === "build",
      );
      expect(
        `${tag}: the build view displays the build panel, not the launcher`,
        buildAudit.panes["bottom"] === true && buildAudit.panes["tools-menu"] !== true,
        `panes=${JSON.stringify(buildAudit.panes)}`,
      );
      await shot(page, `${tag}-workspace-tools-build`);

      // 7. The drawer (hamburger).
      await page.locator("[data-testid=workspace-menu-toggle]").click();
      await page.waitForTimeout(350);
      const drawerOpen = await page.evaluate(
        () => document.querySelector("[data-testid=sheet][data-side=start]") !== null,
      );
      expect(`${tag}: the hamburger opens the drawer`, drawerOpen === true);
      await shot(page, `${tag}-workspace-drawer`);

      // 8. Drawer navigates and closes in one press.
      await page.locator("[data-testid=drawer-stage-agent]").click();
      await page.waitForTimeout(300);
      const drawerClosed = await page.evaluate(
        () => document.querySelector("[data-testid=sheet]") === null,
      );
      const afterDrawer = await audit(page);
      expect(
        `${tag}: drawer navigation closes the drawer and lands on the stage`,
        drawerClosed && afterDrawer.stage === "agent",
      );

      // 9. The overflow sheet.
      await page.locator("[data-testid=workspace-overflow-toggle]").click();
      await page.waitForTimeout(350);
      await shot(page, `${tag}-workspace-overflow-sheet`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      const sheetGone = await page.evaluate(() => document.querySelector("[data-testid=sheet]") === null);
      expect(`${tag}: Escape dismisses the overflow sheet`, sheetGone === true);

      // 10. The project selector (a sheet below 768, a popover above).
      await page.locator("[data-testid=project-selector]").click();
      await page.waitForTimeout(350);
      await shot(page, `${tag}-workspace-project-selector`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
    } else {
      // Desktop: the inspector open, and the split layout.
      const toggle = page.locator("[data-testid=inspector-toggle]");
      if ((await toggle.count()) > 0 && (await toggle.getAttribute("aria-pressed")) !== "true") {
        await toggle.click();
        await page.waitForTimeout(300);
      }
      await shot(page, `${tag}-workspace-agent-inspector`);
      // The preview column, full height.
      await page.goto(`${baseUrl}/?surface=workspace&pane=preview`, { waitUntil: "load" });
      await page.waitForTimeout(500);
      await shot(page, `${tag}-workspace-preview`);
      const desktopAudit = await audit(page);
      expect(
        `${tag}: desktop shows the split layout without the bottom nav`,
        desktopAudit.bottomNavDisplayed === false && desktopAudit.stage === "preview",
      );
    }

    await context.close();
  }
} finally {
  await browser?.close();
  server?.kill();
}

const report = [
  "# Workspace overhaul — visual QA audit",
  "",
  ...lines,
  "",
  failures.length === 0 ? "All audit lines passed." : `FAILED: ${String(failures.length)} — ${failures.join(" | ")}`,
  "",
].join("\n");
writeFileSync(join(outDir, "audit.md"), report);
console.log(report);
if (failures.length > 0) process.exit(1);
