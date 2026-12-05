/**
 * PRD 09 §14 in a real browser against a real Linux guest: how far does the Agents tab actually work?
 *
 * ## Why this exists
 *
 * PRD 09's evidence document (`docs/evidence/prd09-concurrent-agents.md`) ends with a sentence rather than a
 * claim: *"No browser, no Unkernel guest, no real model … That needs a browser run against the built app,
 * which is the next verification step and is not claimed here."* This script is that run. It does not assert
 * that the feature works — it **measures** what happens and writes down where it stops. An honest "it stops
 * here" is the deliverable, so the script never manufactures a pass:
 *
 * - the panel rendering is asserted (it is a plain UI question with a plain answer);
 * - everything about delegation is *recorded*, not asserted — the tool list in the request the browser sent,
 *   the panel's rows and their own `data-status` attributes, the branches, the guest's git;
 * - exit code 0 means "the investigation completed" (the guest booted, the tab was found, the turn was
 *   attempted or its blocker was quoted). It is 1 only when a probe itself failed, because a failing probe
 *   and a guest that never booted look identical and must never be reported as one another.
 *
 * ## Two modes, and why the second one is labelled everywhere
 *
 * The **shipped** mode measures the code on the branch, untouched.
 *
 * The **counterfactual** mode (`LARPABLE_PRD09_COUNTERFACTUAL=1`) answers the next question — *if the model
 * were offered `spawn_subagent`, how far would the panel get?* — because on the shipped code it never is.
 * The only way to ask that of today's code is to change one line, so the script changes exactly one line,
 * runs the same turn, and reverts it in a `finally`. Every report section this mode produces is headed
 * "counterfactual", and the screenshots have distinct names, so the two can never be confused.
 *
 *   node --experimental-strip-types scripts/prd09-agents-panel-acceptance.ts
 *   LARPABLE_PRD09_COUNTERFACTUAL=1 node --experimental-strip-types scripts/prd09-agents-panel-acceptance.ts
 *
 * Env:
 *   LARPABLE_ACCEPTANCE_URL   base URL; default http://127.0.0.1:5293 (a worktree dev server)
 *   LARPABLE_CHROMIUM         Chromium binary; default the newest in ~/.cache/ms-playwright
 *   LARPABLE_PRD09_TURN_MS    how long to wait for the agent turn; default 240000
 *
 * Output:
 *   docs/evidence/prd09-agents-panel.md                        the shipped findings
 *   docs/evidence/prd09-agents-panel-counterfactual.md         the counterfactual findings
 *   docs/evidence/prd09-agents-panel-empty.png                 the Agents tab before any turn
 *   docs/evidence/prd09-agents-panel.png                       the Agents tab after the shipped turn
 *   docs/evidence/prd09-agents-panel-counterfactual.png        (counterfactual mode)
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium, type Browser, type Page } from "playwright-core";

import { ensureBooted } from "./lib/boot.ts";
import { runInTerminal, transcript } from "./lib/term-channel.ts";

const root = resolve(import.meta.dirname, "..");
const evidenceDir = join(root, "docs", "evidence");

const baseUrl = (process.env.LARPABLE_ACCEPTANCE_URL?.trim() || "http://127.0.0.1:5293").replace(/\/+$/, "");
// The guest boots in a wasm VM on the same machine the rest of the suite runs on. Under a loaded box
// (measured: load average 8.8 with other agents running vitest) 180 s is not enough, and a boot timeout
// would overwrite a good report with an empty one. So it is overridable rather than a constant that
// silently decides whether this run measured anything.
const BOOT_TIMEOUT_MS = Number(process.env.LARPABLE_PRD09_BOOT_MS ?? 180_000);
const TURN_TIMEOUT_MS = Number(process.env.LARPABLE_PRD09_TURN_MS ?? 240_000);
// The guest has no git in its image; its shell's command-not-found handler `apt-get install`s it, which was
// measured at ~135 s idle and much longer under load. Waiting too briefly turns "apt is still unpacking" into
// a false "there is no git", so this is generous and overridable.
const GIT_WAIT_MS = Number(process.env.LARPABLE_PRD09_GIT_MS ?? 420_000);
const COUNTERFACTUAL = process.env.LARPABLE_PRD09_COUNTERFACTUAL === "1";

// One report per mode, never one file for both: a counterfactual that overwrote the shipped measurement
// would make the product's behaviour indistinguishable from the behaviour one edit away.
const reportPath = join(evidenceDir, COUNTERFACTUAL ? "prd09-agents-panel-counterfactual.md" : "prd09-agents-panel.md");

const PROMPT =
  "Use spawn_subagent to create one subagent that writes a file named hello.txt containing hello, in your workspace. Wait for it to finish and report what it produced.";

/**
 * The line that decides whether the session ever sees a delegation configuration.
 *
 * `App.tsx` passes `delegation: subagentDelegation` and never passes a `subagents` port. The hook then builds
 * the session options with `subagents: current.subagents ?? null` — and `session.ts` reads an explicit `null`
 * as the user's §15 switch saying *off*, which wins over the host it would otherwise build:
 * `const subagentPort = options.subagents === null ? null : (options.subagents ?? builtPort)`.
 */
const COERCION_FILE = join(root, "src", "ui", "use-agent-chat.ts");
const COERCION_ORIGINAL = "            subagents: current.subagents ?? null,\n";
const COERCION_PATCHED =
  "            ...(current.subagents === null || current.subagents === undefined ? {} : { subagents: current.subagents }),\n";

/**
 * Which line the file carries now, decided by *meaning* rather than by a byte-for-byte match.
 *
 * This matters because the fix landed in the tree in its own wording (with a comment above it), so the
 * counterfactual patch is no longer needed to reach the post-fix state and the shipped report must say so.
 * A string comparison against the experiment's exact patch text would report "not fixed" about a tree that
 * is fixed — the same class of error as reporting a slow `apt-get` as "there is no git".
 */
function coercionState(): "coerces-to-null" | "omits-when-unset" | "neither" {
  if (!existsSync(COERCION_FILE)) return "neither";
  const source = readFileSync(COERCION_FILE, "utf8");
  if (source.includes(COERCION_ORIGINAL)) return "coerces-to-null";
  // The property that matters: the key is only passed when the caller actually supplied a value.
  if (/\.\.\.\(\s*current\.subagents === undefined \? \{\} : \{ subagents: current\.subagents \}\s*\)/.test(source)) return "omits-when-unset";
  if (source.includes(COERCION_PATCHED)) return "omits-when-unset";
  return "neither";
}

