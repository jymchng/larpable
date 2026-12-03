/**
 * Workspace acceptance (PRD 06 — Composer & Workspace Explorer) in a real Chromium against the dev
 * server and a real, booted in-browser Linux machine. Drives the UI the way a person does, with the
 * deterministic Demo provider (no key, no network), at three viewports:
 *
 *   desktop 1280×800 · tablet 820×1180 · phone 390×844 (isMobile, hasTouch)
 *
 * Each viewport gets a fresh browser context (a fresh machine) and runs these named steps:
 *
 *   1. explorer    — tree lists the workspace after boot; create a file and a folder; edit, save
 *                    (re-read from the guest); rename; the change log says "made in the UI".
 *   2. conflict    — unsaved edit in the Explorer, the file changes on disk (`! echo … > file` in
 *                    the Composer), Save → conflict with Compare / Reload / Overwrite; Reload works.
 *   3. observed    — `! touch observed.txt` appears in the tree within ~10 s, labelled observed;
 *                    the demo agent's own writes are labelled agent.
 *   4. ask mode    — Explorer "Ask AI" attaches a file, Ask mode is sent; the runtime refuses every
 *                    write the (scripted) model asks for. The user bubble is checked separately for
 *                    the attachment and the mode.
 *   5. queue       — a second and third message sent during a run wait in the queue and run after
 *                    it, in order.
 *   6. slash menu  — only working commands are listed (no /help, /model, /export); /files opens
 *                    the Explorer.
 *   7. file link   — a file link in the agent's tool activity opens that file in the Explorer
 *                    (phone: switches to the Files stage).
 *   8. phone stage — Files stage tree → editor → back; document height equals the viewport.
 *
 * The Demo provider is scripted per conversation: its first turn always asks for three
 * `write_file` calls (dist/index.html, a stylesheet, a module) and later turns are empty. The run
 * uses that: the Ask turn is the first turn of a conversation (so the refusal is observable), and
 * `/clear` starts a new conversation whose first (Agent) turn writes the files whose links step 7
 * clicks.
 *
 *   LARPABLE_ACCEPTANCE_URL  app (default http://127.0.0.1:5193; started here with Vite if down)
 *   LARPABLE_CHROMIUM        Chromium binary (default: newest in ~/.cache/ms-playwright)
 *   VIEWPORTS                comma list of desktop,tablet,phone (default all)
 *   EVIDENCE_DIR             screenshots (default docs/evidence/workspace)
 *
 * Run: `bun run acceptance:workspace`
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium, type Browser, type Locator, type Page } from "playwright-core";

import { ensureBooted } from "./lib/boot.ts";

const root = resolve(import.meta.dirname, "..");
const PORT = 5193;
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || `http://127.0.0.1:${String(PORT)}`).replace(/\/+$/, "");
const evidence = process.env.EVIDENCE_DIR?.trim() || join(root, "docs", "evidence", "workspace");
mkdirSync(evidence, { recursive: true });

/** The machine this runs on is often loaded: every wait is generous on purpose. */
const BOOT_TIMEOUT_MS = 600_000;
const RUN_TIMEOUT_MS = 300_000;
const UI_TIMEOUT_MS = 30_000;

interface Viewport {
  name: "desktop" | "tablet" | "phone";
  width: number;
  height: number;
  mobile: boolean;
}

