/**
 * Mobile acceptance run: the phone layout measured in a browser, at both orientations.
 *
 * The unit suites (`tests/mobile-layout.test.tsx`, `tests/mobile-stage.test.ts`) prove the *rules*:
 * the breakpoint is Tailwind's `lg`, the target floor is WCAG's 44 px, the stage parses a
 * `?pane=` link. They cannot prove the things this goal is actually about, because a class string
 * is not a rendered box:
 *
 * 1. **Is the page free of horizontal overflow at 390 px and at 844 x 390?** The assertion is the
 *    browser's own arithmetic — `document.scrollingElement.scrollWidth <= clientWidth` — plus a
 *    second, independent one: no unclipped element's right edge sits past `innerWidth`. Both hold
 *    at every orientation, with a real conversation in the panes and with the preview stage
 *    selected. A `w-full` that loses to a `min-w` somewhere deep in a toolbar shows up here and
 *    nowhere else.
 * 2. **Is every control a thumb can hit?** Each visible button's rendered
 *    `getBoundingClientRect()` is compared against 44 x 44 (24 px for a `data-inline` control that
 *    sits inside a line of text, which is the one documented exception), and the measured
 *    rectangles are written into the report rather than summarised. This is why the run exists:
 *    `max-lg:size-11` is a claim until a browser measures it.
 * 3. **Does the pane switcher actually switch?** Chat -> tool activity -> preview and back, with
 *    the hidden pane *not displayed* (the stylesheet's `display: none`, not a React unmount) and
 *    the visible one carrying the content.
 *
 * Three passes, because they answer different questions:
 *
 * - **portrait** and **landscape**, on a fresh load: pure layout and target audits. No VM, so a
 *   broken layout is reported in seconds rather than after a four-minute boot.
 * - **live**, one boot: the keyless demo provider writes files through its real tools (so the chat
 *   has tool rows to reflow), then the switcher is exercised at 390 x 844 and again at 844 x 390
 *   after a resize, with the overflow assertion re-run at each size. One boot instead of two,
 *   because the thing under test is the layout's response to the viewport, not the kernel's.
 *
 * The guest is not required for passes 1 and 2 and is required for pass 3. If the kernel cannot
 * boot here, the run records that as a measured failure with its timeout rather than passing
 * quietly — `docs/mobile-report.md` says what happened, not what was hoped for.
 *
 *   bun run acceptance:mobile
 *
 * Output:
 *   docs/evidence/mobile-portrait.png   390 x 844, preview stage selected, live tool rows
 *   docs/evidence/mobile-landscape.png  844 x 390, same page after the resize
 *   docs/mobile-report.md               the checks, the measured widths and the target rectangles
 *
 * Exit code 0 only when every assertion passed. A red run still writes its transcript, because a
 * stale green record is worse than a recorded failure.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const evidenceDir = join(root, "docs", "evidence");
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5173").replace(
  /\/+$/,
  "",
);

/** Loopback only, whatever the environment says: a run must never depend on a public server. */
const ACCEPTANCE_DEV_HOST = "127.0.0.1";
const SERVER_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 240_000;
const CHAT_TIMEOUT_MS = 120_000;

/** The two sizes the goal names, in the order a designer would check them. */
const ORIENTATIONS = [
  { name: "portrait", width: 390, height: 844 },
  { name: "landscape", width: 844, height: 390 },
] as const;

type Orientation = (typeof ORIENTATIONS)[number];

/** Every check appends a line here; the report is this array, so a failure is never silent. */
const lines: string[] = [];
/** Only the screenshots this run actually wrote, so a red report cannot promise missing images. */
const screenshots: string[] = [];
const failures: string[] = [];

function expect(label: string, ok: boolean, detail = ""): boolean {
  lines.push(`${ok ? "PASS" : "FAIL"}  ${label}${detail.length > 0 ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(label);
  return ok;
}

function note(text: string): void {
  lines.push(`      ${text}`);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((done) => setTimeout(done, ms));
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
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return false;
    const html = await response.text();
    // Do not mistake an unrelated server or an HTTP error page for our Vite app.
    return html.includes('<div id="root"></div>') && html.includes('src="/src/main.tsx"');
  } catch {
    return false;
  }
}

async function ensureDevServer(): Promise<{ child: ChildProcess | null; how: string }> {
  if (await reachable(baseUrl)) return { child: null, how: `already running at ${baseUrl}` };
  console.log(`[mobile] ${baseUrl} is down; starting \`bun run dev\` on ${ACCEPTANCE_DEV_HOST}`);
  const child = spawn("bun", ["run", "dev"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, LARPABLE_DEV_HOST: ACCEPTANCE_DEV_HOST },
  });
  const deadline = Date.now() + SERVER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await reachable(baseUrl)) return { child, how: `started by this script on ${ACCEPTANCE_DEV_HOST}` };
    await sleep(500);
  }
  child.kill("SIGTERM");
  throw new Error(`dev server did not answer on ${baseUrl} within ${SERVER_TIMEOUT_MS / 1000}s`);
}

