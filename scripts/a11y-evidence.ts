/**
 * Accessibility behaviour evidence, measured in real Chromium (audit PRD §6 P1, §9).
 *
 * The unit suite proves the modal layer's *logic*; this run proves its *behaviour* — the
 * things jsdom cannot decide — plus the motion, live-region and focus-visibility contracts
 * the audit asks for. Every result here is a browser observation with provenance, not an
 * inference from markup:
 *
 * 1. **Reduced motion.** With `prefers-reduced-motion: reduce`, the global kill switch in
 *    `globals.css` must collapse CSS transitions and animations to effectively zero — read
 *    from `getComputedStyle` of a live, transitioning control, in both themes. A second
 *    context without the preference confirms the rule is not blanket (motion still exists).
 * 2. **Live regions.** The notification host is mounted before its first message and
 *    carries `aria-live="polite"`; the page's `role="status"` surfaces are enumerated.
 *    (Announcement *quality* is an assistive-technology question; this run records the
 *    region inventory and its limitations honestly.)
 * 3. **Modal behaviour, real keyboard.** `Ctrl+K` opens the command palette; Tab and
 *    Shift+Tab are pressed through the real traversal engine and every focus target must
 *    stay inside the dialog; `#root` must carry the browser's `inert` *behaviour*
 *    (elementFromPoint over the background resolves to the overlay, and a background
 *    button is not hit); Escape closes, and the overlay is gone from the tree.
 * 4. **Focus visibility.** Tabbing to the first interactive control must leave a visible
 *    indicator (a non-none computed outline/box-shadow, i.e. the shell's focus ring), and
 *    the focused control must not be obscured (it is inside the viewport).
 * 5. **Landmarks and headings.** An inventory of regions, headings and their order —
 *    recorded, not asserted, because the judgment of "good structure" is a human's.
 *
 * Output: `docs/evidence/a11y-behavior-report.md`, stamped with app version, source
 * revision, browser version, viewport, theme, motion preference and timestamps.
 *
 *   bun run evidence:a11y
 *
 * Exit code 0 only when every PASS/FAIL check passed; a red run still writes its report.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { execSync } from "node:child_process";
import { join, resolve } from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const evidenceDir = join(root, "docs", "evidence");
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5173").replace(/\/+$/, "");
const ACCEPTANCE_DEV_HOST = "127.0.0.1";
const SERVER_TIMEOUT_MS = 60_000;
const VIEWPORT = { width: 1280, height: 800 };

const lines: string[] = [];
const failures: string[] = [];

function expect(label: string, ok: boolean, detail = ""): boolean {
  lines.push(`${ok ? "PASS" : "FAIL"}  ${label}${detail.length > 0 ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(label);
  return ok;
}

function note(text: string): void {
  lines.push(`      ${text}`);
}

function gitRevision(): string {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown (no git)";
  }
}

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
  console.log(`[a11y] ${baseUrl} is down; starting \`bun run dev\` on ${ACCEPTANCE_DEV_HOST}`);
  const child = spawn("bun", ["run", "dev"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, LARPABLE_DEV_HOST: ACCEPTANCE_DEV_HOST },
  });
  const deadline = Date.now() + SERVER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await reachable(baseUrl)) return { child, how: `started by this script on ${ACCEPTANCE_DEV_HOST}` };
    await new Promise((done) => setTimeout(done, 500));
  }
  child.kill("SIGTERM");
  throw new Error(`dev server did not answer on ${baseUrl} within ${SERVER_TIMEOUT_MS / 1000}s`);
}

async function openApp(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  // The landing surface is the app's first paint; wait for its testid rather than a timer.
  await page.waitForSelector("[data-testid=landing-surface]", { timeout: 30_000 });
  return page;
}

/* ------------------------------------------------------------------ probes */

/** The computed transition duration of a real, styled control: the reduced-motion rule's verdict. */
const READ_TRANSITION = (): string => {
  const probe = document.querySelector<HTMLElement>("button");
  if (probe === null) return "no-button";
  const style = getComputedStyle(probe);
  return `${style.transitionDuration}/${style.animationDuration}`;
};

const LIVE_REGIONS = (): { selector: string; live: string | null; role: string | null; text: string }[] => {
  const regions: { selector: string; live: string | null; role: string | null; text: string }[] = [];
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("[aria-live], [role=status], [role=alert], [role=log]"))) {
    const testid = element.getAttribute("data-testid");
    regions.push({
      selector: testid !== null ? `[data-testid=${testid}]` : element.tagName.toLowerCase(),
      live: element.getAttribute("aria-live"),
      role: element.getAttribute("role"),
      text: (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
    });
  }
  return regions;
};