interface PanelState {
  atMs: number;
  statuses: string[];
  titles: string[];
  text: string;
}

interface Findings {
  session: { url: string; target: string; chromium: string; browser: string; mode: string; startedAt: string };
  boot: { footer: string; path: string; waitedMs: number; afterReload: boolean } | null;
  panel: {
    tabFound: boolean;
    tabLabel: string | null;
    rendered: boolean;
    emptyStateFound: boolean;
    text: string;
    emptyText: string | null;
    rows: number;
  } | null;
  config: {
    composerProblem: string | null;
    sendDisabledWithDraft: boolean;
    sendTitleWithDraft: string | null;
    sendTitleEmpty: string | null;
    inputPlaceholder: string | null;
    storedSettings: string | null;
  } | null;
  turn: {
    attempted: boolean;
    requestSent: boolean;
    toolCount: number | null;
    toolNames: string[];
    hasSpawnSubagent: boolean;
    systemPromptMentionsSpawn: boolean | null;
    panelStates: PanelState[];
    branches: string[];
    finalStatuses: string[];
    finalPanelText: string;
    transcript: string;
    timedOut: boolean;
    maxRows: number;
  } | null;
  guest: {
    gitVisible: string | null;
    gitInstalledByGuest: boolean;
    gitVersion: string | null;
    repoToplevel: string | null;
    notes: string[];
  };
  worktrees: string | null;
  failure: string | null;
  shots: string[];
  patch: { applied: boolean; reverted: boolean; detail: string } | null;
}

const findings: Findings = {
  session: {
    url: baseUrl,
    target: /127\.0\.0\.1|localhost/.test(baseUrl) ? "local dev server" : "remote deployment",
    chromium: "",
    browser: "",
    mode: COUNTERFACTUAL
      ? "COUNTERFACTUAL — one line patched in src/ui/use-agent-chat.ts, reverted after the run"
      : coercionState() === "omits-when-unset"
        ? // The shipped report must not call itself "unmodified" if the defect it documents has since been
          // fixed in the tree: that label is about the code under measurement, not about this script's
          // intent, and a reader comparing the reports would be misled by it.
          "the tree as it stands — it already carries the fix for defect 1 (see §8)"
        : "shipped code, unmodified",
    startedAt: new Date().toISOString(),
  },
  boot: null,
  panel: null,
  config: null,
  turn: null,
  guest: { gitVisible: null, gitInstalledByGuest: false, gitVersion: null, repoToplevel: null, notes: [] },
  worktrees: null,
  failure: null,
  shots: [],
  patch: null,
};

/** Same rationale as `scripts/browser-acceptance.ts`: the cached Chromium, never Playwright's registry. */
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

async function text(page: Page, selector: string): Promise<string | null> {
  const locator = page.locator(selector).first();
  if ((await locator.count()) === 0) return null;
  const value = (await locator.innerText().catch(() => ""))?.trim();
  return value.length > 0 ? value : null;
}

/** Every subagent row's `data-status`, in order. The panel's own attribute, not a guess from colour. */
async function rowStatuses(page: Page): Promise<string[]> {
  const rows = page.locator("[data-testid=subagent-row]");
  const count = await rows.count();
  const out: string[] = [];
  for (let index = 0; index < count; index += 1) {
    out.push((await rows.nth(index).getAttribute("data-status")) ?? "(no status attribute)");
  }
  return out;
}

/** The rows' titles, so the report can say *which* task it saw rather than only how many. */
async function rowTitles(page: Page): Promise<string[]> {
  const rows = page.locator("[data-testid=subagent-row]");
  const count = await rows.count();
  const out: string[] = [];
  for (let index = 0; index < count; index += 1) {
    out.push(((await rows.nth(index).innerText().catch(() => "")) ?? "").split("\n")[0]?.trim() ?? "");
  }
  return out;
}

/**
 * Type one command into the guest's pty and wait for its **output**, not its echo.
 *
 * Typing is delegated to `scripts/lib/term-channel.ts`, which types the line, reads the pty's DOM mirror back
 * and presses Enter only once the whole line echoed — measured there, a fast `keyboard.type` into this
 * terminal drops characters, and a short command is a *different* command.
 *
 * The marker is then required **twice**: the shell echoes the command (marker included) before running it, so
 * a single occurrence proves only that the terminal received the line. Two prove the command printed.
 *
 * A probe that echoes but never answers is reported as "no answer", never as a negative result — that
 * distinction is the whole reason the guest probes are written this way.
 */
async function askGuest(page: Page, line: string, marker: string, timeoutMs = 60_000): Promise<{ answered: boolean; seen: string }> {
  await page
    .locator("[data-testid=terminal-panel][data-connection=connected]")
    .waitFor({ timeout: 120_000 })
    .catch(() => undefined);
  // Let the previous command finish painting before typing the next one. Measured: typing into this pty
  // while it is still writing output interleaves the two commands, and the guest then runs a mangled line —
  // which reads as "git commit failed" when nothing was ever committed.
  await settle(page);
  const typed = await runInTerminal(page, [line], marker, timeoutMs);
  if (!typed.answered) return { answered: false, seen: typed.tail };
  const deadline = Date.now() + timeoutMs;
  let seen = await transcript(page);
  while (Date.now() < deadline) {
    if (seen.split(marker).length - 1 >= 2) {
      await settle(page);
      return { answered: true, seen: await transcript(page) };
    }
    await sleep(400);
    seen = await transcript(page);
  }
  return { answered: false, seen: seen.slice(-800) };
}

/** Wait until the terminal's mirror has stopped changing, so the next keystroke lands on a quiet prompt. */
async function settle(page: Page, quietMs = 1_500, maxMs = 20_000): Promise<void> {
  let previous = "";
  const deadline = Date.now() + maxMs;
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const now = await transcript(page).catch(() => previous);
    if (now === previous) {
      if (Date.now() - stableSince >= quietMs) return;
    } else {
      previous = now;
      stableSince = Date.now();
    }
    await sleep(300);
  }
}

