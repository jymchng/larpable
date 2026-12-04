/**
 * END-TO-END PROOF of the three fixes, against a clean checkout of the pushed commit.
 *
 * Every check prints a positive control alongside the result, because the failure mode that cost
 * this task the most time was a probe that measured nothing and looked like agreement:
 *   - the overlap check prints the leaf boxes it compared, so "0 overlaps" cannot mean "no rows";
 *   - the menu check prints the pane's y and the first row's y, so "top aligned" cannot mean
 *     "the launcher never rendered";
 *   - the notice check prints the buttons it counted, so "0 buttons" cannot mean "no notice".
 *
 * Run: PROBE_URL=http://127.0.0.1:5290/ node scripts/probe-three-fixes.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.PROBE_URL ?? "http://127.0.0.1:5290/";
// Chromium needs these to expose SharedArrayBuffer; without them `crossOriginIsolated` is false,
// the support probe reports the machine unsupported, and it never boots — which makes every
// process-row measurement below silently empty.
const browser = await chromium.launch({
  args: [
    "--enable-features=SharedArrayBuffer",
    "--cross-origin-opener-policy=same-origin",
    "--cross-origin-embedder-policy=require-corp",
  ],
});
let failures = 0;

const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`);
};

/** Optionally force a root font size before styles resolve. */
async function open(viewport, { rootPx } = {}) {
  const page = await browser.newPage({ viewport });
  if (rootPx !== undefined) {
    await page.addInitScript((px) => {
      document.addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.fontSize = `${String(px)}px`;
      });
    }, rootPx);
  }
  await page.goto(new URL("/?surface=workspace", BASE).toString(), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2800);
  return page;
}

/** The machine's status, as the words the header shows. */
const headerStatus = (page) =>
  page.evaluate(() => (document.querySelector('[data-testid="environment-summary"]')?.innerText ?? "")
    .replace(/\s+/g, " ").trim().split("|")[0].replace(/^Linux:\s*/, "").trim());

/** Wait for the machine to finish booting. It is slow (~20s) on a loaded machine. */
async function waitReady(page) {
  for (let i = 0; i < 180; i += 1) {
    if ((await headerStatus(page)) === "Ready") return;
    await page.waitForTimeout(500);
  }
  throw new Error(`machine never became Ready (last status: ${await headerStatus(page)})`);
}

/**
 * Open the Terminal view and start a shell, so the Processes panel has a Terminal-sourced row.
 *
 * Discovered the hard way, and each wrong turn hid behind a swallowed exception:
 *   - there is no `nav-tab-terminal` at any width (the phone nav is agent/preview/files/tools);
 *   - the sidebar control exists in the DOM at every width, so clicking it via `evaluate` works;
 *   - nothing starts a shell on its own, and `New shell` is `disabled` until the machine is Ready;
 *   - `process-row` only exists once the Processes view is open, so waiting for one before
 *     navigating there can never succeed.
 * Hence: boot -> Ready -> New shell -> xterm present -> *then* navigate -> row.
 */
async function openShell(page) {
  await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="sidebar-workspace-terminal"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await waitReady(page);
  const newShell = page.getByTestId("terminal-new-shell");
  if ((await newShell.isEnabled().catch(() => false)) && (await page.locator(".xterm").count()) === 0) {
    await newShell.click({ timeout: 20000 });
  }
  for (let i = 0; i < 60; i += 1) {
    if ((await page.locator(".xterm").count()) > 0) return;
    await page.waitForTimeout(500);
  }
  throw new Error("no .xterm appeared — the shell never opened");
}

/** Reach the Processes view, then wait for the row it should now have. */
async function openProcesses(page, width) {
  if (width < 1024) {
    await page.getByTestId("nav-tab-tools").click({ timeout: 20000 });
    await page.getByTestId("tools-processes").click({ timeout: 20000 });
  } else {
    await page.getByTestId("sidebar-workspace-processes").click({ timeout: 20000 });
  }
  await page.getByTestId("process-row").first().waitFor({ state: "attached", timeout: 30000 });
}

// ---------------------------------------------------------------- 1. the overlap
for (const vp of [
  { n: "phone-390", w: 390, h: 844 },
  { n: "phone-320", w: 320, h: 700 },
  { n: "narrow-900", w: 900, h: 800 },
  { n: "desktop-1500", w: 1500, h: 900 },
]) {
  const page = await open({ width: vp.w, height: vp.h });
  await openShell(page);
  await openProcesses(page, vp.w);

  const r = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="process-row"]')];
    const leaves = [];
    const overlaps = [];
    for (const row of rows) {
      const items = [...row.querySelectorAll("*")]
        .filter((el) => el.children.length === 0 && (el.textContent ?? "").trim() !== "")
        .map((el) => {
          const box = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            id: el.getAttribute("data-testid") ?? "sep",
            text: (el.textContent ?? "").trim(),
            x: box.x, y: box.y, w: box.width, h: box.height,
            visible: box.width > 1 && box.height > 1 && cs.display !== "none",
          };
        })
        .filter((i) => i.visible);
      leaves.push(...items.map((i) => `${i.id}:${i.text}`));
      for (let a = 0; a < items.length; a += 1) {
        for (let b = a + 1; b < items.length; b += 1) {
          const A = items[a];
          const B = items[b];
          const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x);
          const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
          if (ox > 2 && oy > 2) overlaps.push(`${A.text} x ${B.text} (${Math.round(ox)}x${Math.round(oy)})`);
        }
      }
    }
    const doc = document.documentElement;
    return {
      rows: rows.length,
      leaves,
      overlaps,
      horizontalOverflow: doc.scrollWidth - doc.clientWidth,
    };
  });

  check(
    `${vp.n}: rows rendered (control)`,
    r.rows > 0,
    `rows=${r.rows} leaves=${JSON.stringify(r.leaves)}`,
  );
  check(`${vp.n}: no text overlap`, r.overlaps.length === 0, `overlaps=${JSON.stringify(r.overlaps)}`);
  check(`${vp.n}: no sideways scroll`, r.horizontalOverflow <= 1, `overflow=${r.horizontalOverflow}px`);
  await page.screenshot({ path: `/tmp/processes-layout/verify-overlap-${vp.n}.png` });
  await page.close();
}

