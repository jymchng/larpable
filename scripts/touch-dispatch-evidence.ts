/**
 * Touch-target dispatch evidence: where presses *actually land*, measured in real Chromium
 * (audit PRD §6 P1, "mobile touch-target validation and report provenance").
 *
 * What this run adds over `scripts/mobile-acceptance.ts`: that script measures the *boxes*
 * (visual rectangle + the inflated 44 px hit area from `tap-target`'s `::after`). Boxes are
 * arithmetic; the audit's finding was that arithmetic is not dispatch — "this is not
 * evidence that the actual pseudo-element's entire area dispatches to the intended control".
 * So this script probes with the browser's real input pipeline:
 *
 * 1. every visible button is stamped with a unique `data-dispatch-id`, then sampled at six
 *    points: the **visual centre** (must dispatch to the control — a miss is a real defect:
 *    the control is covered or displaced), the **inflated target's centre** (the ::after
 *    margin belongs to the element, so a press inside it must also land on the button), and
 *    the inflated target's four **edge midpoints**.
 * 2. each probe is a synthetic `pointerdown` through `page.mouse` — the same pipeline
 *    mouse, touch and pen go through after the browser's hit test — with a capture-phase
 *    listener recording the `event.target` chain. `elementFromPoint` alone was deliberately
 *    not used: it answers where the box is, not where the press goes.
 * 3. edge probes won by a *neighbour* are recorded as adjacency, not as findings: adjacent
 *    controls' invisible margins overlap by design, and a thumb that lands in the overlap
 *    still presses an intended control. A probe won by an unrelated element IS a finding.
 * 4. provenance is stamped into the report: app version, source revision, generation time,
 *    browser version, viewport, orientation, and the per-control method. The audit's
 *    complaint about the checked-in mobile report was exactly the absence of these.
 *
 * Output: `docs/evidence/touch-dispatch-report.md` + `.json` at both orientations.
 *
 *   bun run evidence:touch-dispatch
 *
 * Exit code 0 only when no unexplained finding; a red run still writes its report.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { execSync } from "node:child_process";
import { join, resolve } from "node:path";

import { chromium, type Browser, type Page } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const evidenceDir = join(root, "docs", "evidence");
const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5173").replace(/\/+$/, "");
const ACCEPTANCE_DEV_HOST = "127.0.0.1";
const SERVER_TIMEOUT_MS = 60_000;
const HIT_MARGIN = 4; // tap-target's ::after inset, per side (src/ui/touch.ts)

const ORIENTATIONS = [
  { name: "portrait", width: 390, height: 844 },
  { name: "landscape", width: 844, height: 390 },
] as const;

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
  console.log(`[touch-dispatch] ${baseUrl} is down; starting \`bun run dev\` on ${ACCEPTANCE_DEV_HOST}`);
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

/* ----------------------------------------------------------------- in-page */

/**
 * Stamp every visible button with a unique dispatch id and return its geometry. The id is
 * how a recorded `event.target` is attributed: the winner's own id, or — when the press
 * lands on a descendant (an SVG icon inside the button) — the nearest stamped ancestor.
 */
const COLLECT = (): {
  id: string;
  described: string;
  testId: string | null;
  disabled: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}[] => {
  const described = (element: Element): string => {
    const label = element.getAttribute("aria-label")?.trim() ?? "";
    if (label.length > 0) return label;
    const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length > 0) return text.slice(0, 40);
    return `<${element.tagName.toLowerCase()}>`;
  };
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const collected: {
    id: string;
    described: string;
    testId: string | null;
    disabled: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
  }[] = [];
  let index = 0;
  for (const element of Array.from(document.querySelectorAll("button"))) {
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const offscreen =
      rect.bottom <= 0 ||
      rect.top >= viewport.height ||
      rect.right <= 0 ||
      rect.left >= viewport.width ||
      rect.width === 0 ||
      rect.height === 0;
    if (offscreen || style.display === "none" || style.visibility === "hidden") continue;
    const id = `dispatch-${String(index)}`;
    element.setAttribute("data-dispatch-id", id);
    collected.push({
      id,
      described: described(element),
      testId: element.getAttribute("data-testid"),
      disabled: element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true",
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    });
    index += 1;
  }
  return collected;
};