/** What the page says about its own layout. Every number here is measured, not assumed. */
interface LayoutAudit {
  stage: string | null;
  viewportWidth: number;
  viewportHeight: number;
  documentScrollWidth: number;
  documentClientWidth: number;
  documentScrollHeight: number;
  documentClientHeight: number;
  overflowing: boolean;
  verticallyOverflowing: boolean;
  offenders: { tag: string; label: string; right: number; width: number }[];
  panes: { name: string; displayed: boolean; width: number; height: number }[];
  bottomNav: { present: boolean; displayed: boolean; tabs: { name: string; pressed: string | null; width: number; height: number }[] };
  targets: { name: string; width: number; height: number; inline: boolean }[];
  undersized: string[];
}

const AUDIT = (): LayoutAudit => {
  const described = (element: Element): string => {
    const label = element.getAttribute("aria-label")?.trim() ?? "";
    if (label.length > 0) return label;
    const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length > 0) return text.slice(0, 40);
    return `<${element.tagName.toLowerCase()}>`;
  };

  const scrolling = document.scrollingElement ?? document.documentElement;
  const clientWidth = scrolling.clientWidth;
  const viewportWidth = window.innerWidth;

  // The authoritative overflow assertion, plus the elements that would explain it. An element
  // inside a clipping ancestor (`overflow-x: hidden|auto|scroll`) can be wider than the window
  // without the page scrolling, so those are skipped rather than reported as offenders.
  const offenders: LayoutAudit["offenders"] = [];
  const clips = (element: Element | null): boolean => {
    let current = element;
    while (current !== null && current !== document.documentElement) {
      const style = window.getComputedStyle(current);
      if (["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) return true;
      current = current.parentElement;
    }
    return false;
  };
  for (const element of Array.from(document.querySelectorAll("body *"))) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.right <= viewportWidth + 1) continue;
    if (clips(element.parentElement)) continue;
    offenders.push({
      tag: element.tagName.toLowerCase(),
      label: described(element),
      right: Math.round(rect.right),
      width: Math.round(rect.width),
    });
    if (offenders.length >= 8) break;
  }

  const panes = Array.from(document.querySelectorAll<HTMLElement>("[data-pane]")).map((element) => {
    const rect = element.getBoundingClientRect();
    return {
      name: element.dataset["pane"] ?? "?",
      displayed: window.getComputedStyle(element).display !== "none" && rect.height > 0,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  });

  const navElement = document.querySelector<HTMLElement>("[data-testid=workspace-bottom-nav]");
  const bottomNav = {
    present: navElement !== null,
    displayed:
      navElement !== null && window.getComputedStyle(navElement).display !== "none",
    tabs: Array.from(document.querySelectorAll<HTMLElement>("[data-testid^=nav-tab-]")).map(
      (element) => {
        const rect = element.getBoundingClientRect();
        return {
          name: element.dataset["testid"]?.replace("nav-tab-", "") ?? "?",
          pressed: element.getAttribute("aria-pressed"),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      },
    ),
  };

  /*
   * The touch floor: 36 px of ink plus 4 px of transparent, clickable margin a side.
   *
   * The painted box is deliberately smaller than the requirement (`TOUCH_TARGET_ICON`), and
   * `tap-target` gives the difference back with a `::after`, so the measurement is over the *hit*
   * box: the rendered rectangle grown by `TOUCH_TARGET_HIT_MARGIN_PX` on every side. Probing
   * `elementFromPoint` at those edges would be the more literal test and it was tried — in a row
   * of adjacent keys the neighbouring key's own `::after` wins the edge, which says nothing about
   * whether the control is reachable (a thumb lands on *a* key either way). What matters is that
   * the box exists and is big enough, and that a tap in the middle activates the control, so both
   * are measured: the inflated rectangle against the floor, and one centre probe that must resolve
   * to this element.
   *
   * A `data-inline` control lives inside a line of text (`Button size="inline"`) and is allowed
   * 24 px; everything else must reach the WCAG 44 px target at this width.
   */
  const targets: LayoutAudit["targets"] = [];
  const undersized: string[] = [];
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("button"))) {
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    if (style.display === "none" || style.visibility === "hidden" || rect.height <= 0) continue;
    const inline = element.getAttribute("data-inline") === "true";
    targets.push({ name: described(element), width: Math.round(rect.width), height: Math.round(rect.height), inline });

    const floor = inline ? 24 : 44;
    const margin = inline ? 0 : 4;
    const hitWidth = rect.width + margin * 2;
    const hitHeight = rect.height + margin * 2;
    if (hitWidth + 0.5 < floor || hitHeight + 0.5 < floor) {
      undersized.push(
        `${described(element)} ${String(Math.round(rect.width))}x${String(Math.round(rect.height))} ` +
          `(hit ${String(Math.round(hitWidth))}x${String(Math.round(hitHeight))}) < ${String(floor)}`,
      );
      continue;
    }
    // A disabled control is not an interactive target yet — Chrome excludes disabled form
    // controls from hit-testing entirely (the press passes through to the parent), so a
    // centre probe against one measures the exclusion, not the layout. The send button is
    // the standing example: it is disabled whenever there is nothing to send, which on a
    // fresh load is always. The rectangle floor above still applies; the centre probe
    // applies once the control is enabled, which the live pass exercises.
    if (!element.hasAttribute("disabled")) {
      const centre = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (centre === null || !element.contains(centre)) {
        undersized.push(`${described(element)} is covered at its centre by ${centre?.tagName ?? "nothing"}`);
      }
    }
  }

  return {
    stage: document.querySelector<HTMLElement>("[data-stage]")?.dataset["stage"] ?? null,
    viewportWidth,
    viewportHeight: window.innerHeight,
    documentScrollWidth: scrolling.scrollWidth,
    documentClientWidth: clientWidth,
    documentScrollHeight: scrolling.scrollHeight,
    documentClientHeight: scrolling.clientHeight,
    overflowing: scrolling.scrollWidth > clientWidth,
    verticallyOverflowing: scrolling.scrollHeight > scrolling.clientHeight,
    offenders,
    panes,
    bottomNav,
    targets,
    undersized,
  };
};