/** The last line the guest printed that carries the marker, with the terminal's ANSI/OSC noise removed. */
function printedLine(seen: string, marker: string): string | null {
  const lines = seen
    .split(/[\r\n]/)
    // eslint-disable-next-line no-control-regex -- the terminal mirrors escape sequences into the DOM
    .map((line) => line.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trim())
    .filter((line) => line.includes(marker));
  return lines.length === 0 ? null : (lines[lines.length - 1] ?? null);
}

/**
 * §8. The measurements are the evidence; this section is the *reading* that explains them.
 *
 * It is written conditionally on what was measured, so a report never claims a defect the run did not
 * reach. A shipped-mode run stops at the first wall and lists only that one; a counterfactual run reached
 * past it and lists the rest. Every line cites the file and the exact expression, because "the tool is
 * missing" is a symptom and the next person needs the cause.
 */
function defects(measured: Findings): string[] {
  const out: string[] = [];
  const turn = measured.turn;
  const offered = turn !== null && turn.requestSent && turn.hasSpawnSubagent;
  const stuck = turn !== null && turn.finalStatuses.some((status) => status === "failed" || status === "partial");

  // Defect 1 is stated in whichever direction the run measured it. Reporting "the tool is missing" from a
  // run where it was offered would be the exact dishonesty this document exists to avoid, and vice versa.
  if (turn !== null && turn.requestSent && !offered) {
    out.push(
      "### Defect 1 — the app never offers `spawn_subagent`, so delegation cannot happen at all",
      "",
      `The turn in §4 carried ${String(turn.toolCount ?? "?")} tools and \`spawn_subagent\` was not among them,`,
      "although this app passes a `delegation` object (the switch is on). `src/ui/use-agent-chat.ts:228` read",
      "",
      "```ts",
      "subagents: current.subagents ?? null,   // \"unset\" becomes an explicit null",
      "```",
      "",
      "and `src/agent/session.ts:315` treats an explicit `null` as PRD 09 §15's *delegation off* switch:",
      "",
      "```ts",
      "const subagentPort: SubagentPort | null =",
      "  options.subagents === null ? null : (options.subagents ?? builtPort);",
      "```",
      "",
      "So the host the session just built was discarded, and `withDelegationTools` (session.ts:366–372) appended",
      "nothing to the caller's explicit tool list. `App.tsx:395–407` passes only `delegation`, never `subagents`,",
      "which is the input the hook then coerced to `null`.",
      "",
      "**Why the tests missed it.** `tests/use-agent-chat-subagents.test.tsx` mounts the hook with `delegation`",
      "and no `subagents`, exactly like the app — but its session mock never applied the null-coercion, so the",
      "hook's mapping was not exercised. `tests/agent-session.test.ts:269–275` covers the explicit `null` case,",
      "which must stay off. Nothing joined the two: the app's real prop shape reaching `spawn_subagent`.",
      "",
    );
  } else if (turn !== null && offered) {
    out.push(
      "### Defect 1 — already fixed in this tree, and the fix is what this run measured",
      "",
      `The turn in §4 carried ${String(turn.toolCount ?? "?")} tools **with** \`spawn_subagent\` among them, so the host`,
      "the session builds now reaches the model. The defect it replaces was measured against the previous",
      "tree and is preserved in git rather than in prose: commit `d268965` of this branch holds the same",
      "script's report for the unpatched line, and it read **25 tools, no `spawn_subagent`, 0 rows**.",
      "",
      "The cause, for the record: `src/ui/use-agent-chat.ts` coerced an unset `subagents` option to an explicit",
      "`null`, and `src/agent/session.ts:315` reads explicit `null` as §15's *delegation off*, so the host was",
      "discarded and `withDelegationTools` appended nothing. The fix omits the key when it is `undefined`.",
      "The covering test is \"does not turn the app's unset subagents option into an explicit null\" in",
      "`tests/use-agent-chat-subagents.test.tsx`; it fails on the old line and passes on this one.",
      "",
    );
  }

  // Defect 2 is only claimed when a task actually reached the worktree allocation and failed there. A run
  // that never delegated cannot demonstrate it, and saying so would be a guess dressed as a measurement.
  if (stuck) {
    out.push(
      "### Defect 2 — the guest image has no `git`, and nothing bootstraps `/workspace` as a repository",
      "",
      "The task in §4 was created and settled without producing reviewed work. `src/agent/worktree.ts:230` runs",
      "`git rev-parse --show-toplevel` to cut a branch; the Debian image ships **no git binary** and nothing in",
      "`src/` ever runs `git init`, so the allocation fails and the task settles FAILED with the port's own",
      "message: `Could not run \`git rev-parse --show-toplevel\`: kwtty: exec git: No such file or directory`.",
      "The guest's *interactive* shell auto-installs git via its command-not-found handler (measured: 19.1 MB",
      "over the proxy, ~135 s), but the agent's non-interactive exec path gets no such help.",
      "",
      "This is a product decision, not a test gap: install git lazily before the first worktree allocation, or",
      "bake it into the image and `git init` the workspace at boot. §5 of",
      "`docs/evidence/prd09-agents-panel-counterfactual.md` shows what the panel does *after* both are done by",
      "hand — it reaches `partial`/NEEDS REVIEW with a real branch and a real file.",
      "",
    );
  }

  // Defect 3 is read off the panel's own text: a row that says FAILED with no explanation is the symptom,
  // and it is quoted rather than described.
  const reasonlessRow =
    turn !== null &&
    turn.finalStatuses.some((status) => status === "failed") &&
    !/Could not run|could not|failed to|because|reason|error/i.test(turn.finalPanelText);
  if (reasonlessRow) {
    out.push(
      "### Defect 3 — a failed subagent is shown with no reason attached",
      "",
      "The row in §4 reads `FAILED` and, apart from the summary line above it, nothing else: the panel body's",
      "full text is quoted there, and it contains no explanation. `src/ui/subagent-view.ts:156–158` fills the",
      "row's `summary`/`reasons` from `task.result`, which is `null` for a task that failed before producing",
      "one. The reason exists — `RegistryTask.lastProblem` (`src/agent/task-registry.ts:94`, set at :280) —",
      "but the view never reads it. The fix is to surface `lastProblem` when `result` is null.",
      "",
    );
  }
  return out;
}