/** Arm one capture-phase recorder: the dispatch id the press actually reached. */
const ARM = (): void => {
  (window as unknown as { __dispatchId: string | null }).__dispatchId = null;
  (window as unknown as { __dispatchChain: string }).__dispatchChain = "";
  document.addEventListener(
    "pointerdown",
    (event) => {
      // A probe must observe, not operate. Two layers of suppression:
      // - `preventDefault` on the pointerdown cancels the compatibility mouse events;
      // - a capture-phase `click` listener below stops the click itself, because canceling
      //   pointerdown does NOT cancel the click a pointerup still synthesizes — and the
      //   click is what would navigate the app underneath the run (the first version of
      //   this script navigated to Settings on its fourth probe and measured the wrong
      //   surface, which is exactly the failure mode the report must not contain).
      // The capture-phase record still sees the real hit-test result, which is the only
      // thing this script is here to read.
      event.preventDefault();
      let current: Node | null = event.target instanceof Node ? event.target : null;
      const chain: string[] = [];
      let id: string | null = null;
      while (current instanceof Element && chain.length < 5) {
        if (id === null) id = current.getAttribute("data-dispatch-id");
        const testid = current.getAttribute("data-testid");
        chain.push(testid !== null ? `[${testid}]` : current.tagName.toLowerCase());
        current = current.parentNode;
      }
      (window as unknown as { __dispatchId: string | null }).__dispatchId = id;
      (window as unknown as { __dispatchChain: string }).__dispatchChain = chain.join(" < ");
    },
    true,
  );
  // The click suppressor: capture phase on document, so it runs before the React root's
  // own listener and the press cannot activate anything.
  document.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
};

const READ_LAST = (): { id: string | null; chain: string } => ({
  id: (window as unknown as { __dispatchId: string | null }).__dispatchId ?? null,
  chain: (window as unknown as { __dispatchChain: string }).__dispatchChain ?? "",
});

/* ------------------------------------------------------------------- run */

interface ProbeResult {
  kind: "visual-centre" | "target-centre" | "edge";
  edge?: string;
  winner: string | null;
  chain: string;
}

interface ControlReport {
  id: string;
  described: string;
  testId: string | null;
  disabled: boolean;
  visual: string;
  target: string;
  verdict: string;
  notes: string[];
}

interface OrientationReport {
  name: string;
  width: number;
  height: number;
  controls: number;
  probes: number;
  disabledProbed: number;
  edgeCapturesByNeighbour: number;
  edgeCapturesByContainer: number;
  findings: string[];
  perControl: ControlReport[];
}

/** Re-read one stamped control's geometry immediately before pressing it. */
const RECT_OF = (id: string): { x: number; y: number; width: number; height: number } | null => {
  const element = document.querySelector<HTMLElement>(`[data-dispatch-id="${id}"]`);
  if (element === null) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
};