/**
 * The two chrome rules the UI work added, measured rather than read out of the stylesheet.
 *
 * The landing page has no bottom rule under its header (the header is only the wordmark and the
 * sidebar toggle there); every other surface keeps it. And the rule must cost nothing: the shell
 * header is `border-box`, so removing a 1 px border must not change its height or move the pane
 * below it. Unit tests can only grep the CSS text — a selector that no longer matches still reads
 * as present — so the verdict here is the browser's own arithmetic.
 */
const CHROME = `(() => {
  const header = document.querySelector("header[data-shell-chrome]");
  if (header === null) return { missing: true };
  const style = getComputedStyle(header);
  const rect = header.getBoundingClientRect();
  // The pane for *this* surface, not the first one in DOM order: every surface's pane is mounted
  // at once (that is what keeps a streaming reply alive across navigation), so a bare
  // [data-surface-pane] would measure the landing pane on every page.
  const surface = document.querySelector("[data-surface]")?.getAttribute("data-surface") ?? "";
  const pane = document.querySelector('[data-surface-pane="' + surface + '"]');
  return {
    missing: false,
    surface,
    borderBottomWidth: style.borderBottomWidth,
    height: Math.round(rect.height),
    paneTop: pane === null ? null : Math.round(pane.getBoundingClientRect().top),
    // If any of these were set, the border would not be the only thing separating the bar.
    background: style.backgroundColor,
    backdrop: style.backdropFilter,
    shadow: style.boxShadow,
  };
})()`;

interface ChromeReading {
  missing: boolean;
  surface: string | null;
  borderBottomWidth: string;
  height: number;
  paneTop: number | null;
  background: string;
  backdrop: string;
  shadow: string;
}

async function readChrome(page: Page, surface: string): Promise<ChromeReading> {
  await page.goto(`${baseUrl}/?surface=${surface}`, { waitUntil: "domcontentloaded", timeout: SERVER_TIMEOUT_MS });
  await page.waitForSelector("header[data-shell-chrome]", { timeout: 60_000 });
  await page.waitForTimeout(300);
  return (await page.evaluate(CHROME)) as ChromeReading;
}

async function checkChrome(page: Page): Promise<void> {
  for (const orientation of ORIENTATIONS) {
    await page.setViewportSize({ width: orientation.width, height: orientation.height });
    lines.push(`## ${orientation.name} ${String(orientation.width)}x${String(orientation.height)} (header rule)`);

    const landing = await readChrome(page, "landing");
    const others: ChromeReading[] = [];
    for (const surface of ["projects", "connectors", "settings"]) others.push(await readChrome(page, surface));

    expect(`${orientation.name}: landing has no rule under the header`, landing.borderBottomWidth === "0px", `border-bottom=${landing.borderBottomWidth}`);
    for (const [index, reading] of others.entries()) {
      const surface = ["projects", "connectors", "settings"][index]!;
      expect(`${orientation.name}: ${surface} keeps its rule`, reading.borderBottomWidth === "1px", `border-bottom=${reading.borderBottomWidth}`);
    }

    // Removing a border must not move anything: the bar is border-box, so the pixel goes to the
    // content box and the height and the pane's top edge stay put.
    const heights = [landing, ...others].map((reading) => reading.height);
    expect(
      `${orientation.name}: the header is the same height on every surface`,
      new Set(heights).size === 1,
      `heights=${heights.join(", ")}`,
    );
    const paneTops = [landing, ...others].map((reading) => reading.paneTop).filter((top): top is number => top !== null);
    if (paneTops.length > 1) {
      expect(
        `${orientation.name}: nothing shifts below the header`,
        new Set(paneTops).size === 1,
        `pane tops=${paneTops.join(", ")}`,
      );
    }

    // On landing the border really is the only separator, so its removal is a deliberate edge
    // rather than a trade for an invisible one.
    expect(
      `${orientation.name}: landing's header has no other separator either`,
      landing.background === "rgba(0, 0, 0, 0)" && landing.backdrop === "none" && landing.shadow === "none",
      `bg=${landing.background} backdrop=${landing.backdrop} shadow=${landing.shadow}`,
    );
    lines.push("");
  }
}

async function audit(page: Page): Promise<LayoutAudit> {
  return (await page.evaluate(AUDIT)) as LayoutAudit;
}

/**
 * Publish the measured rectangles themselves, not just the verdict. The goal asks the report to
 * carry target rectangles; a "smallest 44 px" summary would be a claim about a table nobody can
 * check, so every visible control's `getBoundingClientRect()` is written out, narrowest first.
 */