const ALL_VIEWPORTS: Viewport[] = [
  { name: "desktop", width: 1280, height: 800, mobile: false },
  { name: "tablet", width: 820, height: 1180, mobile: false },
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
}
const results: Result[] = [];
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
 * port 5193. Its watcher ignores `.claude/` (agent worktrees) and `docs/evidence/`: measured, a
 * write in another worktree made Vite send a full-page reload mid-run, which reboots the machine
 * and wipes the workspace under the test.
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
  // The Demo provider: a scripted conversation over the real tools (src/llm/demo.ts).
  await context.addInitScript(() => {
    try {
      localStorage.setItem("larpable.llm", JSON.stringify({ v: 1, provider: "demo", model: "demo-1", apiKey: "" }));
    } catch {
      /* storage unavailable: the run will say so when the agent is blocked */
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(UI_TIMEOUT_MS);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  // A reload reboots the machine and empties the conversation: every later step would fail for
  // a reason that is not the product's, so it is counted and named in failures.
  let navigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations += 1;
  });
  let bootNavigations = 0;
  // `/clear` asks with window.confirm.
  page.on("dialog", (dialog) => void dialog.accept());

  let shotIndex = 0;
  const shot = async (label: string) => {
    shotIndex += 1;
    await page
      .screenshot({ path: join(evidence, `${vp.name}-${String(shotIndex).padStart(2, "0")}-${slug(label)}.png`) })
      .catch(() => undefined);
  };

  const record = (step: string, outcome: Outcome, detail: string) => {
    results.push({ viewport: vp.name, step, outcome, detail });
    log(`${outcome === "PASS" ? "✓" : outcome === "FAIL" ? "✗" : "–"} [${vp.name}] ${step}${detail ? ` — ${detail}` : ""}`);
  };

  /** Run a named step; a failure is recorded with a screenshot and the next step still runs. */
  const step = async (name: string, run: () => Promise<string | void>): Promise<boolean> => {
    try {
      const detail = (await run()) ?? "";
      record(name, "PASS", detail);
      await shot(name);
      return true;
    } catch (error) {
      let detail = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
      if (bootNavigations > 0 && navigations > bootNavigations) detail += ` [the page reloaded ${String(navigations - bootNavigations)}× after boot]`;
      record(name, "FAIL", detail);
      await shot(`FAIL-${name}`);
      return false;
    }
  };

  /* -------------------------------------------------------------- page helpers */

  const visible = (selector: string): Locator => page.locator(selector).filter({ visible: true });
  const isVisible = async (selector: string) => (await visible(selector).count()) > 0;
  /** Phones (and narrow tablets) switch stages with a bottom nav; wide screens have an inspector. */
  const hasStages = async () => (await page.locator("[data-testid=nav-tab-files]").count()) > 0 && (await isVisible("[data-testid=nav-tab-files]"));

  const explorer = () => visible("[data-testid=workspace-explorer]").first();
  const row = (path: string) => explorer().locator(`[data-testid=explorer-tree-row][data-path="${path}"]`);
  const editorText = async () => ((await explorer().locator("[data-testid=explorer-code-editor] .cm-content").first().innerText()) ?? "").trim();

  async function openExplorer(): Promise<void> {
    if (await hasStages()) {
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
  }

  /** On a phone the Explorer's list and editor are two stages: get back to the list. */
  async function explorerList(): Promise<void> {
    await openExplorer();
    const back = explorer().locator("[data-testid=explorer-back]").filter({ visible: true });
    if ((await back.count()) > 0) await back.first().click();
    await explorer().locator("[data-testid=explorer-tree]").filter({ visible: true }).first().waitFor();
  }

  async function openAgent(): Promise<void> {
    if (await hasStages()) await visible("[data-testid=nav-tab-agent]").first().click();
    await visible("[data-testid=chat-input]").first().waitFor({ timeout: UI_TIMEOUT_MS });
  }

  async function openFileInExplorer(path: string): Promise<void> {
    await explorerList();
    await row(path).first().waitFor({ timeout: UI_TIMEOUT_MS });
    await row(path).first().click();
    await explorer().locator(`[data-testid=explorer-document][data-path="${path}"]`).filter({ visible: true }).first().waitFor({ timeout: UI_TIMEOUT_MS });
    await explorer().locator("[data-testid=explorer-code-editor] .cm-content").filter({ visible: true }).first().waitFor({ timeout: UI_TIMEOUT_MS });
  }

  const userBubbles = () => page.locator("[data-testid=chat-user]");
  const running = async () => (await page.locator("[data-testid=chat-stop]").count()) > 0;

  async function waitForIdle(timeout = RUN_TIMEOUT_MS): Promise<void> {
    const deadline = Date.now() + timeout;
    // Idle twice in a row: a queued follow-up starts in the gap after a turn ends.
    let quiet = 0;
    while (Date.now() < deadline) {
      const queued = await page.locator("[data-testid=composer-queue-item]").count();
      quiet = !(await running()) && queued === 0 ? quiet + 1 : 0;
      if (quiet >= 3) return;
      await sleep(700);
    }
    throw new Error(`the agent was still running after ${String(timeout)} ms`);
  }

  /** Type into the chat composer and submit (Send, or Queue while a run is active). */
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

  async function sendAndWait(text: string): Promise<void> {
    const before = await userBubbles().count();
    await submit(text);
    await page.waitForFunction((count) => document.querySelectorAll("[data-testid=chat-user]").length > count, before, { timeout: UI_TIMEOUT_MS });
    await waitForIdle();
  }

  /** Is the centre of the first visible element matching `selector` actually on top (not clipped)? */
  async function hittable(selector: string): Promise<string | null> {
    return await page.evaluate((sel) => {
      const element = Array.from(document.querySelectorAll<HTMLElement>(sel)).find((each) => each.getBoundingClientRect().height > 0);
      if (element === undefined) return "not rendered";
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (hit !== null && element.contains(hit)) return null;
      return `covered by ${hit === null ? "nothing (off-screen)" : `${hit.tagName.toLowerCase()}[data-testid=${String(hit.getAttribute("data-testid"))}]`} at ${String(Math.round(rect.left))},${String(Math.round(rect.top))}`;
    }, selector);
  }

  /**
   * Switch the Composer's mode. The Mode menu is tried first; when its options cannot be pressed
   * (see step 4b) the mode command (`/ask`, `/agent`, `/plan` with no text) does the same thing.
   */
  async function ensureMode(mode: "agent" | "ask" | "plan"): Promise<string> {
    await openAgent();
    const trigger = visible("[data-testid=composer-mode]").first();
    if (((await trigger.getAttribute("data-mode")) ?? "") === mode) return "already";
    await trigger.click();
    await sleep(400);
    let how = "mode menu";
    if ((await hittable(`[data-testid=composer-mode-option-${mode}]`)) === null) {
      await visible(`[data-testid=composer-mode-option-${mode}]`).first().click();
    } else {
      await page.keyboard.press("Escape").catch(() => undefined);
      if ((await trigger.getAttribute("aria-expanded")) === "true") await trigger.click();
      const input = visible("[data-testid=chat-input]").first();
      await input.fill(`/${mode}`);
      await visible("[data-testid=chat-slash-suggestions]").first().waitFor();
      await input.press("Enter");
      how = `/${mode} command`;
    }
    await page.waitForFunction(
      (wantedMode) => Array.from(document.querySelectorAll("[data-testid=composer-mode]")).some((each) => each.getBoundingClientRect().height > 0 && each.getAttribute("data-mode") === wantedMode),
      mode,
      { timeout: 10_000 },
    );
    return how;
  }

  async function changeRecord(path: string, timeout = 20_000): Promise<{ origin: string; kind: string; text: string }> {
    await openExplorer();
    await explorer().locator("[data-testid=explorer-view-changes]").click();
    const entry = explorer().locator("[data-testid=explorer-change]").filter({ hasText: path }).first();
    await entry.waitFor({ timeout });
    return {
      origin: (await entry.getAttribute("data-origin")) ?? "",
      kind: (await entry.getAttribute("data-kind")) ?? "",
      text: (await entry.innerText()).replace(/\s+/g, " ").trim(),
    };
  }

  const FILE = "acc-note.md";
  const RENAMED = "acc-renamed.md";
  const FOLDER = "acc-dir";
  const TYPED = "Hello from the workspace acceptance run";

  /* -------------------------------------------------------------- the steps */

  try {
    const booted = await step("boot the machine", async () => {
      await page.goto(`${baseUrl}/?surface=workspace`, { waitUntil: "domcontentloaded", timeout: 180_000 });
      const result = await ensureBooted(page, { log: (line) => log(`  [${vp.name}] ${line}`), timeoutMs: BOOT_TIMEOUT_MS });
      bootNavigations = navigations;
      return `${result.path} in ${String(Math.round(result.waitedMs / 1000))} s`;
    });
    if (!booted) return;

    /* 1. Explorer --------------------------------------------------------- */

    await step("1a explorer lists the workspace after boot", async () => {
      await openExplorer();
      const rows = explorer().locator("[data-testid=explorer-tree-row]");
      await rows.first().waitFor({ timeout: 60_000 });
      // A folder that failed to list during boot shows an inline error; reconciliation must clear it.
      const deadline = Date.now() + 30_000;
      while ((await explorer().locator("[data-testid=explorer-tree-error], [data-testid=explorer-unavailable]").count()) > 0) {
        if (Date.now() > deadline) throw new Error(`stale error in the tree: ${(await explorer().innerText()).slice(0, 160)}`);
        await sleep(1_000);
      }
      const paths = await rows.evaluateAll((each) => each.map((element) => element.getAttribute("data-path")));
      if (paths.length === 0) throw new Error("the tree is empty");
      return `rows: ${paths.join(", ")}`;
    });

    await step("1b create a file and a folder", async () => {
      await explorerList();
      await explorer().locator("[data-testid=explorer-new-file]").click();
      await visible("[data-testid=explorer-name-dialog-input]").first().fill(FILE);
      await visible("[data-testid=explorer-name-dialog-confirm]").first().click();
      await row(FILE).first().waitFor({ state: "attached", timeout: UI_TIMEOUT_MS });
      // Creating a file opens it; on a phone that is the editor stage, so come back for the folder.
      await explorerList();
      // Select the workspace root again so the folder lands there, not next to the selection.
      await explorer().locator(`[data-testid=explorer-tree-row][data-path="${FILE}"]`).first().waitFor();
      await explorer().locator("[data-testid=explorer-new-folder]").click();
      const description = (await visible("[role=dialog]").first().innerText()).replace(/\s+/g, " ");
      await visible("[data-testid=explorer-name-dialog-input]").first().fill(FOLDER);
      await visible("[data-testid=explorer-name-dialog-confirm]").first().click();
      await row(FOLDER).first().waitFor({ timeout: UI_TIMEOUT_MS });
      const kind = await row(FOLDER).first().getAttribute("data-kind");
      if (kind !== "directory") throw new Error(`${FOLDER} is listed as ${String(kind)}`);
      return `created ${FILE} and ${FOLDER}/ (${description.slice(0, 60)})`;
    });

    await step("1c open, edit and save the file", async () => {
      await openFileInExplorer(FILE);
      const tab = explorer().locator(`[data-testid=explorer-tab][data-path="${FILE}"]`);
      await tab.first().waitFor();
      await explorer().locator("[data-testid=explorer-code-editor] .cm-content").filter({ visible: true }).first().click();
      await page.keyboard.type(TYPED);
      await page.waitForFunction((path) => document.querySelector(`[data-testid=explorer-tab][data-path="${path}"]`)?.getAttribute("data-dirty") === "true", FILE, { timeout: 10_000 });
      await explorer().locator("[data-testid=explorer-save]").filter({ visible: true }).first().click();
      await page.waitForFunction((path) => document.querySelector(`[data-testid=explorer-tab][data-path="${path}"]`)?.getAttribute("data-dirty") !== "true", FILE, { timeout: UI_TIMEOUT_MS });
      // Read it back from the guest: close the tab, refresh the tree, open it again.
      await explorer().locator(`[data-testid=explorer-tab-close][data-path="${FILE}"]`).first().click();
      await explorerList();
      await explorer().locator("[data-testid=explorer-refresh]").click();
      await sleep(1_500);
      await openFileInExplorer(FILE);
      const text = await editorText();
      if (!text.includes(TYPED)) throw new Error(`re-read contents: ${JSON.stringify(text.slice(0, 80))}`);
      return "saved and re-read from the guest";
    });

    await step("1d rename the file", async () => {
      await explorerList();
      await row(FILE).first().click();
      await explorerList();
      await explorer().locator("[data-testid=explorer-rename]").click();
      const input = visible("[data-testid=explorer-rename-dialog-input]").first();
      await input.fill(RENAMED);
      await visible("[data-testid=explorer-rename-dialog-confirm]").first().click();
      await explorerList();
      await row(RENAMED).first().waitFor({ timeout: UI_TIMEOUT_MS });
      await page.waitForFunction((path) => document.querySelector(`[data-testid=explorer-tree-row][data-path="${path}"]`) === null, FILE, { timeout: UI_TIMEOUT_MS });
      return `${FILE} → ${RENAMED}`;
    });

    await step("1e change log says made in the UI", async () => {
      const renamed = await changeRecord(RENAMED);
      const folder = await changeRecord(FOLDER);
      if (renamed.origin !== "ui") throw new Error(`${RENAMED} origin ${renamed.origin} (${renamed.text})`);
      if (folder.origin !== "ui") throw new Error(`${FOLDER} origin ${folder.origin}`);
      return `${renamed.text} | ${folder.text}`;
    });

    /* 6. Slash menu (no agent turn needed) -------------------------------- */

    await step("6a slash menu lists only working commands", async () => {
      await openAgent();
      const input = visible("[data-testid=chat-input]").first();
      await input.fill("/");
      const menu = visible("[data-testid=chat-slash-suggestions]").first();
      await menu.waitFor();
      const names = await menu.locator("[role=option] .font-medium").allInnerTexts();
      const listed = names.map((name) => name.split(" ")[0] ?? name);
      const forbidden = listed.filter((name) => ["/help", "/model", "/export"].includes(name));
      await shot("slash-menu");
      await input.fill("");
      if (forbidden.length > 0) throw new Error(`listed: ${forbidden.join(", ")}`);
      if (!listed.includes("/files")) throw new Error(`no /files in ${listed.join(" ")}`);
      return listed.join(" ");
    });

    await step("6b /files opens the Explorer", async () => {
      // Leave the Explorer first, so opening it is the command's doing.
      if (!(await hasStages()) && (await isVisible("[data-testid=inspector-tab-files]"))) {
        await visible("[data-testid=inspector-toggle]").first().click();
        await page.waitForFunction(() => !Array.from(document.querySelectorAll("[data-testid=workspace-explorer]")).some((each) => each.getBoundingClientRect().height > 0), null, { timeout: 10_000 });
      }
      await openAgent();
      const input = visible("[data-testid=chat-input]").first();
      await input.fill("/files");
      await visible("[data-testid=chat-slash-suggestions]").first().waitFor();
      await input.press("Enter");
      await explorer().waitFor({ timeout: 15_000 }).catch(async () => {
        const pressed = await page.locator("[data-testid^=nav-tab-][aria-pressed=true]").evaluateAll((each) => each.map((element) => element.getAttribute("data-testid")));
        throw new Error(`the Explorer did not become visible after /files (stage still ${JSON.stringify(pressed)})`);
      });
      const draft = await page.locator("[data-testid=chat-input]").first().inputValue();
      return `Explorer visible; draft left: ${JSON.stringify(draft)}`;
    });

    /* 4. Ask mode with an attachment (first turn of this conversation) ------ */

    await step("4a Explorer 'Ask AI' attaches the file to the Composer", async () => {
      await openFileInExplorer(RENAMED);
      await explorer().locator("[data-testid=explorer-doc-ask]").filter({ visible: true }).first().click();
      await sleep(800);
      // On a phone "Ask AI" should bring the Composer forward; note whether it did.
      const composerShown = await isVisible("[data-testid=chat-input]");
      await openAgent();
      const chip = visible("[data-testid=composer-attachment]").filter({ hasText: RENAMED }).first();
      await chip.waitFor({ timeout: 10_000 });
      return `chip: ${(await chip.innerText()).replace(/\s+/g, " ").trim()}; composer shown by Ask AI itself: ${String(composerShown)}`;
    });

    await step("4b composer popovers (Mode, Attach) can be used", async () => {
      await openAgent();
      const problems: string[] = [];
      const trigger = visible("[data-testid=composer-mode]").first();
      await trigger.click();
      await sleep(500);
      const expanded = await trigger.getAttribute("aria-expanded");
      const mode = await hittable("[data-testid=composer-mode-option-ask]");
      if (mode !== null) problems.push(`Mode menu open (aria-expanded=${String(expanded)}) but its Ask option is ${mode}`);
      await shot("mode-menu-open");
      await page.keyboard.press("Escape").catch(() => undefined);
      if ((await trigger.getAttribute("aria-expanded")) === "true") await trigger.click();
      const attach = visible("[data-testid=composer-attach]").first();
      await attach.scrollIntoViewIfNeeded();
      await attach.click();
      await sleep(800);
      const picker = await hittable("[data-testid=composer-attach-search], [data-testid=composer-attach-row], [data-testid=composer-attach-local]");
      if (picker !== null) problems.push(`Attach picker open but its content is ${picker}`);
      await shot("attach-picker-open");
      await page.keyboard.press("Escape").catch(() => undefined);
      if ((await attach.getAttribute("aria-expanded")) === "true") await attach.click();
      if (problems.length > 0) throw new Error(problems.join("; "));
      return "Mode menu and Attach picker are on top and pressable";
    });

    let askBubble = "";
    await step("4c Ask mode turn gets no write tools", async () => {
      const how = await ensureMode("ask");
      const chips = await visible("[data-testid=composer-attachment]").allInnerTexts();
      if (!chips.some((chip) => chip.includes(RENAMED))) throw new Error(`the attachment was lost when switching mode (chips: ${JSON.stringify(chips)})`);
      await sendAndWait("What does the attached file say? Answer in one sentence.");
      askBubble = (await userBubbles().last().innerText()).replace(/\s+/g, " ").trim();
      const writes = page.locator("[data-testid=chat-tool-activity][data-tool=write_file]");
      const statuses = await writes.evaluateAll((each) => each.map((element) => element.getAttribute("data-status")));
      const ok = statuses.filter((status) => status === "ok").length;
      if (ok > 0) throw new Error(`${String(ok)} write_file call(s) succeeded in Ask mode`);
      // The model's writes were refused, so nothing appeared in dist/.
      await openExplorer();
      await explorer().locator("[data-testid=explorer-refresh]").click();
      await sleep(2_000);
      const dist = await row("dist").count();
      if (dist > 0) throw new Error("dist/ exists after an Ask-mode turn");
      return `mode set by ${how}; write_file rows: ${JSON.stringify(statuses)} (none ok); no dist/`;
    });

    await step("4d user bubble shows the attachment and the mode", async () => {
      await openAgent();
      const hasFile = askBubble.includes(RENAMED);
      const hasMode = /\bask\b/i.test(askBubble.replace("What does the attached file say? Answer in one sentence.", ""));
      if (!hasFile || !hasMode) throw new Error(`bubble text ${JSON.stringify(askBubble)} — attachment shown: ${String(hasFile)}, mode shown: ${String(hasMode)}`);
      return askBubble;
    });

    /* 2. Conflict ---------------------------------------------------------- */

    await step("2 conflict on save after a change on disk; Reload works", async () => {
      // A new conversation, so the Demo provider's first (writing) turn runs again for step 7.
      await openAgent();
      await visible("[data-testid=chat-input]").first().fill("/clear");
      await visible("[data-testid=chat-slash-suggestions]").first().waitFor();
      await visible("[data-testid=chat-input]").first().press("Enter");
      await page.waitForFunction(() => document.querySelectorAll("[data-testid=chat-user]").length === 0, null, { timeout: 15_000 });
      await ensureMode("agent");

      await openFileInExplorer(RENAMED);
      await explorer().locator("[data-testid=explorer-code-editor] .cm-content").filter({ visible: true }).first().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" (unsaved edit)");
      await page.waitForFunction((path) => document.querySelector(`[data-testid=explorer-tab][data-path="${path}"]`)?.getAttribute("data-dirty") === "true", RENAMED, { timeout: 10_000 });

      await sendAndWait(`! echo disk-version > ${RENAMED}`);

      await openExplorer();
      const tab = explorer().locator(`[data-testid=explorer-tab][data-path="${RENAMED}"]`).first();
      await tab.click();
      await explorer().locator(`[data-testid=explorer-document][data-path="${RENAMED}"]`).filter({ visible: true }).first().waitFor();
      if ((await tab.getAttribute("data-dirty")) !== "true") throw new Error("the unsaved edit was lost while the agent ran");
      const external = await explorer().locator("[data-testid=explorer-external]").count();
      await explorer().locator("[data-testid=explorer-save]").filter({ visible: true }).first().click();
      const conflict = explorer().locator("[data-testid=explorer-conflict]").filter({ visible: true }).first();
      await conflict.waitFor({ timeout: UI_TIMEOUT_MS });
      for (const id of ["explorer-conflict-compare", "explorer-conflict-reload", "explorer-conflict-overwrite"]) {
        await conflict.locator(`[data-testid=${id}]`).waitFor({ timeout: 5_000 });
      }
      const compare = conflict.locator("[data-testid=explorer-conflict-compare]");
      if (await compare.isEnabled()) {
        await compare.click();
        await sleep(800);
      }
      await shot("conflict");
      await conflict.locator("[data-testid=explorer-conflict-reload]").click();
      await page.waitForFunction(() => !Array.from(document.querySelectorAll("[data-testid=explorer-conflict]")).some((each) => each.getBoundingClientRect().height > 0), null, { timeout: UI_TIMEOUT_MS });
      const text = await editorText();
      if (!text.includes("disk-version")) throw new Error(`after Reload the editor shows ${JSON.stringify(text.slice(0, 80))}`);
      if ((await tab.getAttribute("data-dirty")) === "true") throw new Error("still dirty after Reload");
      return `"changed on disk" banner before save: ${external > 0 ? "yes" : "no"}; conflict offered Compare/Reload/Overwrite; Reload shows disk-version`;
    });

    /* 7. File link in tool activity ---------------------------------------- */

    await step("7 file link in tool activity opens the file", async () => {
      await openAgent();
      const link = page.locator("[data-testid=chat-tool-open-file]").filter({ hasText: "dist/index.html" }).first();
      await link.waitFor({ state: "attached", timeout: UI_TIMEOUT_MS });
      // Consecutive tool calls collapse into one summary row: expand the link's group first.
      const group = page.locator("[data-testid=chat-tool-group]").filter({ has: link }).first();
      if ((await group.count()) > 0 && (await group.locator("[data-testid=chat-tool-group-toggle]").getAttribute("aria-expanded")) !== "true") {
        await group.locator("[data-testid=chat-tool-group-toggle]").click();
      }
      await link.scrollIntoViewIfNeeded();
      await link.click();
      await explorer().waitFor({ timeout: 15_000 });
      await explorer().locator('[data-testid=explorer-document][data-path="dist/index.html"]').filter({ visible: true }).first().waitFor({ timeout: UI_TIMEOUT_MS });
      const stage = (await hasStages()) ? `Files stage pressed: ${String(await visible("[data-testid=nav-tab-files]").first().getAttribute("aria-pressed"))}` : "inspector Files tab";
      if ((await hasStages()) && (await visible("[data-testid=nav-tab-files]").first().getAttribute("aria-pressed")) !== "true") throw new Error("the Files stage is not selected");
      return `dist/index.html open (${stage})`;
    });

    /* 3. Observed changes --------------------------------------------------- */

    await step("3 shell-made file appears as observed", async () => {
      await sendAndWait("! touch observed.txt");
      const ended = Date.now();
      await explorerList();
      await row("observed.txt").first().waitFor({ state: "attached", timeout: 15_000 });
      const seconds = ((Date.now() - ended) / 1000).toFixed(1);
      const observed = await changeRecord("observed.txt");
      if (observed.origin !== "observed") throw new Error(`observed.txt origin ${observed.origin} (${observed.text})`);
      const agent = await changeRecord("dist/index.html");
      if (agent.origin !== "agent") throw new Error(`dist/index.html origin ${agent.origin}`);
      return `in the tree ${seconds} s after the turn; "${observed.text}"; agent write: "${agent.text}"`;
    });

    /* 5. Queue ------------------------------------------------------------- */

    await step("5 messages sent during a run are queued and run in order", async () => {
      const before = await userBubbles().count();
      await submit("! sleep 15");
      await page.waitForFunction(() => document.querySelector("[data-testid=chat-stop]") !== null, null, { timeout: UI_TIMEOUT_MS });
      await submit("queued one");
      await submit("queued two");
      const items = visible("[data-testid=composer-queue-item]");
      await page.waitForFunction(() => document.querySelectorAll("[data-testid=composer-queue-item]").length === 2, null, { timeout: 10_000 });
      const queued = (await items.locator("[data-testid=composer-queue-text]").allInnerTexts()).map((each) => each.trim());
      const stillRunning = await running();
      await shot("queue");
      if (queued.join("|") !== "queued one|queued two") throw new Error(`queue shows ${JSON.stringify(queued)}`);
      if (!stillRunning) throw new Error("the first run ended before the queue could be checked");
      await waitForIdle();
      const bubbles = (await userBubbles().allInnerTexts()).slice(before).map((each) => each.replace(/\s+/g, " ").trim());
      const expected = ["! sleep 15", "queued one", "queued two"];
      if (bubbles.join("|") !== expected.join("|")) throw new Error(`conversation order ${JSON.stringify(bubbles)}`);
      return `queue ${JSON.stringify(queued)} while running; ran as ${JSON.stringify(bubbles)}`;
    });

    /* 8. Phone stages -------------------------------------------------------- */

    if (!vp.mobile) {
      record("8 phone files stage: tree → editor → back, height", "N/A", "phone only");
    } else {
      await step("8 phone files stage: tree → editor → back, height", async () => {
        await explorerList();
        const stageOf = async () => explorer().getAttribute("data-mobile-stage");
        if ((await stageOf()) !== "list") throw new Error(`stage ${String(await stageOf())} instead of list`);
        await row(RENAMED).first().click();
        await explorer().locator("[data-testid=explorer-code-editor] .cm-content").filter({ visible: true }).first().waitFor();
        if ((await stageOf()) !== "editor") throw new Error("did not switch to the editor stage");
        if (await explorer().locator("[data-testid=explorer-tree]").first().isVisible()) throw new Error("the tree is still visible beside the editor");
        await sleep(800);
        const geometry = await page.evaluate(() => ({
          inner: window.innerHeight,
          doc: document.scrollingElement?.scrollHeight ?? 0,
          body: document.body.scrollHeight,
        }));
        await shot("phone-editor-stage");
        if (geometry.doc !== geometry.inner) throw new Error(`document ${String(geometry.doc)} px vs viewport ${String(geometry.inner)} px`);
        await explorer().locator("[data-testid=explorer-back]").filter({ visible: true }).first().click();
        await explorer().locator("[data-testid=explorer-tree]").filter({ visible: true }).first().waitFor();
        if ((await stageOf()) !== "list") throw new Error("Back did not return to the list");
        return `editor stage full height (${String(geometry.doc)} = ${String(geometry.inner)} px); Back → list`;
      });
    }
  } finally {
    const relevant = consoleErrors.filter((line) => !/favicon|DevTools/i.test(line));
    log(`  [${vp.name}] console errors: ${String(relevant.length)}${relevant.length > 0 ? `\n    ${relevant.slice(0, 6).map((line) => line.slice(0, 200)).join("\n    ")}` : ""}`);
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
      results.push({ viewport: vp.name, step: "viewport run", outcome: "FAIL", detail: String(error).slice(0, 200) });
    }
  }
} finally {
  await browser.close();
  await server?.close();

  const steps = [...new Set(results.map((each) => each.step))];
  const names = VIEWPORTS.map((each) => each.name);
  const width = Math.max(...steps.map((each) => each.length), 4);
  const lines = [
    `${"step".padEnd(width)}  ${names.map((each) => each.padEnd(7)).join("  ")}`,
    `${"-".repeat(width)}  ${names.map(() => "-------").join("  ")}`,
    ...steps.map((stepName) => `${stepName.padEnd(width)}  ${names.map((name) => (results.find((each) => each.step === stepName && each.viewport === name)?.outcome ?? "—").padEnd(7)).join("  ")}`),
  ];
  const failures = results.filter((each) => each.outcome === "FAIL");
  const summary = [
    `Workspace acceptance (PRD 06) — ${new Date().toISOString()} — ${baseUrl}`,
    "",
    ...lines,
    "",
    `${String(results.filter((each) => each.outcome === "PASS").length)} passed, ${String(failures.length)} failed, ${String(results.filter((each) => each.outcome === "N/A").length)} n/a`,
    ...(failures.length > 0 ? ["", "Failures:", ...failures.map((each) => `  [${each.viewport}] ${each.step}: ${each.detail}`)] : []),
    "",
    "Details:",
    ...results.map((each) => `  [${each.viewport}] ${each.outcome} ${each.step}${each.detail ? ` — ${each.detail}` : ""}`),
  ].join("\n");
  log(`\n${summary}`);
  writeFileSync(join(evidence, "summary.txt"), `${summary}\n`);
  if (failures.length > 0) exitCode = 1;
  process.exit(exitCode);
}
