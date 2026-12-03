/**
 * Ports acceptance (PRD 07 Phase 1 — port discovery and the guest HTTP gateway; §6.2, §18.1, §20)
 * in a real Chromium against the dev server and a real, booted in-browser Linux machine. A real
 * HTTP server is started *inside the guest* (Bun, from the Composer's `! ` shell) and rendered by
 * typing `localhost:<port>` into the preview's address bar, the way a person does it. The Demo
 * provider is used (no key, no network). Viewports:
 *
 *   desktop 1280×800 · phone 390×844 (isMobile, hasTouch)
 *
 * Each viewport gets a fresh browser context (a fresh machine — so the Bun shim downloads again)
 * and runs these named steps:
 *
 *   1  boot                — `ensureBooted` (scripts/lib/boot.ts).
 *   2  warm runtime        — `! bun --version`: Bun/Node are first-use shims that may download for
 *                            minutes; the output is written to a workspace file and read back
 *                            through the Explorer (a `! ` command's stdout goes to the agent, not
 *                            into the transcript).
 *   3  start server        — `Bun.serve` on :3000 in the background; verified with `curl` + `ss`
 *                            from a second `! ` command, read back the same way.
 *   4  port appears        — Ports panel (desktop: preview toolbar button; phone: Tools → Ports)
 *                            lists 3000 as ready/http.
 *   5  open via address    — `localhost:3000` + Enter renders the guest's page in the frame.
 *   6  static asset        — `/app.js` (root-absolute subresource) was routed to the guest.
 *   7  fetch POST          — `fetch('/api?x=1', {method:'POST'})` from the frame reaches the guest.
 *   8  query preserved     — `127.0.0.1:3000/page?q=1#frag`: the server saw `?q=1`, no fragment.
 *   9  panel Open          — the Ports row's "Open in Browser" loads the port (phone: switches to
 *                            the Preview stage).
 *   10 not listening       — `localhost:3999` shows the "Unable to connect" placeholder.
 *   11 external URL        — `https://example.com` is refused with a danger toast; the frame
 *                            keeps its guest route and nothing is requested from example.com.
 *   12 two port tabs       — a second server on :3001 is opened in a New tab; switching between
 *                            the two tabs keeps tab A's document (a marker on its `window` and its
 *                            scroll position survive) and shows only the active tab's frame.
 *   13 stop servers        — kill them; the row goes unavailable, then disappears.
 *
 *   LARPABLE_ACCEPTANCE_URL  app (default http://127.0.0.1:5195; started here with Vite if down)
 *   LARPABLE_CHROMIUM        Chromium binary (default: newest in ~/.cache/ms-playwright)
 *   VIEWPORTS                comma list of desktop,phone (default both)
 *   EVIDENCE_DIR             screenshots + summary (default docs/evidence/ports)
 *   WISP                     guest network proxy, passed as `?wisp=` (default: the app's own)
 *
 * Run: `bun run acceptance:ports`
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium, type Browser, type Frame, type Locator } from "playwright-core";

import { ensureBooted } from "./lib/boot.ts";

const root = resolve(import.meta.dirname, "..");
const PORT = 5195;
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || `http://127.0.0.1:${String(PORT)}`).replace(/\/+$/, "");
const evidence = process.env.EVIDENCE_DIR?.trim() || join(root, "docs", "evidence", "ports");
mkdirSync(evidence, { recursive: true });

/** The machine this runs on is often loaded: every wait is generous on purpose. */
const BOOT_TIMEOUT_MS = 600_000;
const RUN_TIMEOUT_MS = 300_000;
/** The first `bun` call downloads the runtime (measured ~6 min on a cold cache). */
const WARM_TIMEOUT_MS = 660_000;
const WARM_ATTEMPTS = 3;
/** `WISP=wss://…` boots the guest with that Wisp proxy (`?wisp=`) instead of the default. */
const WISP = process.env.WISP?.trim() ?? "";
const UI_TIMEOUT_MS = 30_000;
/** Discovery polls every 3 s; the HTTP probe needs a round or two more. */
const DISCOVERY_TIMEOUT_MS = 60_000;

const GUEST_PORT = 3000;
/** Step 12's second server, opened in a second browser tab. */
const SECOND_PORT = 3001;
const DEAD_PORT = 3999;
const WORKSPACE = "/workspace";

/**
 * The guest server. Single-quoted for the shell, so the JS keeps its double quotes and the
 * backslash escapes reach Bun literally. `/app.js` sets `data-asset` (step 6), `/api` echoes the
 * method and query (step 7), every other path echoes its query into `#q` (step 8).
 */
const SERVER_JS =
  "Bun.serve({port:3000,fetch(r){const u=new URL(r.url);" +
  'if(u.pathname==="/app.js")return new Response("document.body.dataset.asset=\\"loaded\\"",{headers:{"content-type":"text/javascript"}});' +
  'if(u.pathname==="/api")return Response.json({ok:true,method:r.method,query:u.search});' +
  'return new Response("<!doctype html><title>guest app</title><h1>Hello from the guest</h1><p id=q>"+u.search+"</p><script src=/app.js></script>",{headers:{"content-type":"text/html"}})}})';
/**
 * `setsid nohup … &` so the server outlives the `sh -lc` the Composer runs it in; the pid is kept
 * for step 12. `[.]` in the kill pattern keeps `pkill -f` from matching its own shell.
 */