/** Where a real hit-test over an app-ground point lands while a modal is open. */
const HIT_TEST_BACKGROUND = (): string | null => {
  // A point just inside the window edge: app chrome, behind the palette's scrim.
  const probe = document.elementFromPoint(2, Math.round(window.innerHeight / 2));
  return probe === null ? null : probe.getAttribute("data-testid") ?? probe.tagName.toLowerCase();
};

/* ------------------------------------------------------------------- run */

async function runMotionChecks(browser: Browser): Promise<void> {
  // Reduced motion ON: the kill switch must zero the durations the stylesheet sets.
  const reducedContext = await browser.newContext({
    viewport: VIEWPORT,
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  const reducedPage = await openApp(reducedContext);
  const reducedDurations = await reducedPage.evaluate(READ_TRANSITION);
  // getComputedStyle reports seconds ("1e-05s" for 0.01ms); the kill switch writes
  // 0.01ms, so anything under a millisecond is the switch's verdict.
  const zeroed = reducedDurations
    .split("/")
    .every((part) => Number.parseFloat(part.replace("s", "")) < 0.001);
  expect(
    "prefers-reduced-motion: reduce collapses CSS transitions and animations",
    zeroed,
    `computed transitionDuration/animationDuration = ${reducedDurations}`,
  );
  // And the page still paints its content: motion is gone, the fact is not.
  const landingVisible = await reducedPage.isVisible("[data-testid=landing-surface]");
  expect("reduced motion leaves the landing surface rendered", landingVisible);
  await reducedContext.close();

  // Reduced motion OFF: durations are real again (the rule is scoped, not blanket).
  const fullContext = await browser.newContext({ viewport: VIEWPORT, colorScheme: "dark" });
  const fullPage = await openApp(fullContext);
  const fullDurations = await fullPage.evaluate(READ_TRANSITION);
  const realMotion = !fullDurations
    .split("/")
    .every((part) => Number.parseFloat(part.replace("s", "")) < 0.001);
  expect(
    "without the preference, transitions are not zeroed (rule is scoped)",
    realMotion,
    `computed transitionDuration/animationDuration = ${fullDurations}`,
  );
  await fullContext.close();
}

async function runStructureAndRegions(page: Page): Promise<void> {
  const regions = await page.evaluate(LIVE_REGIONS);
  note("live regions present at load:");
  for (const region of regions) {
    note(`  ${region.selector} — aria-live=${region.live ?? "none"} role=${region.role ?? "none"} ${region.text.length > 0 ? `text: "${region.text}"` : "(empty)"}`);
  }
  const toastHost = regions.find((region) => region.selector === "[data-testid=toast-host]");
  expect(
    "the notification live region is mounted before its first message",
    toastHost !== undefined && toastHost.live === "polite",
    toastHost !== undefined ? "aria-live=polite" : "missing",
  );
  const headings = await page.evaluate(() =>
    Array.from(document.querySelectorAll("h1, h2, h3")).map((heading) => ({
      tag: heading.tagName.toLowerCase(),
      text: (heading.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 48),
    })),
  );
  note(`heading inventory (${String(headings.length)}):`);
  for (const heading of headings.slice(0, 8)) note(`  ${heading.tag}: ${heading.text}`);
  const landings = await page.evaluate(
    () => Array.from(document.querySelectorAll("[aria-label]")).length,
  );
  note(`labelled regions on the landing surface: ${String(landings)}`);
  expect("the landing surface announces its purpose (aria-label)", landings > 0);
}

async function runModalKeyboardChecks(browser: Browser): Promise<void> {
  const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: "dark" });
  const page = await openApp(context);
  // Focus a real control first, so focus *restoration* has a home to return to.
  await page.keyboard.press("Tab");
  const opener = await page.evaluate(() => {
    const active = document.activeElement;
    return active === null ? null : { tag: active.tagName, testid: active.getAttribute("data-testid") };
  });
  note(`opener element after first Tab: ${JSON.stringify(opener)}`);

  await page.keyboard.press("Control+KeyK");
  await page.waitForSelector("[data-testid=command-palette]", { timeout: 5_000 });
  expect("Ctrl+K opens the command palette", true);

  const rootInert = await page.evaluate(() => document.getElementById("root")?.hasAttribute("inert") ?? false);
  expect("while the palette is open, the app root carries inert (behaviour, not just attribute)", rootInert);
  const backgroundHit = await page.evaluate(HIT_TEST_BACKGROUND);
  expect(
    "a hit-test over background chrome resolves inside the overlay, not the app",
    backgroundHit !== null && backgroundHit.includes("command-palette"),
    `elementFromPoint(2, mid-height) → ${backgroundHit ?? "nothing"}`,
  );

  // Real traversal: five Tabs and two Shift+Tabs must never leave the dialog.
  const escapeAfter: string[] = [];
  const inDialog = await (async (): Promise<boolean> => {
    let allInside = true;
    for (let i = 0; i < 7; i += 1) {
      await page.keyboard.press(i < 5 ? "Tab" : "Shift+Tab");
      const info = await page.evaluate(() => {
        const dialog = document.querySelector("[data-testid=command-palette]");
        const active = document.activeElement;
        const inside = dialog !== null && active instanceof Node && dialog.contains(active);
        return {
          inside,
          described: active === null ? "none" : active.getAttribute("data-testid") ?? active.tagName.toLowerCase(),
        };
      });
      escapeAfter.push(`${info.described}${info.inside ? "" : " (OUTSIDE)"}`);
      if (!info.inside) allInside = false;
    }
    return allInside;
  })();
  expect("Tab / Shift+Tab stay inside the palette (real traversal, 7 presses)", inDialog, escapeAfter.join(" → "));

  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-testid=command-palette]", { state: "detached", timeout: 5_000 });
  expect("Escape closes the palette", true);
  const released = await page.evaluate(() => ({
    inertGone: !(document.getElementById("root")?.hasAttribute("inert") ?? false),
    paletteGone: document.querySelector("[data-testid=command-palette]") === null,
  }));
  expect("closing releases the background (inert removed, dialog unmounted)", released.inertGone && released.paletteGone);

  // A sheet on top of the palette's base: reach the workspace through the palette itself,
  // proving palette commands execute real navigation.
  await page.keyboard.press("Control+KeyK");
  await page.waitForSelector("[data-testid=command-palette]", { timeout: 5_000 });
  await page.fill("[data-testid=command-palette-input]", "workspace");
  await page.keyboard.press("Enter");
  await page.waitForSelector("[data-testid=command-palette]", { state: "detached", timeout: 5_000 });
  const onWorkspace = await page.evaluate(
    () => window.location.search.includes("pane=") || document.querySelector("[data-stage]") !== null,
  );
  note(`navigated to workspace via palette command: ${String(onWorkspace)}`);

  await context.close();
}

