/**
 * WebSocket + SSE + HMR acceptance (PRD 07 Phase 2 — §5.3, §5.4, §18.2, §18.3) in a real Chromium
 * against the dev server and a real, booted in-browser Linux machine. Servers run *inside the
 * guest* (Bun, started from the Composer's `! ` shell) and are opened by typing `localhost:<port>`
 * into the preview's address bar. The Demo provider is used (no key). Viewports:
 *
 *   desktop 1280×800 · phone 390×844 (isMobile, hasTouch)
 *
 * Steps per viewport (a fresh context, so a fresh machine):
 *
 *   1  boot               — `ensureBooted`.
 *   2  warm runtime       — `! bun --version` (first-use download, retried).
 *   3  start servers      — a Bun.serve WebSocket/SSE server on :3001 and Bun's HTML dev server
 *                           (`bun ./index.html --port 3002`, built-in HMR) on :3002; both checked
 *                           with curl from the guest.
 *   4  ws echo (absolute) — in the :3001 frame, `new WebSocket("ws://localhost:3001/ws")`: the
 *                           server's "hello", a text echo, a binary echo, a client close (1000).
 *   5  ws relative + server close — `new WebSocket("/ws")`; the server closes with 4001 and the
 *                           code and reason reach the page.
 *   6  SSE                — `EventSource("/sse")`: three events ~800 ms apart arrive one by one.
 *   7  HMR connects       — `localhost:3002` renders; Bun's client logs that its HMR socket
 *                           connected (through the shim and the bridge).
 *   8  HMR JS update      — `window.__marker = 1`, then `! sed -i` edits message.ts; the heading
 *                           changes and the marker survives (no full reload).
 *   9  HMR CSS update     — `! sed -i` edits style.css; the colour changes, marker survives.
 *
 *   LARPABLE_ACCEPTANCE_URL  app (default http://127.0.0.1:5196; started here with Vite if down)
 *   LARPABLE_CHROMIUM        Chromium binary (default: newest in ~/.cache/ms-playwright)
 *   VIEWPORTS                comma list of desktop,phone (default both)
 *   EVIDENCE_DIR             screenshots + summary (default docs/evidence/hmr)
 *   WISP                     guest network proxy, passed as `?wisp=` (default: the app's own)
 *
 * Run: `bun run acceptance:hmr`
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium, type Browser, type Frame, type Locator } from "playwright-core";

import { ensureBooted } from "./lib/boot.ts";

const root = resolve(import.meta.dirname, "..");
const PORT = 5196;
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || `http://127.0.0.1:${String(PORT)}`).replace(/\/+$/, "");
const evidence = process.env.EVIDENCE_DIR?.trim() || join(root, "docs", "evidence", "hmr");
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


const WS_PORT = 3001;
const HMR_PORT = 3002;
const HMR_DIR = "/tmp/hmr-app";
const WORKSPACE = "/workspace";

/** The WebSocket + SSE server (guest :3001). */
const WS_SERVER_TS = `
const server = Bun.serve({
  port: ${String(WS_PORT)},
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      if (srv.upgrade(req)) return;
      return new Response("upgrade failed", { status: 400 });
    }
    if (url.pathname === "/sse") {
      let n = 0;
      const stream = new ReadableStream({
        async pull(controller) {
          if (n >= 3) { await Bun.sleep(60000); controller.close(); return; }
          if (n > 0) await Bun.sleep(800);
          n += 1;
          controller.enqueue(new TextEncoder().encode("id: " + n + "\\ndata: tick " + n + "\\n\\n"));
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    }
    return new Response("<!doctype html><html><head><title>ws</title></head><body><h1>ws server</h1></body></html>", { headers: { "content-type": "text/html" } });
  },
  websocket: {
    open(ws) { ws.send("hello"); },
    message(ws, message) {
      if (message === "close-me") { ws.close(4001, "server says bye"); return; }
      if (typeof message !== "string") { ws.send(message); return; }
      ws.send("echo:" + message);
    },
  },
});
console.log("listening", server.port);
`;