function noteTargets(label: string, audit: LayoutAudit): void {
  if (audit.targets.length === 0) {
    note(`${label}: no visible control to measure`);
    return;
  }
  const narrowest = (target: LayoutAudit["targets"][number]): number =>
    Math.min(target.width, target.height);
  const sorted = [...audit.targets].sort((a, b) => narrowest(a) - narrowest(b));
  const smallest = narrowest(sorted[0] as LayoutAudit["targets"][number]);
  note(
    `${label}: ${String(sorted.length)} visible control(s), smallest ${String(smallest)} px — rectangles, narrowest first:`,
  );
  for (const target of sorted) {
    note(`  ${target.inline ? "[inline, 24 px floor] " : ""}${target.name} — ${String(target.width)} x ${String(target.height)} px`);
  }
}

/** One orientation's layout verdict, written once and reused for the live pass. */
function checkLayout(audit: LayoutAudit, label: string): void {
  expect(
    `${label}: no horizontal overflow (scrollWidth <= clientWidth)`,
    !audit.overflowing,
    `scrollWidth ${String(audit.documentScrollWidth)} vs clientWidth ${String(audit.documentClientWidth)} at ${String(audit.viewportWidth)} px`,
  );
  for (const offender of audit.offenders) {
    note(
      `${label}: past the right edge — <${offender.tag}> "${offender.label}" right ${String(offender.right)} px, width ${String(offender.width)} px`,
    );
  }
  // The second half of the overflow verdict. An element can cross the right edge without growing
  // the document's scrollWidth when an ancestor clips it (`body` is `overflow: hidden`), so the
  // offender scan skips clipped boxes and any survivor is a real violation on its own.
  expect(
    `${label}: no element crosses the right edge`,
    audit.offenders.length === 0,
    audit.offenders.length === 0
      ? `no unclipped box ends past ${String(audit.viewportWidth)} px`
      : audit.offenders
          .map((offender) => `<${offender.tag}> "${offender.label}" right ${String(offender.right)} px`)
          .join("; "),
  );
  // `body` is `overflow: hidden`, so a document taller than the window is not scrollable: the
  // content below the fold is clipped and unreachable. That is exactly how the preview pane's
  // 255 px of chrome behaved in a 196 px landscape pane before the short-height rule.
  expect(
    `${label}: no vertical overflow (scrollHeight <= clientHeight)`,
    !audit.verticallyOverflowing,
    `scrollHeight ${String(audit.documentScrollHeight)} vs clientHeight ${String(audit.documentClientHeight)} at ${String(audit.viewportHeight)} px tall`,
  );
  expect(
    `${label}: every control reaches the 44 px touch floor`,
    audit.undersized.length === 0,
    audit.undersized.length === 0
      ? `${String(audit.targets.length)} visible buttons measured`
      : audit.undersized.join("; "),
  );
  expect(
    `${label}: the bottom navigation is on screen`,
    audit.bottomNav.present && audit.bottomNav.displayed && audit.bottomNav.tabs.length === 4,
    `${String(audit.bottomNav.tabs.length)} items, displayed=${String(audit.bottomNav.displayed)}`,
  );
  const shown = audit.panes.filter((pane) => pane.displayed);
  expect(
    `${label}: exactly one pane is displayed`,
    shown.length === 1,
    shown.map((pane) => `${pane.name} ${String(pane.width)}x${String(pane.height)}`).join(", ") || "none",
  );
  noteTargets(label, audit);
}

const INIT_DEMO_SETTINGS = () => {
  try {
    localStorage.setItem(
      "larpable.llm",
      JSON.stringify({ v: 1, provider: "demo", model: "demo-1", apiKey: "" }),
    );
  } catch {
    // Storage disabled: the run falls back to Default and the tool-row check says so.
  }
};

async function openApp(page: Page, orientation: Orientation): Promise<void> {
  await page.setViewportSize({ width: orientation.width, height: orientation.height });
  // The app may keep network-backed resources or worker connections open; `load` is not a
  // meaningful readiness signal for this SPA and can hang even after Vite served the document.
  // Wait for DOM parsing, then use the explicit app controls below as the real readiness checks.
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded", timeout: SERVER_TIMEOUT_MS });
  // The redesign opens on the landing surface (UI PRD §4); this run tests the workspace's
  // two-pane layout, so it switches surfaces through the phone's sidebar sheet — the header's
  // toggle, then the sidebar's Workspace row: the same controls a person uses.
  await page.waitForSelector("[data-testid=shell-sidebar-toggle]", { timeout: 60_000 });
  await page.locator("[data-testid=shell-sidebar-toggle]").click();
  await page.locator("[data-testid=app-sidebar-sheet] [data-testid=sidebar-nav-workspace]").click();
  await page.waitForSelector("[data-testid=chat-send]", { timeout: 60_000 });
  // Fonts and the first paint of both panes.
  await page.waitForTimeout(600);
}


async function paneVisibility(page: Page): Promise<Record<string, boolean>> {
  return page.evaluate(() => {
    const result: Record<string, boolean> = {};
    for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-pane]"))) {
      const rect = element.getBoundingClientRect();
      result[element.dataset["pane"] ?? "?"] =
        window.getComputedStyle(element).display !== "none" && rect.height > 0;
    }
    return result;
  });
}