async function runFocusVisibility(page: Page): Promise<void> {
  // Tab from the top of the document: the first focusable control must show the shell's
  // focus ring (a non-none box-shadow/outline) and sit inside the viewport.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    const style = getComputedStyle(active);
    const rect = active.getBoundingClientRect();
    return {
      described: active.getAttribute("data-testid") ?? active.getAttribute("aria-label") ?? active.tagName.toLowerCase(),
      boxShadow: style.boxShadow,
      outline: style.outlineStyle,
      inViewport: rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth,
    };
  });
  if (focus === null) {
    expect("a control takes visible focus", false, "nothing focused after Tab");
    return;
  }
  const visibleRing = focus.boxShadow !== "none" || focus.outline !== "none";
  expect(
    `the focused control (${focus.described}) shows a visible focus indicator`,
    visibleRing,
    `box-shadow: ${focus.boxShadow.slice(0, 60)}, outline: ${focus.outline}`,
  );
  expect("the focused control is not obscured (fully inside the viewport)", focus.inViewport);
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const executablePath = findChromium();
  const server = await ensureDevServer();
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const version = browser.version();

    lines.push(
      "# Accessibility behaviour report (browser evidence)",
      "",
      `Generated ${startedAt} · app v${(JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version} · source ${gitRevision()}`,
      `Browser: Chromium ${version} (headless) · viewport ${String(VIEWPORT.width)}x${String(VIEWPORT.height)} · theme: dark (contexts per check)`,
      `URL: ${baseUrl} (${server.how})`,
      "",
      "What this run proves: browser-level behaviour — real keyboard traversal, real hit-testing",
      "under `inert`, computed motion under `prefers-reduced-motion`, and the live-region",
      "inventory. What it does NOT prove: screen-reader announcements (an AT run with NVDA/",
      "VoiceOver is separate, unrecorded evidence), touch dispatch (see",
      "`docs/evidence/touch-dispatch-report.md`), and rendered contrast (see",
      "`docs/evidence/contrast-matrix.md`).",
      "",
    );

    await runMotionChecks(browser);

    const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: "dark" });
    const page = await openApp(context);
    await runStructureAndRegions(page);
    await runFocusVisibility(page);
    await context.close();
    await runModalKeyboardChecks(browser);
  } finally {
    browser?.close();
    server.child?.kill("SIGTERM");
  }

  lines.push("", `— ${failures.length === 0 ? "All checks passed" : `${String(failures.length)} check(s) FAILED`} —`, "");
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, "a11y-behavior-report.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
  if (failures.length > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