const START_SERVER = `! cd /tmp && (setsid nohup bun -e '${SERVER_JS}' > /tmp/acc-srv.log 2>&1 < /dev/null & echo $! > /tmp/acc-srv.pid) && sleep 2 && echo started`;
/** The same server on SECOND_PORT (step 12); its own log and pid file. */
const START_SECOND_SERVER = `! cd /tmp && (setsid nohup bun -e '${SERVER_JS.replace("port:3000", `port:${String(SECOND_PORT)}`)}' > /tmp/acc-srv2.log 2>&1 < /dev/null & echo $! > /tmp/acc-srv2.pid) && sleep 2 && echo started`;
/** Stops both servers (the `pkill` pattern matches either). */
const STOP_SERVER =
  "! kill $(cat /tmp/acc-srv.pid) 2>/dev/null; kill $(cat /tmp/acc-srv2.pid) 2>/dev/null; pkill -f 'Bun[.]serve' 2>/dev/null; true";

interface Viewport {
  name: "desktop" | "phone";
  width: number;
  height: number;
  mobile: boolean;
}

const ALL_VIEWPORTS: Viewport[] = [
  { name: "desktop", width: 1280, height: 800, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
];
const wanted = (process.env.VIEWPORTS ?? "").split(",").map((each) => each.trim()).filter(Boolean);
const VIEWPORTS = wanted.length === 0 ? ALL_VIEWPORTS : ALL_VIEWPORTS.filter((each) => wanted.includes(each.name));

type Outcome = "PASS" | "FAIL" | "N/A";
interface Result {
  viewport: string;
  step: string;
  outcome: Outcome;
  detail: string;
  ms: number;
}
const results: Result[] = [];
const consoleErrorsByViewport: Record<string, string[]> = {};
const log = (line: string) => console.log(line);

/* ------------------------------------------------------------------ infrastructure */

function findChromium(): string | undefined {
  const explicit = process.env.LARPABLE_CHROMIUM?.trim();
  if (explicit) return explicit;
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  const revisions = readdirSync(cache)
    .filter((name) => name.startsWith("chromium-"))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  for (const name of revisions) {
    for (const layout of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const candidate = join(cache, name, layout);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

async function reachable(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(5_000) })).ok;
  } catch {
    return false;
  }
}

/**
 * Reuse a running server only when one was named; otherwise start Vite in-process on loopback,
 * port 5195, with HMR off (see below) and a watcher that ignores `.claude/` and `docs/evidence/`:
 * a full-page reload mid-run reboots the machine.
 */
async function ensureDevServer(): Promise<{ close: () => Promise<void> } | null> {
  if (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || (await reachable(baseUrl))) {
    if (!(await reachable(baseUrl))) throw new Error(`${baseUrl} is not reachable`);
    log(`dev server: using ${baseUrl} (a full-page reload from its file watcher fails the step that sees it)`);
    return null;
  }
  log(`dev server: starting Vite on 127.0.0.1:${String(PORT)}`);
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: join(root, "vite.config.ts"),
    root,
    logLevel: "warn",
    server: {
      host: "127.0.0.1",
      port: PORT,
      strictPort: true,
      // No HMR client: others edit `src/**` while this runs, and a full-page reload reboots the
      // machine (and loses the multi-minute Bun warm-up). Measured: the first dry run lost its
      // conversation to exactly that. Modules are still transformed on request.
      hmr: false,
      watch: { ignored: ["**/.claude/**", "**/docs/evidence/**", "**/.git/**"] },
    },
  });
  await server.listen();
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await reachable(baseUrl)) return { close: () => server.close() };
    await sleep(500);
  }
  await server.close();
  throw new Error(`Vite did not come up at ${baseUrl}`);
}

const slug = (text: string) => text.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();

/* ------------------------------------------------------------------ one viewport */