// ---------------------------------------------------------------- 2. the Tools launcher position
for (const vp of [
  { n: "phone-390", w: 390, h: 844 },
  { n: "phone-landscape", w: 844, h: 390 },
  { n: "narrow-900", w: 900, h: 700 },
]) {
  const page = await open({ width: vp.w, height: vp.h });
  const nav = page.getByTestId("nav-tab-tools");
  if (await nav.isVisible().catch(() => false)) {
    await nav.click();
    await page.waitForTimeout(700);
  }
  const r = await page.evaluate(() => {
    const pane = document.querySelector('[data-testid="tools-menu-pane"]');
    const rows = [...document.querySelectorAll('[data-testid^="tools-"]')].filter((e) => e.tagName === "BUTTON");
    const pb = pane?.getBoundingClientRect();
    const first = rows[0]?.getBoundingClientRect();
    const last = rows.at(-1)?.getBoundingClientRect();
    return {
      stage: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage"),
      view: document.querySelector('[data-testid="main-panes"]')?.getAttribute("data-tools-view"),
      paneTop: pb === undefined ? null : Math.round(pb.top),
      paneH: pb === undefined ? null : Math.round(pb.height),
      rowCount: rows.length,
      firstRowTop: first === undefined ? null : Math.round(first.top),
      lastRowBottom: last === undefined ? null : Math.round(last.bottom),
      viewportH: window.innerHeight,
    };
  });

  // Positive control: the launcher must actually be on screen with its rows.
  const controlOk = r.stage === "tools" && r.view === "menu" && r.rowCount === 5;
  check(`${vp.n}: launcher rendered (control)`, controlOk, JSON.stringify(r));

  // Top-aligned means the pane starts in the upper half of the stage, not below an empty row.
  const topHalf = r.paneTop !== null && r.paneTop < r.viewportH / 2;
  check(
    `${vp.n}: launcher starts in the top half (not bottom-aligned)`,
    topHalf,
    `paneTop=${String(r.paneTop)} of viewport ${String(r.viewportH)} (half=${String(Math.round(r.viewportH / 2))})`,
  );

  // And its first row sits near the pane's top, not pushed down by a spacer.
  const tight = r.firstRowTop !== null && r.paneTop !== null && r.firstRowTop - r.paneTop < 60;
  check(`${vp.n}: first row hugs the pane top`, tight, `firstRow=${String(r.firstRowTop)} paneTop=${String(r.paneTop)}`);
  await page.screenshot({ path: `/tmp/processes-layout/verify-tools-${vp.n}.png` });
  await page.close();
}

// ------------------------------------------- 3. the booting state says nothing at all
for (const vp of [
  { n: "desktop-1400", w: 1400, h: 900 },
  { n: "phone-390", w: 390, h: 844 },
]) {
  const page = await browser.newPage({ viewport: { width: vp.w, height: vp.h } });
  await page.goto(new URL("/?surface=landing", BASE).toString(), { waitUntil: "domcontentloaded" });

  // Watch the notice and the header together through the boot. The header is the positive
  // control: it states the machine's status in words, so "no notice" can be distinguished from
  // "the app never got far enough to have a status".
  const seen = [];
  for (let i = 0; i < 60; i += 1) {
    seen.push(
      await page.evaluate(() => {
        const header = document.querySelector('[data-testid="environment-summary"]');
        const note = document.querySelector('[data-testid="landing-environment-note"]');
        return {
          header: (header?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
          notice: note !== null,
          text: note === null ? "" : (note.textContent ?? "").trim().slice(0, 60),
        };
      }),
    );
    await page.waitForTimeout(500);
  }

  const booting = seen.filter((s) => /Booting|Starting|Initializ/i.test(s.header));
  check(
    `${vp.n}: reached the booting state (control)`,
    booting.length > 0,
    `${String(booting.length)} of ${String(seen.length)} samples had a booting header (first: "${(seen[0]?.header ?? "")}")`,
  );
  check(
    `${vp.n}: no notice block while booting`,
    booting.every((s) => !s.notice),
    `notices during boot = ${JSON.stringify([...new Set(booting.map((s) => (s.notice ? s.text : "(none)")))])}`,
  );
  const anyText = seen.some((s) => /Linux is starting|Type now|Open diagnostics/.test(s.text));
  check(
    `${vp.n}: the removed copy never appears`,
    !anyText,
    `states seen = ${JSON.stringify([...new Set(seen.map((s) => `${s.header || "(none)"}${s.notice ? "+notice" : ""}`))].slice(0, 6))}`,
  );
  await page.screenshot({ path: `/tmp/processes-layout/verify-notice-${vp.n}.png` });
  await page.close();
}