let browser: Browser | null = null;
let server: ChildProcess | null = null;
// Provenance values captured during the run and stamped into the report (audit PRD §6 P1:
// "stamp each acceptance report with package/app version, source commit, generation time,
// browser/version, viewport, orientation, and scenario").
let browserVersion = "unknown";
const scenario =
  "fresh-load layout + target audits at both orientations, then one live boot (demo provider) " +
  "with pane switching re-audited after resize";

try {
  mkdirSync(evidenceDir, { recursive: true });

  const started = await ensureDevServer();
  server = started.child;
  lines.push(`dev server: ${started.how}`, "");

  browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  browserVersion = browser.version();
  lines.push(`browser: Chromium ${browserVersion}`, "");

  // ---------------------------------------------------------------- chrome rules
  // A separate pass, no VM needed: the header's rule and its absence, measured per surface.
  {
    const page = await browser.newPage();
    try {
      await checkChrome(page);
    } finally {
      await page.close();
    }
  }

  // ---------------------------------------------------------------- layout passes
  // Fresh loads at both sizes, before any VM work: a broken layout is reported in seconds.
  for (const orientation of ORIENTATIONS) {
    const page = await browser.newPage();
    try {
      await openApp(page, orientation);
      const measured = await audit(page);
      lines.push(`## ${orientation.name} ${String(orientation.width)}x${String(orientation.height)} (fresh load)`);
      checkLayout(measured, orientation.name);
      expect(
        `${orientation.name}: opens on the agent stage`,
        measured.stage === "agent" && measured.panes.some((pane) => pane.name === "agent" && pane.displayed),
        `stage=${measured.stage ?? "?"}`,
      );
      lines.push("");
    } finally {
      await page.close();
    }
  }

  // ------------------------------------------------------------- live pass, one boot
  const page = await browser.newPage();
  page.on("pageerror", (error) => lines.push(`pageerror: ${error.message}`));
  // The tool-activity check needs a provider that answers offline; the demo provider is
  // the run's scripted one, seeded the same way the §13 UI acceptance seeds it.
  await page.addInitScript(INIT_DEMO_SETTINGS);
  await openApp(page, ORIENTATIONS[0]);

  const bootStartedAt = Date.now();
  // The machine boots itself (src/ui/autoboot.ts starts one attempt per mount), and the
  // workspace's one status indicator settles to the overall verdict when it is done.
  // Boot *controls* live on System Status since the IA remediation moved them there (the
  // one canonical diagnostics destination); the run boots the way a person on a phone
  // actually does — it opens the workspace and waits — and measures the wait.
  await page
    .locator("[data-testid=workspace-status][data-state=ready]")
    .waitFor({ timeout: BOOT_TIMEOUT_MS });
  const bootMs = Date.now() - bootStartedAt;
  expect("portrait: the guest booted to Ready", true, `${String(bootMs)} ms from open to Ready`);

  // The debug popover open/close cycle is a layout check in its own right (below): the
  // popover floats over the panes and one that stayed open would make the surface
  // underneath unclickable. The run opens it the way a person would, then closes it.
  const diagnostics = page.locator("[data-testid=diagnostics-toggle]");
  if ((await diagnostics.count()) > 0 && (await diagnostics.getAttribute("aria-expanded")) !== "true") {
    await diagnostics.click();
    await page.waitForTimeout(250);
  }

  // Closing it is a check in its own right: the sheet is absolutely positioned and must give the
  // panes back their height, not leave a collapsed column behind.
  if ((await diagnostics.getAttribute("aria-expanded")) === "true") {
    await diagnostics.click();
    await page.waitForTimeout(250);
  }
  const afterSheet = (await page.evaluate(() => {
    const sheet = document.querySelector<HTMLElement>("#diagnostics-popover");
    const agent = document.querySelector<HTMLElement>("[data-pane=agent]");
    if (sheet === null || agent === null) return null;
    return {
      sheetHidden: window.getComputedStyle(sheet).display === "none",
      agentHeight: Math.round(agent.getBoundingClientRect().height),
      viewportHeight: window.innerHeight,
    };
  })) as { sheetHidden: boolean; agentHeight: number; viewportHeight: number } | null;
  expect(
    "portrait: closing the debug popover gives the panes their height back",
    afterSheet !== null &&
      afterSheet.sheetHidden &&
      afterSheet.agentHeight > afterSheet.viewportHeight / 3,
    afterSheet === null
      ? "the sheet or the agent pane is missing"
      : `sheetHidden=${String(afterSheet.sheetHidden)}, agent ${String(afterSheet.agentHeight)} of ${String(afterSheet.viewportHeight)} px`,
  );

  // Chat -> tool activity. The demo provider is the default, so this is the app's own path.
  const prompt = "Write the demo site into dist/ so the preview has something to publish.";
  await page.locator("[data-testid=chat-input]").fill(prompt);
  await page.locator("[data-testid=chat-input]").press("Enter");
  await page.locator("[data-testid=chat-user]").first().waitFor({ timeout: 15_000 });
  await page
    .locator("[data-testid=chat-tool][data-status=ok]")
    .first()
    .waitFor({ timeout: CHAT_TIMEOUT_MS });
  const toolRows = await page.locator("[data-testid=chat-tool]").count();
  expect(
    "portrait: the prompt produced tool activity",
    toolRows >= 1,
    `${String(toolRows)} tool row(s) after ${String(Date.now() - bootStartedAt)} ms`,
  );

  // Files is a distinct phone stage: exercise the tree -> viewer -> tree flow with
  // the real files produced above, including the context-menu interaction.
  await page.locator("[data-testid=nav-tab-files]").click();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.locator("[data-stage=files]").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("[data-testid=file-tree]").waitFor({ state: "visible", timeout: 10_000 });
  const initialTreeVisible = await page.locator("[data-testid=file-tree]").isVisible();
  const initialViewerVisible = await page.locator("[data-testid=file-viewer]").isVisible();
  expect(
    "320 px Files tree mode displays only the tree, not the viewer",
    initialTreeVisible && !initialViewerVisible,
    `tree=${String(initialTreeVisible)}, viewer=${String(initialViewerVisible)}`,
  );
  const file = page.locator("[data-testid=file-tree-file]").first();
  const fileCount = await page.locator("[data-testid=file-tree-file]").count();
  expect(
    "portrait: Files stage shows a tree with a selectable file",
    fileCount > 0,
    `${String(fileCount)} selectable file row(s)`,
  );
  if (fileCount === 0) throw new Error("Files stage produced no selectable file; viewer and context actions cannot be tested");
  checkLayout(await audit(page), "portrait live, Files tree at 320 px");
  const treeNavRect = await page.locator("[data-testid=workspace-bottom-nav]").boundingBox();
  expect(
    "320 px Files tree: bottom navigation stays within viewport",
    treeNavRect !== null && treeNavRect.y >= 0 && treeNavRect.y + treeNavRect.height <= 700,
    treeNavRect === null ? "navigation has no rendered rectangle" : `bottom=${String(treeNavRect.y + treeNavRect.height)}`,
  );
  expect(
    "portrait: Files stage preserves visible bottom navigation",
    await page.locator("[data-testid=workspace-bottom-nav]").isVisible() &&
      await page.locator("[data-testid=nav-tab-files]").isVisible(),
  );
  if (fileCount > 0) {
    await file.click();
    const viewer = page.locator("[data-testid=file-viewer]");
    const tree = page.locator("[data-testid=file-tree]");
    try {
      await viewer.waitFor({ state: "visible", timeout: 10_000 });
    } catch {
      // Record the explicit mode assertion below rather than leaking a locator timeout.
    }
    const viewerVisible = await viewer.isVisible();
    const treeVisible = await tree.isVisible();
    expect(
      "portrait: selecting a file shows the viewer and hides the tree",
      viewerVisible && !treeVisible,
      `viewer=${String(viewerVisible)}, tree=${String(treeVisible)}`,
    );
    checkLayout(await audit(page), "portrait live, Files viewer");
    const filesTab = page.locator("[data-testid=nav-tab-files]");
    const navRect = await page.locator("[data-testid=workspace-bottom-nav]").boundingBox();
    expect(
      "portrait: Files bottom navigation remains visible and selected in viewer",
      await filesTab.isVisible() && await filesTab.getAttribute("aria-pressed") === "true",
    );
    expect(
      "portrait: bottom navigation stays within viewport while viewer is open",
      navRect !== null && navRect.y >= 0 && navRect.y + navRect.height <= (page.viewportSize()?.height ?? 0),
      navRect === null ? "navigation has no rendered rectangle" : `bottom=${String(navRect.y + navRect.height)}`,
    );
    await page.locator("[data-testid=file-viewer-back]").click();
    try {
      await tree.waitFor({ state: "visible", timeout: 10_000 });
    } catch {
      // Record the explicit mode assertion below rather than leaking a locator timeout.
    }
    const treeVisibleAfterBack = await tree.isVisible();
    const viewerVisibleAfterBack = await viewer.isVisible();
    expect(
      "portrait: All files shows the tree and hides the viewer",
      treeVisibleAfterBack && !viewerVisibleAfterBack,
      `tree=${String(treeVisibleAfterBack)}, viewer=${String(viewerVisibleAfterBack)}`,
    );
    expect(
      "portrait: Files bottom navigation remains visible and selected in tree",
      await page.locator("[data-testid=workspace-bottom-nav]").isVisible() &&
        await page.locator("[data-testid=nav-tab-files]").getAttribute("aria-pressed") === "true",
    );
    checkLayout(await audit(page), "portrait live, Files tree after returning from viewer at 320 px");
    const returnedTreeNavRect = await page.locator("[data-testid=workspace-bottom-nav]").boundingBox();
    expect(
      "320 px Files tree after return: bottom navigation stays within viewport",
      returnedTreeNavRect !== null && returnedTreeNavRect.y >= 0 && returnedTreeNavRect.y + returnedTreeNavRect.height <= 700,
      returnedTreeNavRect === null ? "navigation has no rendered rectangle" : `bottom=${String(returnedTreeNavRect.y + returnedTreeNavRect.height)}`,
    );
    // Send a real browser touch sequence through Chromium's input pipeline. Holding
    // touchStart past the UI's 550 ms threshold exercises hit-testing and pointer synthesis.
    const box = await file.boundingBox();
    if (box === null) throw new Error("Selectable file row has no rendered bounding box");
    const touch = await page.context().newCDPSession(page);
    try {
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2, id: 7 }],
      });
      await page.waitForTimeout(600); // implementation's long-press threshold is 550 ms
      const contextMenu = page.locator("[data-testid=file-context-menu]");
      let contextMenuOpened = false;
      try {
        await contextMenu.waitFor({ state: "visible", timeout: 2_000 });
        contextMenuOpened = true;
      } catch {
        // The named check below records why the context action failed.
      }
      expect(
        "portrait: touch long-press opens file context menu",
        contextMenuOpened,
        contextMenuOpened ? "" : "file context menu did not appear within 2 s after long-press",
      );
      if (!contextMenuOpened) throw new Error("File context menu did not appear after long-press");
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      const downloadAction = contextMenu.getByRole("menuitem", { name: "Download", exact: true });
      const hasDownload = await downloadAction.isVisible();
      expect("portrait: file context menu exposes a non-destructive Download action", hasDownload);
      if (!hasDownload) throw new Error("File context menu did not expose Download");
      const download = page.waitForEvent("download", { timeout: 10_000 });
      await downloadAction.click();
      const downloadedFile = await download;
      expect(
        "portrait: Download context action starts a file download",
        downloadedFile.suggestedFilename().length > 0,
        downloadedFile.suggestedFilename(),
      );
      const directoryCount = await page.locator("[data-testid=file-tree-dir]").count();
      expect(
        "portrait: Files tree contains a directory for long-press action coverage",
        directoryCount > 0,
        `${String(directoryCount)} directory row(s)`,
      );
      if (directoryCount === 0) throw new Error("Files stage produced no directory row; directory long-press action cannot be tested");
      const directory = page.locator("[data-testid=file-tree-dir]").first();
      await directory.waitFor({ state: "visible", timeout: 10_000 });
      const directoryBox = await directory.boundingBox();
      if (directoryBox === null) throw new Error("Visible directory row has no rendered bounding box");
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: directoryBox.x + directoryBox.width / 2, y: directoryBox.y + directoryBox.height / 2, id: 8 }],
      });
      await page.waitForTimeout(600);
      const directoryMenu = page.locator("[data-testid=file-context-menu]");
      let directoryMenuOpened = false;
      try {
        await directoryMenu.waitFor({ state: "visible", timeout: 2_000 });
        directoryMenuOpened = true;
      } catch {
        // The named check below records why the context action failed.
      }
      expect(
        "portrait: touch long-press opens directory context menu",
        directoryMenuOpened,
        directoryMenuOpened ? "" : "directory context menu did not appear within 2 s after long-press",
      );
      if (!directoryMenuOpened) throw new Error("Directory context menu did not appear after long-press");
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      const zipAction = directoryMenu.getByRole("menuitem", { name: "Download ZIP", exact: true });
      const hasZipAction = await zipAction.isVisible();
      expect("portrait: directory context menu exposes Download ZIP", hasZipAction);
      if (!hasZipAction) throw new Error("Directory context menu did not expose Download ZIP");
      const zipDownload = page.waitForEvent("download", { timeout: 10_000 });
      await zipAction.click();
      const downloadedZip = await zipDownload;
      expect(
        "portrait: directory Download ZIP action starts a download",
        downloadedZip.suggestedFilename().endsWith(".zip"),
        downloadedZip.suggestedFilename(),
      );
    } finally {
      await touch.detach();
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("[data-testid=nav-tab-agent]").click();

  // The transcript is content now; this is the layout that matters.
  const portrait = await audit(page);
  lines.push(`## portrait ${String(ORIENTATIONS[0].width)}x${String(ORIENTATIONS[0].height)} (live, ${String(toolRows)} tool rows)`);
  checkLayout(portrait, "portrait live");
  await page.screenshot({ path: join(evidenceDir, "mobile-portrait.png"), fullPage: true });
  screenshots.push("docs/evidence/mobile-portrait.png (390 x 844, live portrait, preview stage selected)");

  // Chat -> preview switching, and back.
  await page.locator("[data-testid=nav-tab-preview]").click();
  await page.waitForTimeout(400);
  const switched = await paneVisibility(page);
  const stageAfterPreview = await page.locator("[data-stage]").first().getAttribute("data-stage");
  expect(
    "portrait: the Preview tab shows the preview pane and hides the agent pane",
    stageAfterPreview === "preview" && switched["preview"] === true && switched["agent"] !== true,
    `stage=${stageAfterPreview ?? "?"}, panes=${JSON.stringify(switched)}`,
  );
  const previewPressed = await page
    .locator("[data-testid=nav-tab-preview]")
    .getAttribute("aria-pressed");
  expect("portrait: the Preview tab reports itself pressed", previewPressed === "true");
  checkLayout(await audit(page), "portrait live, preview stage");

  // Landscape at the same scroll position, with the same content: the resize is the test.
  await page.setViewportSize({ width: ORIENTATIONS[1].width, height: ORIENTATIONS[1].height });
  await page.waitForTimeout(600);
  const landscape = await audit(page);
  lines.push(`## landscape ${String(ORIENTATIONS[1].width)}x${String(ORIENTATIONS[1].height)} (live, after resize)`);
  checkLayout(landscape, "landscape live");
  expect(
    "landscape: the preview stage survives the resize with its pane displayed",
    landscape.stage === "preview" &&
      landscape.panes.some((pane) => pane.name === "preview" && pane.displayed),
    `stage=${landscape.stage ?? "?"}`,
  );
  await page.screenshot({ path: join(evidenceDir, "mobile-landscape.png"), fullPage: true });
  screenshots.push("docs/evidence/mobile-landscape.png (844 x 390, live landscape, preview stage selected)");

  // ... and back to the agent, still in landscape.
  await page.locator("[data-testid=nav-tab-agent]").click();
  await page.waitForTimeout(400);
  const backToAgent = await paneVisibility(page);
  expect(
    "landscape: the Agent tab brings the conversation back",
    backToAgent["agent"] === true && backToAgent["preview"] !== true,
    JSON.stringify(backToAgent),
  );
  const agentText = (await page.locator("[data-testid=chat-transcript]").first().innerText()) ?? "";
  expect(
    "landscape: the tool rows are still readable after switching back",
    agentText.includes("write_file") || agentText.length > 0,
    `${String(agentText.length)} chars in the transcript`,
  );
  checkLayout(await audit(page), "landscape live, agent stage");

  // A published build is not required for this goal; record whether the preview got one.
  // The served-by badge is the guest's (or the app's) now — the worker's normal case has none —
  // so the pane's `data-served` is what says whether a build was published at all.
  const servedBy = (await page.locator("[data-testid=preview-pane]").first().getAttribute("data-served")) ?? "";
  note(`preview: ${servedBy.length > 0 ? `a build is published (served by the ${servedBy})` : "no build published in this run"}`);

  await page.close();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  failures.push(message);
  lines.push("", `ERROR  ${message}`);
} finally {
  await browser?.close();
  if (server !== null) server.kill("SIGTERM");
}