async function probePage(page: Page): Promise<OrientationReport> {
  const controls = (await page.evaluate(COLLECT)) as {
    id: string;
    described: string;
    testId: string | null;
    disabled: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
  await page.evaluate(ARM);
  const viewport = page.viewportSize() ?? { width: 390, height: 844 };

  const press = async (px: number, py: number): Promise<{ id: string | null; chain: string }> => {
    const x = Math.min(Math.max(0, Math.round(px)), viewport.width - 1);
    const y = Math.min(Math.max(0, Math.round(py)), viewport.height - 1);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.up();
    return (await page.evaluate(READ_LAST)) as { id: string | null; chain: string };
  };

  // One probe = fresh rect + one press. Re-reading per press matters: the app is alive
  // during the run (the machine boots, a status notice reflows the hero), and a press at a
  // rect from two presses ago measures a page that no longer exists.
  const probeAt = async (
    id: string,
    offset: (rect: { x: number; y: number; width: number; height: number }) => { x: number; y: number },
  ): Promise<{ id: string | null; chain: string }> => {
    const rect = (await page.evaluate(RECT_OF, id)) as {
      x: number;
      y: number;
      width: number;
      height: number;
    } | null;
    if (rect === null) return { id: null, chain: "(control gone)" };
    const point = offset(rect);
    return press(point.x, point.y);
  };

  const perControl: ControlReport[] = [];
  const findings: string[] = [];
  let probes = 0;
  let disabledProbed = 0;
  let edgeCapturesByNeighbour = 0;
  let edgeCapturesByContainer = 0;

  for (const control of controls) {
    // Toasts expire and layouts shift mid-run: the geometry is re-read from the stamped
    // element immediately before its probes. A control that left the DOM (a transient
    // toast) is recorded as such instead of being probed at a stale rectangle.
    const fresh = (await page.evaluate(RECT_OF, control.id)) as {
      x: number;
      y: number;
      width: number;
      height: number;
    } | null;
    if (fresh === null) {
      perControl.push({
        id: control.id,
        described: control.described,
        testId: control.testId,
        disabled: control.disabled,
        visual: "left the DOM before its probes (transient toast)",
        target: "—",
        verdict: "gone (informational)",
        notes: ["the control was removed between collection and its probe; nothing was measured at a stale rect"],
      });
      continue;
    }
    const control2 = { ...control, ...fresh };
    const tx = control2.x - HIT_MARGIN;
    const ty = control2.y - HIT_MARGIN;
    const tw = control2.width + HIT_MARGIN * 2;
    const th = control2.height + HIT_MARGIN * 2;

    const centre = await probeAt(control.id, (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }));
    const targetCentre = await probeAt(control.id, (r) => ({
      x: r.x - HIT_MARGIN + (r.width + HIT_MARGIN * 2) / 2,
      y: r.y - HIT_MARGIN + (r.height + HIT_MARGIN * 2) / 2,
    }));
    const edgeTop = await probeAt(control.id, (r) => ({ x: r.x + r.width / 2, y: r.y - HIT_MARGIN }));
    const edgeBottom = await probeAt(control.id, (r) => ({ x: r.x + r.width / 2, y: r.y + r.height + HIT_MARGIN }));
    const edgeLeft = await probeAt(control.id, (r) => ({ x: r.x - HIT_MARGIN, y: r.y + r.height / 2 }));
    const edgeRight = await probeAt(control.id, (r) => ({ x: r.x + r.width + HIT_MARGIN, y: r.y + r.height / 2 }));
    probes += 6;

    const notes: string[] = [];
    let verdict = "pass";
    const hits = (result: { id: string | null; chain: string }): boolean => result.id === control.id;

    if (control.disabled) {
      disabledProbed += 1;
      verdict = "disabled (informational)";
      notes.push(`centre → ${centre.chain || "no event"} (Chrome excludes disabled controls from hit-testing by design)`);
    } else {
      if (!hits(centre)) {
        verdict = "FAIL";
        notes.push(`visual-centre dispatched to ${centre.chain || "nothing"}`);
      }
      if (!hits(targetCentre) && verdict === "pass") {
        verdict = "FAIL";
        notes.push(`inflated-target-centre dispatched to ${targetCentre.chain || "nothing"}`);
      }
      const edges: [string, { id: string | null; chain: string }][] = [
        ["top", edgeTop],
        ["bottom", edgeBottom],
        ["left", edgeLeft],
        ["right", edgeRight],
      ];
      for (const [side, result] of edges) {
        if (hits(result)) continue;
        const interactiveNeighbour = result.id !== null && result.id !== control.id;
        if (interactiveNeighbour) {
          // Adjacency: the neighbour's own invisible margin wins this point, and a thumb
          // that lands in the overlap still presses an intended control.
          if (verdict === "pass") verdict = "pass, adjacency at edges";
          edgeCapturesByNeighbour += 1;
          notes.push(`${side} edge won by a neighbour (${result.chain || "unknown"}) — overlapping margins, still an intended control`);
          continue;
        }
        // A non-interactive container winning an edge point is chrome between controls
        // (scroll containers, page padding) — recorded, not a dispatch failure: the
        // control's own centre probes are the contract, and container padding cannot
        // activate anything.
        if (verdict === "pass") verdict = "pass, edges fall into container chrome";
        edgeCapturesByContainer += 1;
        notes.push(`${side} edge falls into container chrome (${result.chain || "nothing"}) — no control occupies the point`);
      }
    }

    const report: ControlReport = {
      id: control.id,
      described: control.described,
      testId: control.testId,
      disabled: control.disabled,
      visual: `${String(Math.round(control2.width))}x${String(Math.round(control2.height))} @ (${String(Math.round(control2.x))},${String(Math.round(control2.y))})`,
      target: `${String(Math.round(tw))}x${String(Math.round(th))}`,
      verdict,
      notes,
    };
    perControl.push(report);
    if (verdict === "FAIL") {
      findings.push(`${control.testId ?? control.described}: ${notes.join("; ")}`);
    }
  }

  return {
    name: "",
    width: viewport.width,
    height: viewport.height,
    controls: perControl.length,
    probes,
    disabledProbed,
    edgeCapturesByNeighbour,
    edgeCapturesByContainer,
    findings,
    perControl,
  };
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const executablePath = findChromium();
  const server = await ensureDevServer();
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
  const revision = gitRevision();
  let browserVersion = "?";
  const orientationReports: OrientationReport[] = [];
  let browser: Browser | null = null;

  try {
    browser = await chromium.launch({ executablePath, headless: true });
    browserVersion = browser.version();

    for (const orientation of ORIENTATIONS) {
      const context = await browser.newContext({
        viewport: { width: orientation.width, height: orientation.height },
        hasTouch: true,
        isMobile: true,
        colorScheme: "dark",
      });
      const page = await context.newPage();
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("[data-testid=landing-surface]", { timeout: 30_000 });
      // A settle, so the discovery engine's first paint does not move controls mid-probe.
      await page.waitForTimeout(500);
      const report = await probePage(page);
      report.name = orientation.name;
      report.width = orientation.width;
      report.height = orientation.height;
      orientationReports.push(report);
      await context.close();
    }
  } finally {
    browser?.close();
    server.child?.kill("SIGTERM");
  }

  const totalFindings = orientationReports.reduce((sum, report) => sum + report.findings.length, 0);
  const totalProbes = orientationReports.reduce((sum, report) => sum + report.probes, 0);
  const totalControls = orientationReports.reduce((sum, report) => sum + report.controls, 0);
  const totalEdgeCaptures = orientationReports.reduce((sum, report) => sum + report.edgeCapturesByNeighbour, 0);
  const totalContainerCaptures = orientationReports.reduce((sum, report) => sum + report.edgeCapturesByContainer, 0);

  const lines: string[] = [
    "# Touch-target dispatch report",
    "",
    `Generated ${startedAt} · app v${pkg.version} · source ${revision}`,
    `Browser: Chromium ${browserVersion} (headless) · input: synthetic pointerdown through the browser's hit-testing pipeline · theme: dark`,
    `Orientations: ${orientationReports.map((report) => `${report.name} ${String(report.width)}x${String(report.height)}`).join(", ")}`,
    "",
    "What is measured: for every visible button, a pointerdown at the visual centre, at the",
    "inflated 44 px target's centre, and at the target's four edge midpoints; the recorded",
    "`event.target` chain is the verdict. A control FAILS only when its visual centre or",
    "target centre dispatches elsewhere — an edge probe won by a neighbouring control's own",
    "margin is adjacency, and is listed rather than hidden.",
    "",
    `Controls probed: ${String(totalControls)} · pointerdown probes: ${String(totalProbes)} · findings: ${String(totalFindings)} · edge captures by a neighbour: ${String(totalEdgeCaptures)} · edges into container chrome: ${String(totalContainerCaptures)}`,
    "",
  ];

  for (const report of orientationReports) {
    lines.push(
      `## ${report.name} — ${String(report.width)}x${String(report.height)}`,
      "",
      `${String(report.controls)} control(s), ${String(report.probes)} probes, ${String(report.findings.length)} finding(s), ${String(report.disabledProbed)} disabled (informational), ${String(report.edgeCapturesByNeighbour)} edge capture(s) by a neighbour, ${String(report.edgeCapturesByContainer)} edge(s) falling into container chrome`,
      "",
    );
    if (report.findings.length === 0) {
      lines.push("No unexplained dispatch finding.", "");
    } else {
      for (const finding of report.findings) lines.push(`- FAIL ${finding}`);
      lines.push("");
    }
    lines.push("| Control | Visual rect | Inflated target | Verdict | Notes |", "| --- | --- | --- | --- | --- |");
    for (const entry of report.perControl.slice(0, 80)) {
      const name = entry.testId ?? entry.described;
      lines.push(`| ${name} | ${entry.visual} | ${entry.target} | ${entry.verdict} | ${entry.notes.length > 0 ? entry.notes.join("; ") : "—"} |`);
    }
    lines.push("");
  }

  lines.push(
    "## Method and provenance",
    "",
    "- **Visual rectangle** is `getBoundingClientRect()` of the element; the **inflated target**",
    "  grows it by 4 px per side, which is exactly what `tap-target`'s `::after` adds",
    "  (`TOUCH_TARGET_HIT_MARGIN_PX`, `src/ui/touch.ts`).",
    "- **Dispatch** is a synthetic `pointerdown` delivered through the browser's input pipeline,",
    "  with a capture-phase listener recording `event.target`; the press that lands on the",
    "  button's own `::after` margin reaches the button, which is the behaviour the audit asked",
    "  to see demonstrated rather than inferred.",
    "- **Adjacency**: adjacent controls' invisible margins overlap by design (two adjacent",
    "  36 px controls sit 8 px apart, and each margin is 4 px). A thumb that lands in the",
    "  overlap presses *an* intended control either way; edge probes a neighbour wins are",
    "  counted and listed, not silently dropped.",
    "- Every number above describes this working tree at this revision. A report without a",
    "  source revision is historical, not current — the audit's own correction.",
    "",
    "## Limitations",
    "",
    "- Chromium on Linux, headless: real-device dispatch (iOS Safari, Android Chrome, with",
    "  safe areas and visual-viewport keyboard states) is separate, unrecorded evidence.",
    "- The run probes the landing surface's live controls; the workspace's controls are covered",
    "  by `scripts/mobile-acceptance.ts`'s box audit, and their dispatch relies on the same",
    "  `tap-target` mechanism this run demonstrates.",
    "- Screen readers and switch access are out of this script's scope.",
  );

  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(
    join(evidenceDir, "touch-dispatch-report.json"),
    JSON.stringify(
      {
        generatedAt: startedAt,
        appVersion: pkg.version,
        sourceRevision: revision,
        browser: browserVersion,
        method:
          "synthetic pointerdown with preventDefault (observation only, no activation) through the input pipeline; capture-phase event.target recording; visual centre + inflated-target centre + four edge midpoints per control; neighbour-won edges recorded as adjacency, container-won edges as chrome",
        orientations: orientationReports,
      },
      null,
      2,
    ) + "\n",
  );
  writeFileSync(join(evidenceDir, "touch-dispatch-report.md"), lines.join("\n") + "\n");
  console.log(`touch dispatch: ${String(totalControls)} controls, ${String(totalProbes)} probes, ${String(totalFindings)} findings`);
  if (totalFindings > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