async function runViewport(browser: Browser, vp: Viewport): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    isMobile: vp.mobile,
    hasTouch: vp.mobile,
    deviceScaleFactor: vp.mobile ? 2 : 1,
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl }).catch(() => undefined);
  // The Demo provider: a scripted conversation over the real tools (src/llm/demo.ts).
  await context.addInitScript(() => {
    try {
      localStorage.setItem("larpable.llm", JSON.stringify({ v: 1, provider: "demo", model: "demo-1", apiKey: "" }));
    } catch {
      /* storage unavailable: the run will say so when the agent is blocked */
    }
  });
  // Step 11: nothing may be requested from the external host, by any frame or worker.
  const externalRequests: string[] = [];
  context.on("request", (request) => {
    if (/example\.com/i.test(request.url())) externalRequests.push(request.url());
  });

  const page = await context.newPage();
  page.setDefaultTimeout(UI_TIMEOUT_MS);
  const consoleErrors: string[] = [];
  consoleErrorsByViewport[vp.name] = consoleErrors;
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  let navigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations += 1;
  });
  let bootNavigations = 0;
  page.on("dialog", (dialog) => void dialog.accept());

  let shotIndex = 0;
  const shot = async (label: string) => {
    shotIndex += 1;
    await page
      .screenshot({ path: join(evidence, `${vp.name}-${String(shotIndex).padStart(2, "0")}-${slug(label)}.png`) })
      .catch(() => undefined);
  };

  const record = (step: string, outcome: Outcome, detail: string, ms = 0) => {
    results.push({ viewport: vp.name, step, outcome, detail, ms });
    log(`${outcome === "PASS" ? "✓" : outcome === "FAIL" ? "✗" : "–"} [${vp.name}] ${step} (${(ms / 1000).toFixed(1)} s)${detail ? ` — ${detail}` : ""}`);
  };

  /** Run a named step; a failure is recorded with a screenshot and the next step still runs. */
  const step = async (name: string, run: () => Promise<string | void>): Promise<boolean> => {
    const started = Date.now();
    try {
      const detail = (await run()) ?? "";
      record(name, "PASS", detail, Date.now() - started);
      await shot(name);
      return true;
    } catch (error) {
      let detail = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
      if (bootNavigations > 0 && navigations > bootNavigations) detail += ` [the page reloaded ${String(navigations - bootNavigations)}× after boot]`;
      record(name, "FAIL", detail, Date.now() - started);
      await shot(`FAIL-${name}`);
      return false;
    }
  };

  /* -------------------------------------------------------------- page helpers */

  const visible = (selector: string): Locator => page.locator(selector).filter({ visible: true });
  const isVisible = async (selector: string) => (await visible(selector).count()) > 0;
  /** Phones switch stages with a bottom nav; wide screens show the panes side by side. */
  const hasStages = async () => isVisible("[data-testid=nav-tab-preview]");

  async function openAgent(): Promise<void> {
    if (await hasStages()) await visible("[data-testid=nav-tab-agent]").first().click();
    await visible("[data-testid=chat-input]").first().waitFor({ timeout: UI_TIMEOUT_MS });
  }

  async function openPreview(): Promise<void> {
    if (await hasStages()) await visible("[data-testid=nav-tab-preview]").first().click();
    await visible("[data-testid=preview-address]").first().waitFor({ timeout: UI_TIMEOUT_MS });
  }

  const running = async () => (await page.locator("[data-testid=chat-stop]").count()) > 0;

  async function waitForIdle(timeout = RUN_TIMEOUT_MS): Promise<void> {
    const deadline = Date.now() + timeout;
    let quiet = 0;
    while (Date.now() < deadline) {
      const queued = await page.locator("[data-testid=composer-queue-item]").count();
      quiet = !(await running()) && queued === 0 ? quiet + 1 : 0;
      if (quiet >= 3) return;
      await sleep(700);
    }
    throw new Error(`the agent was still running after ${String(timeout)} ms`);
  }

  async function submit(text: string): Promise<void> {
    await openAgent();
    const input = visible("[data-testid=chat-input]").first();
    await input.fill(text);
    const send = visible("[data-testid=chat-send]").first();
    await send.waitFor({ timeout: UI_TIMEOUT_MS });
    await page.waitForFunction(() => {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-testid=chat-send]")).find((each) => each.getBoundingClientRect().height > 0);
      return button !== undefined && !button.disabled;
    }, null, { timeout: UI_TIMEOUT_MS });
    await send.click();
  }

  /** Send a message and wait for the turn (the `! ` command plus the Demo agent's reply) to end. */
  async function sendAndWait(text: string, timeout = RUN_TIMEOUT_MS): Promise<void> {
    const before = await page.locator("[data-testid=chat-user]").count();
    await submit(text);
    await page.waitForFunction((count) => document.querySelectorAll("[data-testid=chat-user]").length > count, before, { timeout: UI_TIMEOUT_MS });
    await waitForIdle(timeout);
  }

  /* Reading a guest file back: a `! ` command's stdout is handed to the agent, not shown in the
     transcript, so commands write to a workspace file and the Explorer reads it. Every read uses
     a fresh file name, so an already-open editor tab can never answer with stale contents. */

  const explorer = () => visible("[data-testid=workspace-explorer]").first();
  const row = (path: string) => explorer().locator(`[data-testid=explorer-tree-row][data-path="${path}"]`);

  async function openExplorer(): Promise<void> {
    if (await isVisible("[data-testid=nav-tab-files]")) {
      await visible("[data-testid=nav-tab-files]").first().click();
    } else if (!(await isVisible("[data-testid=inspector-tab-files]"))) {
      await visible("[data-testid=inspector-toggle]").first().click();
      await visible("[data-testid=inspector-tab-files]").first().waitFor();
    }
    if (await isVisible("[data-testid=inspector-tab-files]")) {
      const tab = visible("[data-testid=inspector-tab-files]").first();
      if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
    }
    await explorer().waitFor({ timeout: UI_TIMEOUT_MS });
    const filesView = explorer().locator("[data-testid=explorer-view-files]");
    if ((await filesView.getAttribute("aria-selected")) !== "true") await filesView.click();
    const back = explorer().locator("[data-testid=explorer-back]").filter({ visible: true });
    if ((await back.count()) > 0) await back.first().click();
    await explorer().locator("[data-testid=explorer-tree]").filter({ visible: true }).first().waitFor();
  }

  let readCounter = 0;
  /** Run `command` in the guest with its stdout+stderr captured to a workspace file; return it. */
  async function runAndRead(command: string, timeout = RUN_TIMEOUT_MS): Promise<string> {
    readCounter += 1;
    const file = `acc-ports-${String(readCounter)}.txt`;
    await sendAndWait(`! { ${command} ; } > ${WORKSPACE}/${file} 2>&1; echo "exit=$?" >> ${WORKSPACE}/${file}`, timeout);
    await openExplorer();
    const deadline = Date.now() + UI_TIMEOUT_MS;
    while ((await row(file).count()) === 0) {
      if (Date.now() > deadline) throw new Error(`${file} never appeared in the Explorer`);
      await explorer().locator("[data-testid=explorer-refresh]").click().catch(() => undefined);
      await sleep(1_500);
    }
    await row(file).first().click();
    await explorer().locator(`[data-testid=explorer-document][data-path="${file}"]`).filter({ visible: true }).first().waitFor({ timeout: UI_TIMEOUT_MS });
    const content = explorer().locator("[data-testid=explorer-code-editor] .cm-content").filter({ visible: true }).first();
    await content.waitFor({ timeout: UI_TIMEOUT_MS });
    const text = (await content.innerText()).trim();
    await openAgent();
    return text;
  }

  /* Ports panel and preview. */

  const panel = () => page.locator("#preview-ports-popover");
  const portRow = (port: number) => page.locator(`[data-testid=port-row][data-port="${String(port)}"]`).filter({ visible: true });

  /** Desktop: the preview toolbar's Ports button. Phone: Tools → Ports (switches to Preview). */
  async function openPortsPanel(): Promise<string> {
    if (await panel().isVisible().catch(() => false)) return "already open";
    if (await hasStages()) {
      await visible("[data-testid=nav-tab-tools]").first().click();
      await visible("[data-testid=tools-ports]").first().click();
      await panel().waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      const pressed = await visible("[data-testid=nav-tab-preview]").first().getAttribute("aria-pressed");
      if (pressed !== "true") throw new Error(`Tools → Ports did not switch to the Preview stage (aria-pressed=${String(pressed)})`);
      return "Tools → Ports";
    }
    await openPreview();
    await visible("[data-testid=preview-ports]").first().click();
    await panel().waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
    return "preview toolbar Ports button";
  }

  async function closePortsPanel(): Promise<void> {
    if (!(await panel().isVisible().catch(() => false))) return;
    await page.keyboard.press("Escape").catch(() => undefined);
    await panel().waitFor({ state: "hidden", timeout: 5_000 }).catch(() => undefined);
  }

  const iframe = () => visible("[data-testid=preview-iframe]").first();

  /** Type into the preview address bar and press Enter. */
  async function navigate(address: string): Promise<void> {
    await closePortsPanel();
    await openPreview();
    const input = visible("[data-testid=preview-address]").first();
    await input.click();
    await input.fill(address);
    await input.press("Enter");
  }

  /** Wait for the iframe to show `port-<n>` with a src under `/__preview__/port-<n>/`. */
  async function waitForPortFrame(port: number, srcIncludes?: string): Promise<{ frame: Frame; src: string }> {
    const id = `port-${String(port)}`;
    await page.waitForFunction(
      ({ id: wantedId, part }) =>
        Array.from(document.querySelectorAll<HTMLIFrameElement>("[data-testid=preview-iframe]")).some(
          (each) =>
            each.getBoundingClientRect().height > 0 &&
            each.getAttribute("data-build-id") === wantedId &&
            each.src.includes(`/__preview__/${wantedId}/`) &&
            (part === null || each.src.includes(part)),
        ),
      { id, part: srcIncludes ?? null },
      { timeout: UI_TIMEOUT_MS },
    );
    const handle = await iframe().elementHandle();
    const frame = await handle?.contentFrame();
    if (!frame) throw new Error("the preview iframe has no frame");
    const src = (await iframe().getAttribute("src")) ?? "";
    return { frame, src };
  }

  async function waitForHeading(frame: Frame): Promise<string> {
    await frame.waitForLoadState("domcontentloaded").catch(() => undefined);
    const heading = frame.locator("h1");
    await heading.waitFor({ timeout: UI_TIMEOUT_MS });
    const text = (await heading.innerText()).trim();
    if (text !== "Hello from the guest") throw new Error(`frame heading ${JSON.stringify(text)}`);
    return text;
  }

  const addressValue = async () => (await visible("[data-testid=preview-address]").first().inputValue()).trim();

  /* Browser tabs (step 12). The strip is hidden below `lg`, where the "N tabs" switcher stands in;
     the strip's `preview-tab` buttons stay in the DOM either way, so they are counted and read
     without a visibility filter. */

  const tabCount = async () => page.locator("[data-testid=preview-tab]").count();
  const selectedTabId = async () =>
    (await page.locator("[data-testid=preview-tab][aria-selected=true]").first().getAttribute("data-tab-id")) ?? "";

  async function openNewTab(): Promise<void> {
    await openPreview();
    if (await isVisible("[data-testid=preview-tab-new]")) {
      await visible("[data-testid=preview-tab-new]").first().click();
      return;
    }
    await visible("[data-testid=preview-tab-switcher]").first().click();
    await visible("[data-testid=preview-tab-switcher-new]").first().click();
  }

  async function activateTab(tabId: string): Promise<void> {
    await openPreview();
    const strip = visible(`[data-testid=preview-tab][data-tab-id="${tabId}"]`);
    if ((await strip.count()) > 0) {
      await strip.first().click();
    } else {
      await visible("[data-testid=preview-tab-switcher]").first().click();
      await visible(`[data-testid=preview-tab-switcher-item][data-tab-id="${tabId}"]`).first().click();
    }
    await page.waitForFunction(
      (id) => document.querySelector(`[data-testid=preview-tab][aria-selected=true]`)?.getAttribute("data-tab-id") === id,
      tabId,
      { timeout: UI_TIMEOUT_MS },
    );
  }

  /** The frame of tab `tabId`, once its layer is the active one and shows `port-<n>`. */
  async function activeLayerFrame(tabId: string, port: number): Promise<Frame> {
    const id = `port-${String(port)}`;
    const selector = `[data-testid=preview-frame-layer][data-active=true][data-tab-id="${tabId}"] iframe[data-testid=preview-iframe]`;
    await page.waitForFunction(
      ({ sel, wantedId }) => {
        const each = document.querySelector<HTMLIFrameElement>(sel);
        return each !== null && each.getAttribute("data-build-id") === wantedId && each.src.includes(`/__preview__/${wantedId}/`);
      },
      { sel: selector, wantedId: id },
      { timeout: UI_TIMEOUT_MS },
    );
    const frame = await (await page.locator(selector).first().elementHandle())?.contentFrame();
    if (!frame) throw new Error(`tab ${tabId}'s iframe has no frame`);
    return frame;
  }

  /** Which tabs' iframes are actually painted: in the layout and not `visibility: hidden`. */
  const paintedTabIds = async () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid=preview-frame-layer]"))
        .filter((layer) => {
          const frame = layer.querySelector("iframe");
          return frame !== null && frame.getBoundingClientRect().height > 0 && getComputedStyle(frame).visibility !== "hidden";
        })
        .map((layer) => layer.getAttribute("data-tab-id") ?? ""),
    );

  /* -------------------------------------------------------------- the steps */

  try {
    const booted = await step("1 boot", async () => {
      await page.goto(`${baseUrl}/?surface=workspace${WISP ? `&wisp=${encodeURIComponent(WISP)}` : ""}`,{ waitUntil: "domcontentloaded", timeout: 180_000 });
      const result = await ensureBooted(page, { log: (line) => log(`  [${vp.name}] ${line}`), timeoutMs: BOOT_TIMEOUT_MS });
      bootNavigations = navigations;
      return `${result.path} in ${String(Math.round(result.waitedMs / 1000))} s`;
    });
    if (!booted) return;

    const warmed = await step("2 warm runtime (bun --version)", async () => {
      // The shim downloads through the guest's Wisp proxy (a public relay); a TLS EOF from it was
      // measured on a dry run, so a failed download is retried before the step fails.
      let output = "";
      const attempts: string[] = [];
      for (let attempt = 1; attempt <= WARM_ATTEMPTS; attempt += 1) {
        const startedAt = Date.now();
        output = await runAndRead("bun --version", WARM_TIMEOUT_MS);
        attempts.push(`#${String(attempt)} ${String(Math.round((Date.now() - startedAt) / 1000))} s`);
        if (/^exit=0$/m.test(output)) break;
        log(`  [${vp.name}] bun --version attempt ${String(attempt)} failed: ${JSON.stringify(output.slice(-200))}`);
      }
      if (!/^exit=0$/m.test(output)) throw new Error(`bun --version (${attempts.join(", ")}): ${JSON.stringify(output.slice(-300))}`);
      const version = /\d+\.\d+\.\d+/.exec(output)?.[0];
      if (version === undefined) throw new Error(`no version in ${JSON.stringify(output.slice(-300))}`);
      return `bun ${version} (${attempts.join(", ")})`;
    });
    if (!warmed) return;

    const started = await step("3 start server on :3000 (verified with curl + ss)", async () => {
      await sendAndWait(START_SERVER);
      const probe = await runAndRead(
        `for i in 1 2 3 4 5 6 7 8 9 10; do curl -s -m 5 http://localhost:${String(GUEST_PORT)}/ && break; sleep 1; done; echo; ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null; echo "--- srv.log"; cat /tmp/acc-srv.log`,
      );
      if (!probe.includes("Hello from the guest")) throw new Error(`curl did not see the page: ${JSON.stringify(probe.slice(0, 400))}`);
      const listening = new RegExp(`[:.]${String(GUEST_PORT)}\\b`).test(probe.split("Hello from the guest")[1] ?? "");
      return `curl saw the page; ss lists :${String(GUEST_PORT)}: ${String(listening)}`;
    });
    if (!started) return;

    await step("4 port 3000 appears in the Ports panel (ready, http)", async () => {
      // Informational: the new-port notice, if it showed up while the server started.
      const notice = await isVisible(`[data-testid=port-notice][data-port="${String(GUEST_PORT)}"]`);
      if (notice) await shot("port-notice");
      const how = await openPortsPanel();
      const target = portRow(GUEST_PORT);
      await target.first().waitFor({ timeout: DISCOVERY_TIMEOUT_MS });
      const deadline = Date.now() + DISCOVERY_TIMEOUT_MS;
      let status = "";
      let protocol = "";
      while (Date.now() < deadline) {
        status = (await target.first().getAttribute("data-status")) ?? "";
        protocol = (await target.first().getAttribute("data-protocol")) ?? "";
        if (status === "ready" && protocol === "http") break;
        await sleep(500);
      }
      if (status !== "ready" || protocol !== "http") throw new Error(`row status=${status} protocol=${protocol}`);
      for (const id of ["port-open", "port-copy"]) {
        if ((await target.first().locator(`[data-testid=${id}]`).count()) === 0) throw new Error(`the row has no ${id}`);
      }
      return `opened via ${how}; row ready/http; new-port notice seen: ${String(notice)}`;
    });

    let frame: Frame | null = null;
    await step("5 localhost:3000 in the address bar renders the guest page", async () => {
      await navigate(`localhost:${String(GUEST_PORT)}`);
      const shown = await waitForPortFrame(GUEST_PORT);
      frame = shown.frame;
      const heading = await waitForHeading(shown.frame);
      const address = await addressValue();
      if (!address.startsWith(`localhost:${String(GUEST_PORT)}`)) throw new Error(`address bar reads ${JSON.stringify(address)}`);
      return `"${heading}"; src ${new URL(shown.src, baseUrl).pathname}; address ${address}`;
    });

    await step("6 root-absolute /app.js is served by the guest", async () => {
      if (frame === null) throw new Error("no frame from step 5");
      const current: Frame = frame;
      await current.waitForFunction(() => document.body.dataset.asset === "loaded", null, { timeout: UI_TIMEOUT_MS });
      return "document.body.dataset.asset === \"loaded\"";
    });

    await step("7 fetch POST from the frame reaches the guest", async () => {
      if (frame === null) throw new Error("no frame from step 5");
      const current: Frame = frame;
      const answer = await current.evaluate(() =>
        fetch("/api?x=1", { method: "POST", body: "{}" }).then(async (response) => ({ status: response.status, body: (await response.json()) as unknown })),
      );
      const body = answer.body as { ok?: unknown; method?: unknown; query?: unknown };
      if (body.ok !== true || body.method !== "POST") throw new Error(`answer ${JSON.stringify(answer)}`);
      return `${String(answer.status)} ${JSON.stringify(body)}`;
    });

    await step("8 127.0.0.1:3000/page?q=1#frag keeps the query, server sees no fragment", async () => {
      await navigate(`127.0.0.1:${String(GUEST_PORT)}/page?q=1#frag`);
      const shown = await waitForPortFrame(GUEST_PORT, "?q=1");
      await waitForHeading(shown.frame);
      const seen = (await shown.frame.locator("#q").innerText()).trim();
      if (seen !== "?q=1") throw new Error(`the server saw search ${JSON.stringify(seen)}`);
      const srcUrl = new URL(shown.src, baseUrl);
      if (!srcUrl.pathname.endsWith("/page") || srcUrl.search !== "?q=1") throw new Error(`iframe src ${shown.src}`);
      return `server saw ${seen}; src ${srcUrl.pathname}${srcUrl.search}${srcUrl.hash}; address ${await addressValue()}`;
    });

    await step("9 Ports panel 'Open in Browser' loads the port", async () => {
      // Start somewhere else so the load is the button's doing.
      await navigate(`localhost:${String(GUEST_PORT)}/elsewhere?from=address`);
      await waitForPortFrame(GUEST_PORT, "from=address");
      if (await hasStages()) await openAgent();
      await openPortsPanel();
      await portRow(GUEST_PORT).first().locator("[data-testid=port-open]").click();
      const shown = await waitForPortFrame(GUEST_PORT);
      await page.waitForFunction(
        () => !Array.from(document.querySelectorAll<HTMLIFrameElement>("[data-testid=preview-iframe]")).some((each) => each.getBoundingClientRect().height > 0 && each.src.includes("from=address")),
        null,
        { timeout: UI_TIMEOUT_MS },
      );
      const current = await waitForPortFrame(GUEST_PORT);
      await waitForHeading(current.frame);
      let stage = "side-by-side";
      if (await hasStages()) {
        const pressed = await visible("[data-testid=nav-tab-preview]").first().getAttribute("aria-pressed");
        if (pressed !== "true") throw new Error("Open in Browser did not switch to the Preview stage");
        stage = "Preview stage selected";
      }
      return `src ${new URL(current.src || shown.src, baseUrl).pathname}; ${stage}`;
    });

    await step("10 localhost:3999 (nothing listening) shows Unable to connect", async () => {
      await navigate(`localhost:${String(DEAD_PORT)}`);
      const placeholder = visible("[data-testid=preview-placeholder][data-kind=error]").first();
      await placeholder.waitFor({ timeout: UI_TIMEOUT_MS });
      const text = (await placeholder.innerText()).replace(/\s+/g, " ").trim();
      for (const wantedText of [`Unable to connect to localhost:${String(DEAD_PORT)}`, `No service is currently listening on port ${String(DEAD_PORT)}`]) {
        if (!text.includes(wantedText)) throw new Error(`placeholder says ${JSON.stringify(text.slice(0, 200))}`);
      }
      return text.slice(0, 160);
    });

    await step("11 https://example.com is refused, not routed into the guest", async () => {
      await navigate(`localhost:${String(GUEST_PORT)}`);
      const before = await waitForPortFrame(GUEST_PORT);
      await waitForHeading(before.frame);
      const requestsBefore = externalRequests.length;
      await navigate("https://example.com");
      const toast = page.locator("[data-testid=toast-preview-address]");
      await toast.waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
      const tone = await toast.getAttribute("data-tone");
      const message = (await toast.innerText()).replace(/\s+/g, " ").trim();
      await shot("external-refused-toast");
      await sleep(2_000);
      const srcAfter = (await iframe().getAttribute("src")) ?? "";
      const buildAfter = (await iframe().getAttribute("data-build-id")) ?? "";
      const problems: string[] = [];
      if (tone !== "danger") problems.push(`toast tone ${String(tone)}`);
      if (srcAfter !== before.src) problems.push(`iframe src changed ${before.src} → ${srcAfter}`);
      if (buildAfter !== `port-${String(GUEST_PORT)}`) problems.push(`iframe now shows ${buildAfter}`);
      if (/example\.com/i.test(srcAfter)) problems.push("iframe src names example.com");
      if (externalRequests.length > requestsBefore) problems.push(`requests to example.com: ${externalRequests.slice(requestsBefore).join(", ")}`);
      if (problems.length > 0) throw new Error(`${problems.join("; ")} (toast: ${message})`);
      return `toast (${String(tone)}): ${message}`;
    });

    await step(`12 two port tabs (:${String(GUEST_PORT)}, :${String(SECOND_PORT)}): a hidden tab keeps its document`, async () => {
      // The second server, and its port discovered and ready before a tab is pointed at it.
      await sendAndWait(START_SECOND_SERVER);
      await openPortsPanel();
      const second = portRow(SECOND_PORT);
      await second.first().waitFor({ timeout: DISCOVERY_TIMEOUT_MS });
      const deadline = Date.now() + DISCOVERY_TIMEOUT_MS;
      let status = "";
      while (Date.now() < deadline) {
        status = (await second.first().getAttribute("data-status")) ?? "";
        if (status === "ready") break;
        await sleep(500);
      }
      if (status !== "ready") throw new Error(`port ${String(SECOND_PORT)} row status=${status} (the second server did not come up)`);
      await closePortsPanel();

      // Tab A: port 3000, typed into the active tab. Mark its document and scroll it.
      await navigate(`localhost:${String(GUEST_PORT)}`);
      const tabA = await selectedTabId();
      if (tabA === "") throw new Error("no selected preview-tab before opening the second tab");
      const countBefore = await tabCount();
      const frameA = await activeLayerFrame(tabA, GUEST_PORT);
      await waitForHeading(frameA);
      const scrollBefore = await frameA.evaluate(() => {
        (window as unknown as { __tabMarker?: number }).__tabMarker = 1;
        document.body.style.minHeight = "4000px";
        window.scrollTo(0, 600);
        return window.scrollY;
      });
      if (scrollBefore <= 0) throw new Error(`tab A's document did not scroll (scrollY ${String(scrollBefore)})`);

      // Tab B: New tab, then port 3001 typed into its address bar.
      await openNewTab();
      await page.waitForFunction(
        ({ before, a }) => {
          const tabs = document.querySelectorAll("[data-testid=preview-tab]");
          const selected = document.querySelector("[data-testid=preview-tab][aria-selected=true]")?.getAttribute("data-tab-id");
          return tabs.length === before + 1 && selected !== a;
        },
        { before: countBefore, a: tabA },
        { timeout: UI_TIMEOUT_MS },
      );
      const tabB = await selectedTabId();
      await navigate(`localhost:${String(SECOND_PORT)}`);
      const frameB = await activeLayerFrame(tabB, SECOND_PORT);
      await waitForHeading(frameB);
      const count = await tabCount();
      if (count < 2 || count !== countBefore + 1) throw new Error(`${String(count)} preview tabs (was ${String(countBefore)}; want one more, at least 2)`);
      const kinds = await page.evaluate(
        (ids) => ids.map((id) => document.querySelector(`[data-testid=preview-tab][data-tab-id="${id}"]`)?.getAttribute("data-kind") ?? "missing"),
        [tabA, tabB],
      );
      if (kinds.some((kind) => kind !== "port")) throw new Error(`tab kinds ${kinds.join(", ")} (want port, port)`);
      const paintedOnB = await paintedTabIds();
      if (paintedOnB.length !== 1 || paintedOnB[0] !== tabB) throw new Error(`with tab B active, painted frames are [${paintedOnB.join(", ")}]`);
      if ((await page.locator(`[data-testid=preview-frame-layer][data-tab-id="${tabA}"]`).count()) === 0) {
        throw new Error("tab A's frame was unmounted while tab B was active");
      }
      await shot("two-port-tabs-b");

      // Back to A: the same document (marker and scroll survived), and only A's frame painted.
      await activateTab(tabA);
      const frameAgain = await activeLayerFrame(tabA, GUEST_PORT);
      const after = await frameAgain.evaluate(() => ({
        marker: (window as unknown as { __tabMarker?: number }).__tabMarker ?? null,
        scrollY: window.scrollY,
      }));
      if (after.marker !== 1) throw new Error("tab A's document was reloaded: its window marker is gone after the tab switch");
      if (Math.abs(after.scrollY - scrollBefore) > 1) throw new Error(`tab A's scroll moved ${String(scrollBefore)} → ${String(after.scrollY)}`);
      const paintedOnA = await paintedTabIds();
      if (paintedOnA.length !== 1 || paintedOnA[0] !== tabA) throw new Error(`with tab A active, painted frames are [${paintedOnA.join(", ")}]`);

      // And B once more, then A: B's document survives too.
      await frameB.evaluate(() => {
        (window as unknown as { __tabMarker?: number }).__tabMarker = 2;
      });
      await activateTab(tabB);
      const markerB = await (await activeLayerFrame(tabB, SECOND_PORT)).evaluate(() => (window as unknown as { __tabMarker?: number }).__tabMarker ?? null);
      if (markerB !== 2) throw new Error("tab B's document was reloaded by switching to A and back");
      await activateTab(tabA);
      await activeLayerFrame(tabA, GUEST_PORT);
      // HMR/WebSocket survival is not checked here: this script's guest server has no socket
      // (`bun run acceptance:hmr` covers the tunnel itself).
      return `tabs ${tabA} (:${String(GUEST_PORT)}) and ${tabB} (:${String(SECOND_PORT)}); ${String(count)} tabs; A's marker and scrollY ${String(after.scrollY)} survived; only the active frame painted`;
    });

    await step("13 stop the servers: row goes unavailable, then disappears", async () => {
      await sendAndWait(STOP_SERVER);
      await openPortsPanel();
      const statuses: string[] = [];
      const deadline = Date.now() + DISCOVERY_TIMEOUT_MS;
      let shotUnavailable = false;
      while (Date.now() < deadline) {
        const target = portRow(GUEST_PORT);
        if ((await target.count()) === 0) {
          statuses.push("gone");
          break;
        }
        const status = (await target.first().getAttribute("data-status").catch(() => null)) ?? "?";
        if (statuses[statuses.length - 1] !== status) statuses.push(status);
        if (status === "unavailable" && !shotUnavailable) {
          shotUnavailable = true;
          await shot("port-unavailable");
        }
        await sleep(250);
      }
      if (statuses[statuses.length - 1] !== "gone") throw new Error(`row still listed: ${statuses.join(" → ")}`);
      if (!statuses.includes("unavailable")) throw new Error(`the row disappeared without showing unavailable: ${statuses.join(" → ")}`);
      const empty = await isVisible("[data-testid=ports-empty]");
      return `${statuses.join(" → ")}; empty state shown: ${String(empty)}`;
    });
  } finally {
    const relevant = consoleErrors.filter((line) => !/favicon|DevTools/i.test(line));
    consoleErrorsByViewport[vp.name] = relevant;
    log(`  [${vp.name}] console errors: ${String(relevant.length)}${relevant.length > 0 ? `\n    ${relevant.slice(0, 8).map((line) => line.slice(0, 200)).join("\n    ")}` : ""}`);
    await context.close();
  }
}