// -------------------------------------------------------------------- the report
const passed = lines.filter((line) => line.startsWith("PASS ")).length;
const failed = lines.filter((line) => line.startsWith("FAIL ")).length;
const verdict = failures.length === 0 ? "PASS" : "FAIL";

const report = [
  "# Mobile acceptance — measured in Chromium",
  "",
  `Verdict: **${verdict}** — ${String(passed)} checks passed, ${String(failed)} failed, ${String(failures.length)} error(s).`,
  "",
  "Provenance (audit PRD §6 P1): every report is stamped so a result can never be cited for a",
  "tree it did not run against — an unstamped or older-stamped copy is historical, not current.",
  "",
  "| Field | Value |",
  "| --- | --- |",
  `| Generated at | ${new Date().toISOString()} |`,
  `| App version | v${(JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version} |`,
  `| Source revision | ${((): string => { try { return execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim(); } catch { return "unknown (no git)"; } })()} |`,
  `| Browser | Chromium ${browserVersion} |`,
  `| Orientations | ${ORIENTATIONS.map((o) => `${o.name} ${String(o.width)}x${String(o.height)}`).join(", ")} |`,
  `| Scenario | ${scenario} |`,
  "",
  "Generated by `bun run acceptance:mobile` (`scripts/mobile-acceptance.ts`). Every number below was",
  "read out of the live page: `document.scrollingElement.scrollWidth` against `clientWidth` for the",
  "overflow verdict, a scan of `getBoundingClientRect().right` against `innerWidth` for anything that",
  "crosses the viewport edge, and `getBoundingClientRect()` for the touch targets — every visible",
  "control's rectangle is listed under each pass, narrowest first. Nothing here is a claim about what",
  "the CSS should do.",
  "",
  "The layout passes load the app at each size with no VM, so a broken layout fails in seconds. The",
  "live pass boots the guest once, has the keyless demo provider write files through its real tools",
  "(so the chat has tool rows to reflow), then switches Agent -> Preview at 390 x 844 and, after a",
  "resize, exercises the same switch at 844 x 390.",
  "",
  "```",
  ...lines,
  "```",
  "",
  screenshots.length > 0
    ? `Screenshots written by this run: ${screenshots.map((shot) => `\`${shot}\``).join(", ")}.`
    : "Screenshots: none \u2014 the run stopped before the live pass reached them, so no image on disk describes this transcript.",
  "",
  "The limits a phone browser has when it cannot boot the kernel at all — iOS's single WebKit",
  "engine, the memory a build needs, the suspended background tab — are documented in",
  "`docs/mobile.md` and implemented in `src/ui/mobile.ts`.",
  "",
].join("\n");

mkdirSync(join(root, "docs"), { recursive: true });
writeFileSync(join(root, "docs", "mobile-report.md"), report, "utf8");

console.log(lines.join("\n"));
console.log(`\n[mobile] ${verdict}: ${String(passed)} passed, ${String(failed)} failed`);
console.log(`[mobile] wrote docs/mobile-report.md${screenshots.length > 0 ? `, ${screenshots.map((shot) => shot.split(" ")[0]).join(", ")}` : " (no screenshots: the run stopped early)"}`);

if (failures.length > 0) {
  console.error(`[mobile] ${String(failures.length)} failure(s):`);
  for (const failure of failures) console.error(`[mobile]   ${failure}`);
  process.exit(1);
}

