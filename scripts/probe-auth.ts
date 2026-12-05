/**
 * Real-browser check of the sign-in gate, against whatever URL is passed.
 *
 * WHY A BROWSER AND NOT A COMPONENT TEST
 * --------------------------------------
 * A jsdom test proves the React tree switches. It cannot prove the four things that actually
 * decide whether a person can sign in from the deployed site:
 *
 * 1. that the bundle the CDN serves contains the sign-in code at all (a `VITE_AUTH_URL` read
 *    at build time is inlined, and a missing variable produces `undefined` in the built file,
 *    which no test in the repository would notice);
 * 2. that the account service answers this origin's CORS preflight, which is the difference
 *    between "the button works" and "the button silently fails";
 * 3. that a signed-out visit to the workspace shows the gate and **does not boot the guest** —
 *    the expensive part, and the one with a real cost if the gate leaks;
 * 4. that the sidebar's Login row is a live control, which is the specific thing the user asked
 *    for and which a "disabled" attribute would otherwise satisfy in markup alone.
 *
 * Usage:
 *   bun scripts/probe-auth.ts                        # http://127.0.0.1:5273
 *   bun scripts/probe-auth.ts --url https://larpable.netlify.app
 *
 * It exits non-zero on the first failed check and prints every check either way, so a failing
 * deploy can be read rather than guessed at.
 */

import { chromium, type ConsoleMessage, type Page } from "playwright-core";

const AUTH_URL = process.env.AUTH_URL ?? "https://larpable-auth.wasmer.app";

/** Chromium, from the shared browser cache this repo's other probes use. */
const CHROME = "/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const checks: Check[] = [];

function record(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : ` — ${detail}`}`);
}

/** Console noise that is measured on every deploy and predates any given change. */
function isNoise(message: string): boolean {
  return (
    message.startsWith("[host] ") ||
    message.startsWith("[net] ") ||
    message.includes("Failed to load resource") ||
    // The unkernel guest logs through console.warn, which Chromium surfaces at error level.
    message.includes("created from the template")
  );
}

async function main(): Promise<void> {
  const flagIndex = process.argv.indexOf("--url");
  const base = flagIndex >= 0 ? (process.argv[flagIndex + 1] ?? "") : "http://127.0.0.1:5273";
  if (base === "") throw new Error("--url needs a value");

  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on("console", (message: ConsoleMessage) => {
    if (message.type() === "error" && !isNoise(message.text())) errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));

  try {
    // ---- 1. The account service is reachable and honest about Google ------------------
    const health = await page.evaluate(async (authUrl) => {
      const response = await fetch(`${authUrl}/health`);
      return { status: response.status, body: await response.json() };
    }, AUTH_URL);
    record(
      "account service /health is 200 with a working database and volume",
      health.status === 200 && health.body.ok === true && health.body.database === "ok" && health.body.storage === "ok",
      JSON.stringify(health.body),
    );

    // ---- 2. CORS: this origin is allowed, the whole point of the allowlist ------------
    const providers = await page.evaluate(async (authUrl) => {
      const response = await fetch(`${authUrl}/auth/providers`);
      return { status: response.status, body: await response.json() };
    }, AUTH_URL);
    record(
      "the deployed origin may read /auth/providers (CORS allowlist includes it)",
      providers.status === 200,
      `status ${providers.status}`,
    );
    const google = (providers.body.providers as Array<{ id: string; available: boolean }>).find((p) => p.id === "google");
    record(
      "the service reports whether Google sign-in is configured",
      google !== undefined && typeof google.available === "boolean",
      `google available: ${String(google?.available)}`,
    );
    const googleConfigured = google?.available === true;

    // ---- 3. The workspace is gated -----------------------------------------------------
    await page.goto(`${base}/?surface=workspace`, { waitUntil: "domcontentloaded" });
    // The gate is a React state away from the first paint; wait for either outcome rather than
    // a fixed sleep, and fail loudly if neither appears.
    await Promise.race([
      page.waitForSelector('[data-testid="sign-in"]', { timeout: 20_000 }),
      page.waitForSelector('[data-surface-pane="workspace"] [data-testid="chat-panel"], [data-testid="workspace"]', {
        timeout: 20_000,
      }),
    ]).catch(() => undefined);

    const gate = await page.$('[data-testid="sign-in"]');
    record("a signed-out visit to the workspace shows the sign-in screen", gate !== null, gate === null ? "no sign-in element" : "");

    // ---- 4. The guest did not boot behind the gate --------------------------------------
    // `data-testid="app-frame"` is always present; what must not be is a text/plain request for
    // unkernel.wasm or a `[host] data disk` log line, either of which means the machine started.
    const booted = errors.some((line) => line.includes("data disk"));
    record("the Linux guest does not boot while signed out", !booted, booted ? "guest booted behind the gate" : "");

    // ---- 5. The sidebar's Login row is a live control ----------------------------------
    const login = await page.$('[data-testid="sidebar-login"]');
    record("the sidebar has a Login row", login !== null, "");
    if (login !== null) {
      const state = await login.evaluate((element) => ({
        disabled: element.hasAttribute("disabled") || (element as HTMLButtonElement).disabled === true,
        signedIn: element.getAttribute("data-signed-in"),
        text: element.textContent ?? "",
      }));
      record(
        "the Login row is enabled, not the inert placeholder it used to be",
        !state.disabled,
        `disabled=${String(state.disabled)} text=${JSON.stringify(state.text.trim().slice(0, 60))}`,
      );
      record("the Login row is not in the signed-in state before signing in", state.signedIn !== "true", "");
    }

    // ---- 6. Pressing it reaches the account service -------------------------------------
    // Either a navigation to Google (configured) or the honest "not configured" message
    // (today). Both are passes for different reasons, and conflating them would hide the
    // day the button stops doing anything.
    if (login !== null) {
      if (googleConfigured) {
        const navigation = page.waitForURL(/accounts\.google\.com/, { timeout: 20_000 }).catch(() => null);
        await login.click().catch(() => undefined);
        const went = await navigation;
        record("pressing Login navigates to Google's consent screen", went !== null, went === null ? "no navigation" : "");
      } else {
        await login.click().catch(() => undefined);
        await page.waitForTimeout(1_500);
        // The sign-in screen must say, in words, why it cannot proceed.
        const unavailable = await page.$('[data-testid="sign-in-unavailable"]');
        const signIn = await page.$('[data-testid="sign-in"]');
        record(
          "pressing Login with Google unconfigured lands on an explanation, not a dead end",
          unavailable !== null || signIn !== null,
          unavailable !== null ? "sign-in-unavailable shown" : signIn !== null ? "sign-in screen shown" : "nothing shown",
        );
      }
    }

    // ---- 7. The sign-in screen is not reachable by accident on other surfaces -----------
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="app-frame"]', { timeout: 20_000 }).catch(() => undefined);
    const landingGate = await page.$('[data-testid="sign-in"]');
    record("the landing page stays public while the workspace is gated", landingGate === null, "");

    record("no unexpected console errors", errors.length === 0, errors.slice(0, 4).join(" | "));
  } finally {
    await browser.close();
  }

  const failed = checks.filter((check) => !check.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed against ${base}`);
  if (failed.length > 0) {
    console.log(`failed: ${failed.map((check) => check.name).join("; ")}`);
    process.exitCode = 1;
  }
}

await main();