/* ------------------------------------------------------------------ main */

const server = await ensureDevServer();
const browser = await chromium.launch({ headless: true, executablePath: findChromium(), args: ["--no-sandbox"] });
let exitCode = 0;
try {
  for (const vp of VIEWPORTS) {
    log(`\n=== ${vp.name} ${String(vp.width)}×${String(vp.height)}${vp.mobile ? " (mobile, touch)" : ""} ===`);
    try {
      await runViewport(browser, vp);
    } catch (error) {
      results.push({ viewport: vp.name, step: "viewport run", outcome: "FAIL", detail: String(error).slice(0, 200), ms: 0 });
    }
  }
} finally {
  await browser.close();
  await server?.close();

  const steps = [...new Set(results.map((each) => each.step))];
  const names = VIEWPORTS.map((each) => each.name);
  const failures = results.filter((each) => each.outcome === "FAIL");
  const cell = (stepName: string, name: string) => {
    const found = results.find((each) => each.step === stepName && each.viewport === name);
    return found === undefined ? "—" : `${found.outcome} (${(found.ms / 1000).toFixed(1)} s)`;
  };
  const summary = [
    `# Ports acceptance (PRD 07 Phase 1)`,
    "",
    `${new Date().toISOString()} — ${baseUrl}`,
    "",
    `| step | ${names.join(" | ")} |`,
    `| --- | ${names.map(() => "---").join(" | ")} |`,
    ...steps.map((stepName) => `| ${stepName} | ${names.map((name) => cell(stepName, name)).join(" | ")} |`),
    "",
    `${String(results.filter((each) => each.outcome === "PASS").length)} passed, ${String(failures.length)} failed, ${String(results.filter((each) => each.outcome === "N/A").length)} n/a`,
    ...(failures.length > 0 ? ["", "## Failures", "", ...failures.map((each) => `- [${each.viewport}] ${each.step}: ${each.detail}`)] : []),
    "",
    "## Details",
    "",
    ...results.map((each) => `- [${each.viewport}] ${each.outcome} ${each.step}${each.detail ? ` — ${each.detail}` : ""}`),
    "",
    "## Console errors",
    "",
    ...names.map((name) => `- ${name}: ${String(consoleErrorsByViewport[name]?.length ?? 0)}${(consoleErrorsByViewport[name] ?? []).slice(0, 8).map((line) => `\n  - ${line.slice(0, 200)}`).join("")}`),
  ].join("\n");
  log(`\n${summary}`);
  writeFileSync(join(evidence, "summary.md"), `${summary}\n`);
  writeFileSync(
    join(evidence, "results.json"),
    `${JSON.stringify({ at: new Date().toISOString(), baseUrl, viewports: VIEWPORTS, results, consoleErrors: consoleErrorsByViewport }, null, 2)}\n`,
  );
  if (failures.length > 0) exitCode = 1;
  process.exit(exitCode);
}