function renderReport(): string {
  const { session, boot, panel, config, turn, guest, worktrees, failure, shots, patch } = findings;
  const quote = (value: string | null): string => (value === null ? "_(not rendered)_" : `“${value}”`);
  const lines: string[] = [
    "# PRD 09 §14 — the Agents tab in a real browser, against a real Linux guest",
    "",
    "Generated by `scripts/prd09-agents-panel-acceptance.ts`. Every quoted string was read out of the rendered",
    "page, out of the exact HTTP request the page sent, or out of the guest's pty during this run. Nothing here",
    "is inferred from a unit test.",
    "",
    `**Run at:** ${session.startedAt}  `,
    `**Page:** ${session.url} (${session.target})  `,
    `**Browser:** ${session.browser || "_(not launched)_"}  `,
    `**Mode:** ${session.mode}`,
    "",
    COUNTERFACTUAL
      ? "> This is the **counterfactual** report. The shipped measurement is `prd09-agents-panel.md`; read that first."
      : "> This is the **shipped** measurement. The counterfactual (what happens one edit away) is `prd09-agents-panel-counterfactual.md`, and none of it is the product's behaviour.",
    "",
  ];

  lines.push(
    "## 1. The guest booted",
    "",
    boot === null
      ? "**The guest did not reach Ready, so none of the rest was measured.**"
      : [
          "The footer summary `ensureBooted` reads:",
          "",
          "```",
          boot.footer,
          "```",
          "",
          `Boot path: ${boot.path}; waited ${String(boot.waitedMs)} ms.${boot.afterReload ? " (After a page reload, in counterfactual mode.)" : ""}`,
        ].join("\n"),
    "",
  );

  if (panel !== null) {
    lines.push(
      "## 2. The Agents tab renders",
      "",
      `- The tab exists and is labelled ${quote(panel.tabLabel)}.`,
      `- The panel body rendered: **${panel.rendered ? "yes" : "no"}**.`,
      `- Subagent rows at that point: **${String(panel.rows)}**.`,
      "",
      panel.emptyStateFound
        ? ["Its empty state, verbatim (`[data-testid=subagents-empty]`):", "", "```", panel.emptyText ?? panel.text, "```"].join("\n")
        : ["It did not render its empty state; the body read:", "", "```", panel.text, "```"].join("\n"),
      "",
    );
  }

  if (config !== null) {
    lines.push(
      "## 3. Could an agent turn start?",
      "",
      "The question is whether the app can send a prompt at all. It is answered from the page, not from an",
      "assumption about configuration.",
      "",
      "| Question | Answer |",
      "| --- | --- |",
      `| Composer's configuration problem (\`problem\`, \`src/ui/availability.ts\`) | ${quote(config.composerProblem)} |`,
      `| Send disabled **with the prompt typed** | ${config.sendDisabledWithDraft ? "yes" : "no"} |`,
      `| Send control title then (the page's own reason when disabled) | ${quote(config.sendTitleWithDraft)} |`,
      `| Send control title with an empty box (where \`canSend\` is false for its own reason) | ${quote(config.sendTitleEmpty)} |`,
      `| Prompt placeholder | ${quote(config.inputPlaceholder)} |`,
      `| \`localStorage["larpable.llm"]\` | ${config.storedSettings === null ? "_(nothing stored — the default provider is in force)_" : `\`${config.storedSettings}\``} |`,
      "",
      config.composerProblem === null && !config.sendDisabledWithDraft
        ? "**A turn can start.** No configuration problem was reported and the send control was enabled with the prompt in the box: the **Default** provider needs no key in the browser, because the dev server's `/api/openrouter` proxy adds the deployment's."
        : "**A turn could not start.** The page said so above; the prompt was never sent.",
      "",
    );
  }

  if (turn === null) {
    lines.push("## 4. What the panel did — not measured", "", "The turn was never attempted, so the panel was not observed under load.", "");
  } else {
    lines.push(
      "## 4. What the panel did when the turn ran",
      "",
      `Prompt sent: ${quote(PROMPT)}`,
      "",
      "| Observation | Result |",
      "| --- | --- |",
      `| The app POSTed a turn to the provider | ${turn.requestSent ? "yes" : "no"} |`,
      `| Tools in that request | ${turn.toolCount === null ? "_(no request captured)_" : String(turn.toolCount)} |`,
      `| \`spawn_subagent\` was among them | ${turn.requestSent ? (turn.hasSpawnSubagent ? "**yes**" : "**no**") : "_(no request)_"} |`,
      `| The system prompt mentions \`spawn_subagent\` | ${turn.systemPromptMentionsSpawn === null ? "_(no request)_" : turn.systemPromptMentionsSpawn ? "yes" : "**no**"} |`,
      `| The turn finished (not timed out at ${String(TURN_TIMEOUT_MS)} ms) | ${turn.timedOut ? "no" : "yes"} |`,
      `| Most subagent rows seen at once | ${String(turn.maxRows)} |`,
      `| Branches shown | ${turn.branches.length === 0 ? "_(none)_" : turn.branches.map((branch) => `\`${branch}\``).join(", ")} |`,
      `| Statuses when the turn ended | ${turn.finalStatuses.length === 0 ? "_(no rows)_" : JSON.stringify(turn.finalStatuses)} |`,
      "",
      "The panel's own states during the turn (`data-status` per row, then the body's text):",
      "",
      ...turn.panelStates.map(
        (state) =>
          [
            `- **at ${String(state.atMs)} ms** — rows: ${state.statuses.length === 0 ? "none" : JSON.stringify(state.statuses)}`,
            "",
            "  ```",
            `  ${state.text.replace(/\n/g, "\n  ")}`,
            "  ```",
            "",
          ].join("\n"),
      ),
      "The tool names the page actually sent, in order:",
      "",
      "```",
      turn.toolNames.length === 0 ? "(no request captured)" : turn.toolNames.join(", "),
      "```",
      "",
      "The chat transcript, verbatim:",
      "",
      "```",
      turn.transcript.trim().length === 0 ? "(empty)" : turn.transcript.trim(),
      "```",
      "",
      "### What each of the five observations asked for, and what it showed",
      "",
      "| Question | Answer |",
      "| --- | --- |",
      `| Did a task row appear? | ${turn.maxRows > 0 ? `**yes** (${String(turn.maxRows)})` : "**no**"} |`,
      `| Did it move through queued/running? | ${turn.panelStates.some((state) => state.statuses.some((status) => status === "running" || status === "queued")) ? "yes" : "**no**"} |`,
      `| Was a branch name shown? | ${turn.branches.length > 0 ? "**yes**" : "**no**"} |`,
      `| Did it reach completed? | ${turn.finalStatuses.includes("completed") ? "**yes**" : `**no** (final: ${turn.finalStatuses.length === 0 ? "no rows" : JSON.stringify(turn.finalStatuses)})`} |`,
      `| Did the run produce a file in its worktree? | ${worktrees !== null && /write-hello|hello/.test(worktrees) ? "**yes** — /workspace/.worktrees contains an entry (see §5)" : "**no evidence**"} |`,
      "",
    );
  }

  lines.push(
    "## 5. The guest's own state",
    "",
    guest.notes.length === 0 ? "_(not measured)_" : guest.notes.map((note) => `- ${note}`).join("\n"),
    "",
    `\`git --version\` printed: ${guest.gitVersion === null ? "_(no answer)_" : `\`${guest.gitVersion}\``}  `,
    `\`git -C /workspace log --oneline\` printed: ${guest.repoToplevel === null ? "_(no answer)_" : `\`${guest.repoToplevel}\``}  `,
    `The guest installed git itself during this run (its shell's command-not-found handler ran \`apt-get install git\`): ${guest.gitInstalledByGuest ? "yes" : "no"}`,
    "",
    "`ls -d /workspace/.worktrees/*/` after the turn (empty when the guest listed nothing):",
    "",
    "```",
    (worktrees ?? "(not listed)").trim(),
    "```",
    "",
  );

  if (patch === null) {
    const toolOffered = turn !== null && turn.requestSent && turn.hasSpawnSubagent;
    lines.push(
      "## 6. The next obstacle, measured separately",
      "",
      ...(toolOffered
        ? [
            "§4 shows the tool was offered, a task row appeared, and the task settled without reviewed work. That",
            "moves the investigation past the first wall and into the next two, both named in §8. The",
            "counterfactual report, `docs/evidence/prd09-agents-panel-counterfactual.md`, is still the record of",
            "the *first* obstacle — measured against the tree before this fix landed — and of what the panel does",
            "once the repository prerequisites are satisfied by hand. Read it for that, not as a claim about",
            "this tree.",
          ]
        : [
            "§4 shows the tool was never offered, which stops the investigation at the first wall. To find out what",
            "stands behind that wall — rather than guessing at it — the same script has a labelled counterfactual",
            "mode that patches one line, runs the same turn, and reverts the patch. Its findings are in",
            "`docs/evidence/prd09-agents-panel-counterfactual.md`.",
            "",
            "**That report is not the product's behaviour.** It is the code one edit away. It is written down",
            "because an obstacle nobody named is an obstacle somebody will rediscover, not because the feature",
            "does it.",
          ]),
      "",
    );
  }

  if (patch !== null) {
    lines.push(
      "## 6. Counterfactual: what the panel does when the model *is* offered the tool",
      "",
      "This section exists because §4 shows the tool was never offered. To find the *next* obstacle instead of",
      "stopping at the first, the run applied one line, reloaded, and ran the same turn.",
      "",
      "```diff",
      `- ${COERCION_ORIGINAL.trim()}`,
      `+ ${COERCION_PATCHED.trim()}`,
      "```",
      "",
      `Applied: ${patch.applied ? "yes" : "no"}; reverted afterwards: ${patch.reverted ? "yes" : "no"}. ${patch.detail}`,
      "",
      "**Everything in this section is a counterfactual.** It measures the code one edit away from the branch,",
      "not the code that ships. None of it may be reported as the product's behaviour.",
      "",
    );
  }

  lines.push(
    "## 7. What this proves, and what it does not",
    "",
    "**Proved by this run**",
    "",
    "- A real Linux guest booted in a real Chromium, and the app's own footer said so (quoted in §1).",
    "- The inspector's **Agents** tab exists in the running app, and the panel renders its own empty state.",
    "- Whether an agent turn could start, and the page's own words when it could or could not (§3).",
    "- Which tools the browser actually sent to the model, read from the request, and therefore whether",
    "  `spawn_subagent` was among them (§4).",
    "- What the panel displayed, from its own `data-status` attributes and text, while the turn ran (§4).",
    "",
    "**Not proved by this run**",
    "",
    "- Anything about a delegated task *reaching completed with a verified result*, unless §4's table says so.",
    "  An empty panel after a turn proves the panel did not lie; it proves nothing about whether a subagent",
    "  could run.",
    "- Concurrency, the §7 limit under real I/O, the dependency gate, cancellation propagating to children, or",
    "  §11's integration review: one prompt, one turn, at most one task.",
    "- The task tree across a page reload, or on a background turn.",
    "- Anything about the model's *judgement*: `openrouter/free` resolved to a different upstream model on each",
    "  call during these runs, and a model may decline to call a tool it was offered.",
    "- The counterfactual in §6 is not the product. It is the code one edit away, measured so the next obstacle",
    "  could be named rather than guessed.",
    "",
    failure === null ? "" : ["## The run failed", "", "```", failure, "```", ""].join("\n"),
    "## 8. The defects this run found, named",
    "",
    "The sections above are measurements. This one is a **code reading** that explains them, so a reader can",
    "act without re-deriving the cause. Each defect is stated with what the measurement showed and the line",
    "that produces it; none of it is a guess about behaviour, only about *where* the behaviour comes from.",
    "",
    ...defects(findings),
    "## Screenshots",
    "",
    // This document lives *in* `docs/evidence/`, so the image is a sibling: a bare filename. Prefixing it
    // with `evidence/` would point at `docs/evidence/evidence/`, a path that does not exist, and the images
    // would render as broken links only in the document a reader opens to check the claim.
    shots.length === 0 ? "_(none written)_" : shots.map((shot) => `![${shot}](${shot})`).join("\n\n"),
    "",
    "## Reproducing",
    "",
    "```sh",
    "# a worktree dev server (a plain `vite` in a worktree 403s unkernel.wasm and the guest never boots):",
    "node node_modules/vite/bin/vite.js --config vite.worktree.config.ts &",
    "node --experimental-strip-types scripts/prd09-agents-panel-acceptance.ts",
    "# the counterfactual in §6:",
    "LARPABLE_PRD09_COUNTERFACTUAL=1 node --experimental-strip-types scripts/prd09-agents-panel-acceptance.ts",
    "```",
    "",
  );
  return lines.join("\n");
}