/** Bun's HTML dev server project (guest :3002). `app.ts` self-accepts, so an edit hot-swaps. */
const HMR_FILES: Record<string, string> = {
  "index.html":
    '<!doctype html><html><head><title>hmr app</title><link rel="stylesheet" href="./style.css"></head><body><h1 id="msg">loading</h1><script type="module" src="./app.ts"></script></body></html>\n',
  "app.ts": 'import { message } from "./message";\ndocument.getElementById("msg")!.textContent = message;\nif (import.meta.hot) import.meta.hot.accept();\n',
  "message.ts": 'export const message = "version one";\n',
  "style.css": "h1 { color: rgb(255, 0, 0); }\n",
};

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const WRITE_FILES = [
  `mkdir -p ${HMR_DIR}`,
  `echo ${b64(WS_SERVER_TS)} | base64 -d > /tmp/ws-server.ts`,
  ...Object.entries(HMR_FILES).map(([name, text]) => `echo ${b64(text)} | base64 -d > ${HMR_DIR}/${name}`),
].join(" && ");
const START_WS = `(setsid nohup bun /tmp/ws-server.ts > /tmp/ws-srv.log 2>&1 < /dev/null &)`;
const START_HMR = `(cd ${HMR_DIR} && setsid nohup bun ./index.html --port ${String(HMR_PORT)} > /tmp/hmr-srv.log 2>&1 < /dev/null &)`;
const START_SERVERS = `! ${WRITE_FILES} && ${START_WS} && ${START_HMR} && sleep 3 && echo started`;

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
 * port 5196, with HMR off (see below) and a watcher that ignores `.claude/` and `docs/evidence/`:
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
  /** Every console line from any frame (the HMR client logs from the preview frame). */
  const frameConsole: string[] = [];
  page.on("console", (message) => {
    frameConsole.push(message.text());
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  /** Document loads of preview frames, per port (a full reload is one more). */
  const portLoads = new Map<number, number>();
  page.on("framenavigated", (frame) => {
    const match = /\/__preview__\/port-(\d+)\//.exec(frame.url());
    if (match !== null && frame !== page.mainFrame()) portLoads.set(Number(match[1]), (portLoads.get(Number(match[1])) ?? 0) + 1);
  });
  const frameLoads = (port: number) => portLoads.get(port) ?? 0;
  /** A "Failed to load resource" console line has no URL; this says which one. */
  page.on("response", (response) => {
    if (response.status() >= 400) consoleErrors.push(`HTTP ${String(response.status())} ${response.url()}`);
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
    const file = `acc-hmr-${String(readCounter)}.txt`;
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

  /* -------------------------------------------------------------- the steps */

  try {
    const booted = await step("1 boot", async () => {
      await page.goto(`${baseUrl}/?surface=workspace${WISP ? `&wisp=${encodeURIComponent(WISP)}` : ""}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
      const result = await ensureBooted(page, { log: (line) => log(`  [${vp.name}] ${line}`), timeoutMs: BOOT_TIMEOUT_MS });
      bootNavigations = navigations;
      return `${result.path} in ${String(Math.round(result.waitedMs / 1000))} s`;
    });
    if (!booted) return;

    const warmed = await step("2 warm runtime (bun --version)", async () => {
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

    const started = await step("3 start the WebSocket/SSE server (:3001) and Bun's HMR dev server (:3002)", async () => {
      await sendAndWait(START_SERVERS);
      const probe = await runAndRead(
        `for i in $(seq 1 30); do curl -s -m 5 http://localhost:${String(WS_PORT)}/ | grep -q 'ws server' && curl -s -m 10 http://localhost:${String(HMR_PORT)}/ | grep -q 'hmr app' && break; sleep 1; done; ` +
          `curl -s -m 5 http://localhost:${String(WS_PORT)}/; echo; curl -s -m 10 http://localhost:${String(HMR_PORT)}/ | head -c 400; echo; ss -ltn; echo '--- ws'; cat /tmp/ws-srv.log; echo '--- hmr'; cat /tmp/hmr-srv.log`,
      );
      if (!probe.includes("ws server")) throw new Error(`:3001 did not answer: ${JSON.stringify(probe.slice(0, 600))}`);
      if (!probe.includes("hmr app")) throw new Error(`:3002 did not answer: ${JSON.stringify(probe.slice(0, 900))}`);
      return `both answer; Bun dev server injected its client: ${String(probe.includes("/_bun/client/"))}`;
    });
    if (!started) return;

    let wsFrame: Frame | null = null;
    await step("4 WebSocket ws://localhost:3001/ws: hello, text echo, binary echo, client close", async () => {
      await navigate(`localhost:${String(WS_PORT)}`);
      const shown = await waitForPortFrame(WS_PORT);
      wsFrame = shown.frame;
      await shown.frame.locator("h1").waitFor({ timeout: UI_TIMEOUT_MS });
      const result = await shown.frame.evaluate(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            const out: Record<string, unknown> = { shim: "__larpableWsShim" in window, events: [] as string[] };
            const events = out.events as string[];
            const ws = new WebSocket("ws://localhost:3001/ws");
            out.instanceOf = ws instanceof WebSocket;
            out.initialState = ws.readyState;
            ws.binaryType = "arraybuffer";
            const timer = setTimeout(() => resolve({ ...out, timeout: true }), 25_000);
            let step = 0;
            ws.onopen = () => events.push("open");
            ws.onerror = () => events.push("error");
            ws.onmessage = (event) => {
              if (typeof event.data === "string") events.push(`message:${event.data}`);
              else events.push(`binary:${Array.from(new Uint8Array(event.data as ArrayBuffer)).join(",")}`);
              step += 1;
              if (step === 1) ws.send("ping");
              else if (step === 2) ws.send(new Uint8Array([1, 2, 250]));
              else if (step === 3) ws.close(1000, "done");
            };
            ws.onclose = (event) => {
              clearTimeout(timer);
              resolve({ ...out, close: { code: event.code, reason: event.reason, wasClean: event.wasClean }, finalState: ws.readyState, url: ws.url });
            };
          }),
      );
      const events = (result.events as string[]).join(" → ");
      const close = result.close as { code: number; wasClean: boolean } | undefined;
      const expected = "open → message:hello → message:echo:ping → binary:1,2,250";
      if (result.timeout === true || events !== expected || close?.code !== 1000 || close.wasClean !== true) {
        throw new Error(`events ${events}; ${JSON.stringify(result)}`);
      }
      return `${events} → close ${String(close.code)} clean; shim installed: ${String(result.shim)}; instanceof: ${String(result.instanceOf)}; url ${String(result.url)}`;
    });

    await step("5 WebSocket relative /ws: server-initiated close 4001 reaches the page", async () => {
      if (wsFrame === null) throw new Error("no frame from step 4");
      const current: Frame = wsFrame;
      const result = await current.evaluate(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            const events: string[] = [];
            const ws = new WebSocket("/ws");
            const timer = setTimeout(() => resolve({ events, timeout: true }), 25_000);
            ws.onmessage = (event) => {
              events.push(`message:${String(event.data)}`);
              if (event.data === "hello") ws.send("close-me");
            };
            ws.onclose = (event) => {
              clearTimeout(timer);
              resolve({ events, code: event.code, reason: event.reason, wasClean: event.wasClean, url: ws.url });
            };
          }),
      );
      if (result.code !== 4001 || result.reason !== "server says bye") throw new Error(JSON.stringify(result));
      return `${(result.events as string[]).join(" → ")} → close ${String(result.code)} "${String(result.reason)}" clean=${String(result.wasClean)}; url ${String(result.url)}`;
    });

    await step("6 SSE: EventSource('/sse') delivers 3 events incrementally", async () => {
      if (wsFrame === null) throw new Error("no frame from step 4");
      const current: Frame = wsFrame;
      const result = await current.evaluate(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            const started = performance.now();
            const arrivals: Array<{ data: string; at: number }> = [];
            const source = new EventSource("/sse");
            const timer = setTimeout(() => {
              source.close();
              resolve({ arrivals, timeout: true });
            }, 20_000);
            source.onmessage = (event) => {
              arrivals.push({ data: String(event.data), at: Math.round(performance.now() - started) });
              if (arrivals.length === 3) {
                clearTimeout(timer);
                source.close();
                resolve({ arrivals });
              }
            };
          }),
      );
      const arrivals = result.arrivals as Array<{ data: string; at: number }>;
      if (arrivals.length !== 3) throw new Error(JSON.stringify(result));
      const gaps = arrivals.slice(1).map((each, i) => each.at - (arrivals[i]?.at ?? 0));
      if (gaps.some((gap) => gap < 400)) throw new Error(`events were not incremental: ${JSON.stringify(arrivals)}`);
      return arrivals.map((each) => `${each.data} @${String(each.at)} ms`).join(", ");
    });

    let hmrFrame: Frame | null = null;
    const hmrUp = await step("7 localhost:3002 renders and Bun's HMR socket connects", async () => {
      const before = frameConsole.length;
      await navigate(`localhost:${String(HMR_PORT)}`);
      const shown = await waitForPortFrame(HMR_PORT);
      hmrFrame = shown.frame;
      await shown.frame.waitForFunction(() => document.getElementById("msg")?.textContent === "version one", null, { timeout: 60_000 });
      const deadline = Date.now() + 60_000;
      while (!frameConsole.slice(before).some((line) => /Hot-module-reloading socket connected/i.test(line))) {
        if (Date.now() > deadline) throw new Error(`no HMR connect message; frame console: ${JSON.stringify(frameConsole.slice(before).slice(-8))}`);
        await sleep(250);
      }
      const color = await shown.frame.evaluate(() => getComputedStyle(document.getElementById("msg") as HTMLElement).color);
      return `heading "version one" (${color}); console: ${frameConsole.slice(before).filter((line) => /\[Bun\]/.test(line)).join(" | ")}`;
    });

    if (hmrUp) {
      await step("8 HMR: editing message.ts updates the page without a full reload", async () => {
        if (hmrFrame === null) throw new Error("no frame from step 7");
        const current: Frame = hmrFrame;
        await current.evaluate(() => {
          (window as unknown as { __marker?: number }).__marker = 1;
        });
        const loadsBefore = frameLoads(HMR_PORT);
        const startedAt = Date.now();
        await sendAndWait(`! sed -i 's/version one/version two/' ${HMR_DIR}/message.ts && echo edited`);
        await openPreview();
        await current.waitForFunction(() => document.getElementById("msg")?.textContent === "version two", null, { timeout: 60_000 });
        const marker = await current.evaluate(() => (window as unknown as { __marker?: number }).__marker ?? null);
        const reloads = frameLoads(HMR_PORT) - loadsBefore;
        if (marker !== 1) throw new Error(`the page fully reloaded (marker ${String(marker)}, frame loads ${String(reloads)})`);
        return `"version two" ${String(Math.round((Date.now() - startedAt) / 1000))} s after submitting the edit; window.__marker survived; frame navigations: ${String(reloads)}`;
      });

      await step("9 HMR: editing style.css swaps the stylesheet without a reload", async () => {
        if (hmrFrame === null) throw new Error("no frame from step 7");
        const current: Frame = hmrFrame;
        await sendAndWait(`! sed -i 's/255, 0, 0/0, 128, 0/' ${HMR_DIR}/style.css && echo edited`);
        await openPreview();
        await current.waitForFunction(() => getComputedStyle(document.getElementById("msg") as HTMLElement).color === "rgb(0, 128, 0)", null, { timeout: 60_000 });
        const marker = await current.evaluate(() => (window as unknown as { __marker?: number }).__marker ?? null);
        if (marker !== 1) throw new Error(`the page fully reloaded (marker ${String(marker)})`);
        return "color rgb(0, 128, 0); window.__marker survived";
      });
    }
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
    `# WebSocket, SSE and HMR acceptance (PRD 07 Phase 2: §5.3, §5.4, §18.2, §18.3)`,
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