async function main(): Promise<void> {
  mkdirSync(evidenceDir, { recursive: true });
  findings.session.chromium = findChromium();

  let browser: Browser | null = null;
  let patched = false;

  try {
    browser = await chromium.launch({ executablePath: findings.session.chromium, headless: true });
    findings.session.browser = `Chromium ${browser.version()}`;
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });

    // Capture the exact request the app makes, so "the tool was offered" is a measurement, not an inference.
    const requests: string[] = [];
    page.on("request", (request) => {
      if (!request.url().includes("/api/openrouter/chat/completions")) return;
      const body = request.postData();
      if (body !== null) requests.push(body);
    });

    const openAgentsTab = async (): Promise<void> => {
      if ((await page.locator("[data-testid=main-panes]").getAttribute("data-inspector-open")) !== "true") {
        await page.locator("[data-testid=inspector-toggle]").first().click({ timeout: 15_000 });
        await page.waitForTimeout(800);
      }
      await page.locator("[data-testid=inspector-tab-agents]").click();
      await page.locator("[data-testid=inspector-body-agents]").waitFor({ state: "visible", timeout: 15_000 });
    };

    // ---- 1. boot
    await page.goto(`${baseUrl}/?surface=workspace`, { waitUntil: "load" });
    const boot = await ensureBooted(page, {
      timeoutMs: BOOT_TIMEOUT_MS,
      log: (line) => console.log(`[acceptance] ${line}`),
    });
    findings.boot = { footer: boot.footer, path: boot.path, waitedMs: boot.waitedMs, afterReload: false };
    console.log(`[acceptance] guest ready: ${boot.footer}`);

    // ---- 2. the inspector, and the Agents tab
    await openAgentsTab();
    const tabFound = (await page.locator("[data-testid=inspector-tab-agents]").count()) === 1;
    if (!tabFound) throw new Error("the inspector has no Agents tab ([data-testid=inspector-tab-agents])");
    const emptyText = await text(page, "[data-testid=subagents-empty]");
    const panelText = (await text(page, "[data-testid=inspector-body-agents]")) ?? "";
    findings.panel = {
      tabFound,
      tabLabel: await text(page, "[data-testid=inspector-tab-agents]"),
      rendered: panelText.length > 0,
      emptyStateFound: emptyText !== null,
      text: panelText,
      emptyText,
      rows: (await rowStatuses(page)).length,
    };
    await page.locator("[data-testid=inspector-pane]").screenshot({ path: join(evidenceDir, "prd09-agents-panel-empty.png") });
    findings.shots.push("prd09-agents-panel-empty.png");
    console.log(`[acceptance] Agents tab ${JSON.stringify(findings.panel.tabLabel)}: ${JSON.stringify(panelText)}`);

    // ---- 3. can a turn start? Measured with the prompt typed, because `canSend` is also false for an
    // empty box and a disabled button over an empty box answers a different question.
    const send = page.locator("[data-testid=chat-send]");
    const storedSettings = await page.evaluate(() => window.localStorage.getItem("larpable.llm"));
    const composerProblem = await text(page, "[data-testid=chat-unavailable]");
    const sendTitleEmpty = await send.getAttribute("title");
    const inputPlaceholder = await page.locator("[data-testid=chat-input]").getAttribute("placeholder");
    await page.locator("[data-testid=chat-input]").fill(PROMPT);
    await page.waitForTimeout(400);
    findings.config = {
      composerProblem,
      sendDisabledWithDraft: await send.isDisabled(),
      sendTitleWithDraft: await send.getAttribute("title"),
      sendTitleEmpty,
      inputPlaceholder,
      storedSettings,
    };
    await page.locator("[data-testid=chat-input]").fill("");
    console.log(`[acceptance] composer: ${JSON.stringify(findings.config)}`);

    // ---- guest facts. `command -v` is a shell builtin, so asking it does NOT trigger the guest's
    // command-not-found handler; `git --version` would, and would install git as a side effect of measuring.
    const whichGit = await askGuest(page, "command -v git || echo PRD09_NOGIT", "PRD09_NOGIT", 45_000);
    findings.guest.gitVisible = whichGit.answered ? (printedLine(whichGit.seen, "PRD09_NOGIT") ?? "(printed nothing)") : null;
    findings.guest.notes.push(
      whichGit.answered
        ? `\`command -v git\` in the freshly booted guest printed: \`${findings.guest.gitVisible ?? "(nothing)"}\``
        : "`command -v git` did not answer within 45 s, so the guest's git state is unknown rather than absent.",
    );

    // ---- the counterfactual: one line, applied here and reverted in the finally block
    if (COUNTERFACTUAL) {
      const source = readFileSync(COERCION_FILE, "utf8");
      if (!source.includes(COERCION_ORIGINAL)) {
        // Since the one-line fix landed in the tree, there is nothing left for this experiment to patch:
        // the shipped code already behaves the way the counterfactual was constructed to show. Saying
        // "could not be run" without saying *why* would read as a broken harness.
        findings.patch = {
          applied: false,
          reverted: false,
          detail:
            coercionState() === "omits-when-unset"
              ? "The counterfactual was not applied because the tree already carries the fix: `src/ui/use-agent-chat.ts` no longer coerces an unset `subagents` to `null`, so the shipped run already has the tool offered. The pre-fix measurement is preserved at commit `d268965` of this branch."
              : "The line this experiment patches was not found in `src/ui/use-agent-chat.ts`, so the counterfactual could not be run.",
        };
        // Measure the guest anyway: this is now a run of the shipped code under the counterfactual's stricter
        // setup, which is exactly how defects 2 and 3 were re-measured after the fix.
        const version = await askGuest(page, "git --version 2>&1; echo PRD09_GIT_END", "PRD09_GIT_END", GIT_WAIT_MS);
        const gitLine = version.answered ? printedLine(version.seen, "git version") : null;
        const installEvidence = /Unpacking git\b|Setting up git\b|apt-get install/.test(version.seen);
        findings.guest.gitInstalledByGuest = gitLine !== null || installEvidence;
        findings.guest.gitVersion = gitLine;
        findings.guest.notes.push(
          gitLine !== null
            ? `\`git --version\` in the guest answered \`${gitLine}\`${installEvidence ? " — after the guest's own command-not-found handler ran `apt-get install` (19.1 MB over the proxy)" : ""}.`
            : installEvidence
              ? `\`git --version\` did not finish within ${Math.round(GIT_WAIT_MS / 1000)} s: the guest's command-not-found handler is mid-\`apt-get install\`, which is slower than the wait under load.`
              : version.answered
                ? "`git --version` answered nothing usable and no install was observed, so the guest's git state is unknown rather than absent."
                : `\`git --version\` did not answer within ${Math.round(GIT_WAIT_MS / 1000)} s, so the guest's git state is unknown rather than absent.`,
        );
        console.log(`[acceptance] counterfactual skipped: ${findings.patch.detail}`);
      } else {
        writeFileSync(COERCION_FILE, source.replace(COERCION_ORIGINAL, COERCION_PATCHED), "utf8");
        patched = true;
        findings.patch = { applied: true, reverted: false, detail: "Reverted in this script's `finally` block, whatever happened." };
        await sleep(5_000);
        await page.reload({ waitUntil: "load" });
        const reboot = await ensureBooted(page, { timeoutMs: BOOT_TIMEOUT_MS, log: () => undefined });
        findings.boot = { footer: reboot.footer, path: reboot.path, waitedMs: reboot.waitedMs, afterReload: true };
        console.log("[acceptance] counterfactual: patched, reloaded, guest ready again");

        // §8 cuts a worktree from a repository. The guest has no `git` binary in its image; its own shell
        // installs one on first use, which is reported as a fact rather than hidden as a setup step.
        const version = await askGuest(page, "git --version 2>&1; echo PRD09_GIT_END", "PRD09_GIT_END", GIT_WAIT_MS);
        const gitLine = version.answered ? printedLine(version.seen, "git version") : null;
        // Whether the guest *installed* git is a fact about the transcript, not about whether the command
        // finished in time. Under load the apt-get run can outlast the wait and the pty then dumps its
        // unpacking lines into the *next* read — an earlier version of this line then printed "did not
        // install git" directly above output showing `Unpacking git (1:2.47.3-0+deb13u1)`. That is a
        // contradiction inside one report, so the evidence decides, and a slow install is reported as
        // slow rather than as absent.
        const installEvidence = /Unpacking git\b|Setting up git\b|apt-get install/.test(version.seen);
        findings.guest.gitInstalledByGuest = gitLine !== null || installEvidence;
        findings.guest.gitVersion = gitLine;
        findings.guest.notes.push(
          !version.answered
            ? `\`git --version\` did not answer within ${Math.round(GIT_WAIT_MS / 1000)} s in counterfactual mode${installEvidence ? ", but its output shows the guest's apt-get installing git (the install had not finished)" : ""}.`
            : gitLine !== null
              ? `\`git --version\` in the guest answered \`${gitLine}\`${installEvidence ? " — after the guest's own command-not-found handler ran `apt-get install` (19.1 MB over the proxy)" : ""}.`
              : installEvidence
                ? `\`git --version\` did not finish within ${Math.round(GIT_WAIT_MS / 1000)} s: the guest's command-not-found handler is mid-\`apt-get install\`, which is slower than the wait under load.`
                : "`git --version` answered nothing usable and no install was observed, so the guest's git state is unknown rather than absent.",
        );

        if (findings.guest.gitInstalledByGuest) {
          /*
           * Every guest command here is SHORT, and its marker is inside the command line.
           *
           * Two measured reasons, both learned the hard way in this script:
           *
           * 1. `runInTerminal` presses Enter only once the pty echoed the whole line back. A line long enough
           *    to wrap across the terminal's width is echoed across several rows, and the check then never
           *    matches — the command is typed and never submitted. A 117-character `git -C /workspace -c
           *    user.email=… commit` did exactly this, and the report said "the repository could not be made",
           *    which was this script's fault and not the app's.
           * 2. The marker has to be *part of the typed line*, or the wait is for text nothing will print.
           *
           * The identity is configured globally, one short command at a time, so the commit line stays short.
           */
          const steps: { line: string; marker: string }[] = [
            { line: "git config --global user.email a@b.c && echo G1_OK", marker: "G1_OK" },
            { line: "git config --global user.name Agent && echo G2_OK", marker: "G2_OK" },
            { line: "cd /workspace && git init -q && echo G3_OK", marker: "G3_OK" },
            { line: "cd /workspace && git add -A && echo G4_OK", marker: "G4_OK" },
            { line: "cd /workspace && git commit -qm init && echo G5_OK", marker: "G5_OK" },
            { line: "git -C /workspace log --oneline | sed 's/^/G6_HEAD=/'", marker: "G6_HEAD=" },
          ];
          let repoReady = true;
          for (const step of steps) {
            const done = await askGuest(page, step.line, step.marker, 120_000);
            console.log(`[acceptance] repo setup ${JSON.stringify(step.line)} → ${String(done.answered)}`);
            if (step.marker === "G6_HEAD=") {
              // The label is this script's marker, not the guest's output: strip it before quoting.
              findings.guest.repoToplevel = done.answered ? (printedLine(done.seen, "G6_HEAD=")?.replace("G6_HEAD=", "") ?? null) : null;
            }
            if (!done.answered) {
              repoReady = false;
              findings.guest.notes.push(`Repository setup step did not answer: \`${step.line}\`.`);
              break;
            }
          }
          findings.guest.notes.push(
            `This script made \`/workspace\` a git repository before the turn, with one initial commit (a prerequisite §8 needs, and something the app itself never does): ${repoReady ? "**yes**" : "**no**"}.`,
          );
        }
        await openAgentsTab();
      }
    }

    // ---- 4. the turn
    if (findings.config === null || findings.config.sendDisabledWithDraft) {
      findings.guest.notes.push("The turn was not attempted: the send control was disabled with the prompt typed.");
    } else {
      await page.locator("[data-testid=chat-input]").fill(PROMPT);
      await page.waitForTimeout(200);
      await page.locator("[data-testid=chat-send]").click();

      const panelStates: PanelState[] = [];
      const startedAt = Date.now();
      let lastSignature = "";
      let timedOut = true;
      for (;;) {
        const elapsed = Date.now() - startedAt;
        const statuses = await rowStatuses(page);
        const titles = await rowTitles(page);
        const body = (await text(page, "[data-testid=inspector-body-agents]")) ?? "";
        const signature = `${statuses.join(",")}|${titles.join(",")}|${body}`;
        if (signature !== lastSignature) {
          lastSignature = signature;
          panelStates.push({ atMs: elapsed, statuses, titles, text: body });
          console.log(`[acceptance] t=${String(elapsed)} ms panel rows=${JSON.stringify(statuses)} ${JSON.stringify(body.slice(0, 240))}`);
        }
        const running = (await page.locator("[data-testid=chat-stop]").count()) > 0;
        if (!running && elapsed > 20_000) {
          timedOut = false;
          break;
        }
        if (elapsed > TURN_TIMEOUT_MS) break;
        await sleep(1_000);
      }
      await sleep(4_000);

      const finalStatuses = await rowStatuses(page);
      const finalPanelText = (await text(page, "[data-testid=inspector-body-agents]")) ?? "";
      if (panelStates[panelStates.length - 1]?.statuses.join(",") !== finalStatuses.join(",")) {
        panelStates.push({
          atMs: Date.now() - startedAt,
          statuses: finalStatuses,
          titles: await rowTitles(page),
          text: finalPanelText,
        });
      }

      let toolNames: string[] = [];
      let systemPromptMentionsSpawn: boolean | null = null;
      if (requests.length > 0) {
        try {
          const parsed = JSON.parse(requests[0]!) as {
            tools?: { function?: { name?: string } }[];
            messages?: { role?: string; content?: string }[];
          };
          toolNames = (parsed.tools ?? []).map((tool) => tool.function?.name ?? "(unnamed)");
          const system = (parsed.messages ?? []).find((message) => message.role === "system")?.content ?? "";
          systemPromptMentionsSpawn = system.includes("spawn_subagent");
        } catch {
          // A capture that cannot be parsed is reported as no capture, never as "no tools".
          toolNames = [];
        }
      }

      const branches: string[] = [];
      for (const branch of await page.locator("[data-testid=subagent-branch]").allInnerTexts()) {
        const trimmed = branch.trim();
        if (trimmed.length > 0) branches.push(trimmed);
      }

      findings.turn = {
        attempted: true,
        requestSent: requests.length > 0,
        toolCount: requests.length > 0 ? toolNames.length : null,
        toolNames,
        hasSpawnSubagent: toolNames.includes("spawn_subagent"),
        systemPromptMentionsSpawn,
        panelStates,
        branches,
        finalStatuses,
        finalPanelText,
        transcript: await page.locator("[data-testid=chat-transcript]").innerText().catch(() => ""),
        timedOut,
        maxRows: panelStates.reduce((max, state) => Math.max(max, state.statuses.length), 0),
      };

      const shot = COUNTERFACTUAL ? "prd09-agents-panel-counterfactual.png" : "prd09-agents-panel.png";
      await page.locator("[data-testid=inspector-pane]").screenshot({ path: join(evidenceDir, shot) });
      findings.shots.push(shot);

      // `ls -d` prints directory names only, and the guest prefixes each one (`WT=`), so the report can
      // quote the guest instead of parsing its prompt. A prefix is needed because this read returns the tail
      // of the whole transcript: without it, the repo-setup steps' own `G1_OK`…`G6_HEAD=` echoes appeared
      // under "the worktrees the guest listed", which is not what a reader should be shown.
      const listing = await askGuest(
        page,
        "ls -d /workspace/.worktrees/*/ 2>&1 | sed 's#/workspace/.worktrees/##;s#^#WT=#' ; echo PRD09_WT_END",
        "PRD09_WT_END",
        45_000,
      );
      if (listing.answered) {
        const lines = listing.seen
          .split(/[\r\n]/)
          // eslint-disable-next-line no-control-regex -- the terminal mirrors escape sequences into the DOM
          .map((line) => line.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trim())
          .filter((line) => /^WT=/.test(line))
          .map((line) => line.slice("WT=".length));
        findings.worktrees = lines.length === 0 ? "(the guest listed nothing)" : lines.slice(-8).join("\n");
      } else {
        findings.worktrees = "(no answer from the guest in 45 s)";
      }
    }
  } catch (error) {
    findings.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(`[acceptance] FAILED: ${String(findings.failure)}`);
  } finally {
    if (patched) {
      try {
        writeFileSync(COERCION_FILE, readFileSync(COERCION_FILE, "utf8").replace(COERCION_PATCHED, COERCION_ORIGINAL), "utf8");
        const nowReverted = readFileSync(COERCION_FILE, "utf8").includes(COERCION_ORIGINAL);
        if (findings.patch !== null) findings.patch.reverted = nowReverted;
        console.log(`[acceptance] counterfactual patch reverted: ${String(nowReverted)}`);
      } catch (error) {
        console.error(`[acceptance] COULD NOT REVERT THE PATCH: ${String(error)}`);
        findings.failure = `${findings.failure ?? ""}\nCOULD NOT REVERT src/ui/use-agent-chat.ts: ${String(error)}`;
      }
    }
    await browser?.close().catch(() => undefined);
  }

  // A run that never measured anything must not overwrite a run that did. Losing a good report to a
  // transient boot failure is worse than a stale file: the good one is the evidence, and this harness's
  // own fragility must not destroy it. A forced run (`LARPABLE_PRD09_FORCE=1`) still overwrites.
  // `findings.boot` is only assigned *after* `ensureBooted` returns, so `null` here means the run never
  // got a ready guest and measured nothing beyond the failure.
  const measuredNothing = findings.boot === null;
  const current = existsSync(reportPath) ? readFileSync(reportPath, "utf8") : null;
  const alreadyMeasured = current !== null && /The guest did not reach Ready/.test(current) === false;
  if (measuredNothing && alreadyMeasured && process.env.LARPABLE_PRD09_FORCE !== "1") {
    console.warn(
      `[acceptance] NOT writing ${reportPath}: this run measured nothing (the guest did not reach Ready), and the existing report is from a run that did. Set LARPABLE_PRD09_FORCE=1 to overwrite anyway.`,
    );
  } else {
    writeFileSync(reportPath, renderReport(), "utf8");
    console.log(`[acceptance] report: ${reportPath}`);
  }
  console.log(`[acceptance] shots: ${findings.shots.join(", ") || "(none)"}`);
  if (findings.failure !== null) process.exitCode = 1;
  else console.log("[acceptance] investigation complete");
}

await main();
