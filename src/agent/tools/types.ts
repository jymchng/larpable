/**
 * What a tool is, and what it is allowed to touch (PRD §9.3).
 *
 * A tool is the only way the agent changes anything. The loop never runs a shell command
 * itself and never reads a file itself: it validates arguments and calls a tool. That
 * boundary is what makes the agent's behaviour auditable — every effect has a name, a
 * schema, and a result the model must read.
 *
 * Two deliberate restrictions:
 *
 * - **Tools cannot see the provider.** A tool receives an environment and ports, never an
 *   `LLMProvider`, so an API key cannot be reached from anything that writes into the
 *   guest. PRD §9.2 requires keys to stay outside the project and the guest; the shape of
 *   this context is half of how that is enforced (`tests/agent-tools.test.ts` asserts the
 *   other half).
 * - **Every result is text.** The model reads `content`; `data` exists for the UI and the
 *   tests. A tool cannot hand the model a live object it might then try to "edit".
 */

import type { ExecutionEnvironment, OutputChunk } from "@/env/execution";
import type { BuildAttemptNotice, BuildResult, InstallResult } from "@/build/manager";
import type { PreviewPhase } from "@/preview/controller";
import type { EnsureNetlifyConfigResult } from "@/netlify/flow";
import type { PackageManager } from "@/runtime/detect";
import type { ToolDefinition } from "@/llm/types";
import type { ProcessRegistry } from "./processes";

/** What a tool may ask of an install. Deliberately smaller than the manager's own options. */
export interface BuildInstallOptions {
  signal?: AbortSignal;
  /**
   * Let npm stand in when the guest has no `bun`.
   *
   * Tools leave this alone: `install_dependencies` is Bun or the guest's own error, because a
   * model told "Bun" must not read a log that quietly says npm.
   */
  fallbackToNpm?: boolean;
  /**
   * The command this attempt will run, named by the manager before it starts.
   *
   * Part of the port rather than a UI-only extra: the build controller is the *caller* that
   * publishes progress, and it reaches the manager only through this interface, so a hook that
   * cannot be passed here could not reach the pane at all.
   */
  onCommand?: (notice: BuildAttemptNotice) => void;
  /** The guest's output as it arrives, so a running build can say what it printed last. */
  onOutput?: (chunk: OutputChunk) => void;
}

/** What a tool may ask of a build. Same hooks as an install, for the same reason. */
export interface BuildBuildOptions {
  signal?: AbortSignal;
  onCommand?: (notice: BuildAttemptNotice) => void;
  onOutput?: (chunk: OutputChunk) => void;
}

/** The build manager, narrowed to what tools need. */
export interface BuildPort {
  /**
   * The package manager this machine installs with, after any measured fallback.
   *
   * `install_dependencies` reads it before running: when it is not `bun`, the tool refuses and
   * quotes {@link runtimeNote} rather than executing a package manager it did not name.
   */
  readonly packageManager: PackageManager;
  /** Why npm replaced Bun, in the guest's own words, or null while Bun is in use. */
  readonly runtimeNote: string | null;
  install(options?: BuildInstallOptions): Promise<InstallResult>;
  build(options?: BuildBuildOptions): Promise<BuildResult>;
  lastSuccessfulBuild(): BuildResult | null;
  history(): readonly BuildResult[];
}

/** The Netlify flow (`src/netlify/flow.ts`), narrowed to the write-and-validate step. */
export interface NetlifyPort {
  ensure(options?: { root?: string }): Promise<EnsureNetlifyConfigResult>;
}

/** The preview controller, narrowed to what the agent can ask of it. */
export interface PreviewPort {
  refresh(buildId?: string): Promise<PreviewPhase>;
  url(): string | null;
  phase(): PreviewPhase;
}

/**
 * What the agent can learn about the page the user is looking at (PRD 07 §9).
 *
 * Deliberately read-only, and deliberately one method. §9.1's surface (click, type, navigate,
 * screenshot, console, network) all *change* the page or need instrumentation that does not
 * exist yet, and §9.3 forbids surprising the user by taking over a tab they are using. A
 * snapshot answers the question the agent actually has after a build — "did the thing I wrote
 * render?" — without touching anything, so it can be offered before the arbitration that the
 * mutating tools will need.
 *
 * The port exists for the same reason `PreviewPort` does: the tool layer may not import the
 * UI's object graph. The app implements this over the preview frame it already holds.
 */
export interface BrowserPort {
  /**
   * The page currently shown, as data. `null` when no page is showing (no preview published,
   * or the pane is closed) — which the tool reports as "nothing to look at" rather than as an
   * empty page, because those are different facts.
   */
  snapshot(options?: { signal?: AbortSignal | undefined }): Promise<BrowserSnapshot | null>;
  /**
   * Click, type or navigate — the mutating half of PRD 07 §9.1.
   *
   * Every method reports an outcome rather than throwing, because each one is turned straight into
   * a sentence for the model and a stack trace is not that sentence.
   *
   * `refusal` is retained in the result type but **nothing sets it any more**: the agent has full control of
   * the preview (2026-12-05), so there is no arbitration to refuse an action. It is left optional rather than
   * deleted so callers that already branch on it keep compiling; the branches are unreachable, and a future
   * real refusal (say, a page that blocks scripting) has somewhere to go.
   */
  click(target: BrowserActionTarget, options?: { signal?: AbortSignal | undefined }): Promise<BrowserActionResult>;
  type(target: BrowserActionTarget, text: string, options?: { signal?: AbortSignal | undefined }): Promise<BrowserActionResult>;
  navigate(path: string, options?: { signal?: AbortSignal | undefined }): Promise<BrowserActionResult>;
  /**
   * Send one key to whatever the page has focused (PRD 07 §9.1 `press(key)`).
   *
   * The limit is in the result: a synthetic key event does not perform the platform's default
   * action, so this drives a page whose behaviour is in its own handlers and cannot drive one that
   * relies on the browser to move focus or submit a form.
   */
  press(key: string, options?: { signal?: AbortSignal | undefined }): Promise<BrowserActionResult>;
  /**
   * The page's console history (PRD 07 §18.5 "read console errors").
   *
   * History, not state: a `console.error` that fired while the app mounted left no DOM trace, so it
   * cannot be read from the document the way a snapshot is. The page reports as it happens and this
   * returns what was kept. Already redacted and fenced by the time it reaches here.
   */
  consoleLog(options?: { signal?: AbortSignal | undefined }): Promise<BrowserCaptureReport>;
  /** The page's request history (§18.5 "detect failed requests"). Same rules as `consoleLog`. */
  networkLog(options?: { signal?: AbortSignal | undefined }): Promise<BrowserCaptureReport>;
}

/**
 * A capture answer, already formatted for the model.
 *
 * `available` is separate from the text because "nobody is watching this page" and "the page did
 * nothing" are different facts, and reporting the first as the second is how a tool teaches a model
 * to trust a blank answer.
 */
export interface BrowserCaptureReport {
  available: boolean;
  /** Fenced, bounded, already redacted. Empty when unavailable. */
  text: string;
  /** The counts a transcript line wants, present even when unavailable (all zero). */
  counts: { console: number; errors: number; requests: number; failed: number };
}

/** What to act on: a CSS selector, or a role and/or accessible name, as a snapshot describes it. */
export interface BrowserActionTarget {
  selector?: string | undefined;
  role?: string | undefined;
  name?: string | undefined;
}

export interface BrowserActionResult {
  ok: boolean;
  /** What happened, or why nothing did. Always present. */
  detail: string;
  /** Set when §9.3 arbitration refused the action; `ok` is then false. */
  refusal?: { code: string; message: string } | undefined;
  /** The page after the action, when one could be read — so a tool need not snapshot separately. */
  url?: string | undefined;
}

/** The page's own description of itself. Everything here is read, never written. */
export interface BrowserSnapshot {
  /** The document's URL as the browser reports it. */
  url: string;
  title: string;
  /** Heading and landmark outline, already bounded by the extractor. */
  outline: string;
  /** How many interactive controls the outline summarised. */
  controls: number;
  /** The frame's inner size, so a layout complaint can be reproduced. */
  viewport: { width: number; height: number };
}

export interface ToolOutputChunk {
  toolCallId: string;
  stream: "stdout" | "stderr";
  text: string;
}

/** What delegation needs from a context (PRD 09 §4). Implemented by the subagent host. */
export interface SubagentPort {
  /** The host the foreground agent submits to. One per session, so §7's limit is workspace-wide. */
  host: import("@/agent/subagent-host").SubagentHost;
  /** How long `spawn_subagent` waits before returning with tasks still running. */
  waitMs?: number;
  /**
   * How the integration review reads git facts (§11). Absent means `review_integration` is not offered,
   * because a review that cannot read the repository could only guess.
   */
  integration?: import("@/agent/tools/integration").IntegrationFactsProbe;
}

/**
 * The device's own position, as this app is willing to report it (user goal: the agent can ask for
 * the device's location, which the browser surfaces as a permission prompt).
 *
 * The shape is a discriminated result rather than a nullable coordinate pair because the *reason*
 * there is no position is the only actionable thing: "the user said no" and "the machine has no
 * location service" call for opposite next steps from the model, and `null` would erase that.
 */
export type DeviceFix =
  | {
      ok: true;
      latitude: number;
      longitude: number;
      /** Metres, rounded. `null` when the device did not report it — not 0, which would mean "exact". */
      accuracyMetres: number | null;
      /** `coarse` means the coordinates have been snapped; see the tool's module comment. */
      precision: "coarse" | "exact";
      /** When the device took the reading, or null if it did not say. */
      timestamp: number | null;
    }
  | {
      ok: false;
      /**
       * `denied` is the user's decision (final for the turn); `timeout` is the one worth one retry;
       * `unavailable`/`unsupported`/`not-permitted-here` cannot be fixed by trying again;
       * `refused` means this run has no capability at all, so the user was never asked.
       */
      reason:
        | "denied"
        | "unavailable"
        | "timeout"
        | "unsupported"
        | "refused"
        | "not-permitted-here"
        | "caller-aborted";
    };

/**
 * Where the device is, over the browser's Geolocation API.
 *
 * A port so the tool can be tested without a browser, exactly like `BrowserPort`: the tool owns the
 * judgement (what to say, how much to round) and the adapter owns `navigator.geolocation`.
 */
export interface DeviceLocationPort {
  /**
   * Ask for one position. The implementation is responsible for surfacing the browser's own
   * permission prompt — this call *is* the request, there is no separate grant step, because the
   * Geolocation API has none.
   */
  currentPosition(options: {
    precision: "coarse" | "exact";
    timeoutMs: number;
    signal?: AbortSignal | undefined;
  }): Promise<DeviceFix>;
}

export interface ToolContext {
  environment: ExecutionEnvironment;
  /** Guest-absolute project root, e.g. `/workspace`. */
  root: string;
  build: BuildPort | null;
  netlify: NetlifyPort | null;
  preview: PreviewPort | null;
  /**
   * The page the agent may inspect (PRD 07 §9).
   *
   * Optional, unlike the other ports: a context built by a caller that has no frame (a test, a
   * background turn) simply has no browser, and "absent" and "null" both mean the same thing to
   * a tool — do not offer `browser_snapshot` at all.
   */
  browser?: BrowserPort | null;
  /** Commands started by this run, including ones still running in the background. */
  processes: ProcessRegistry;
  /** Streams a command's output to the caller while it runs. */
  onOutput?: (chunk: ToolOutputChunk) => void;
  /**
   * Delegation to subagents (PRD 09 §4). Absent means `spawn_subagent` is not offered at all.
   *
   * Optional for the same reason as `browser`: a context built without a host (a test, a
   * session that has delegation switched off in Settings §15) must not be told it can delegate.
   * Typed as an interface here rather than importing the tool module, so the tool and the
   * context do not import each other.
   */
  subagents?: SubagentPort | null;
  /**
   * The device's location, via the browser's Geolocation API. Absent means `device_location` is not
   * offered at all — a background turn or a test has no user to prompt, and a permission dialog
   * that cannot appear must not be advertised.
   */
  deviceLocation?: DeviceLocationPort | null;
  /** Cancels long-running tools. Every tool must honour it. */
  signal?: AbortSignal;
  /** Id of the call this invocation belongs to, so streamed output can be attributed. */
  toolCallId?: string;
}

export interface ToolResult {
  ok: boolean;
  /** Plain text for the model. Bounded: a 5 MB file cannot be pasted into a prompt. */
  content: string;
  /** Structured detail for the UI and tests. Never sent to the model. */
  data?: unknown;
}

export interface AgentTool {
  readonly definition: ToolDefinition;
  run(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}

/** Construct a tool, keeping the definition and the implementation together. */
export function defineTool(
  definition: ToolDefinition,
  run: (args: Record<string, unknown>, context: ToolContext) => Promise<ToolResult>,
): AgentTool {
  return { definition, run };
}

export function success(content: string, data?: unknown): ToolResult {
  return data === undefined ? { ok: true, content } : { ok: true, content, data };
}

export function failure(content: string, data?: unknown): ToolResult {
  return data === undefined ? { ok: false, content } : { ok: false, content, data };
}

/** How much of a command's or file's text a tool result may carry. */
export const TOOL_TEXT_LIMIT = 24_000;

/**
 * Cut text to `limit` characters, keeping the *tail*.
 *
 * Build logs put the error last, so the tail is the part worth keeping. Truncation is
 * always announced: a model that reads a silently shortened log will "fix" a problem that
 * was never in it.
 */
export function clampText(text: string, limit = TOOL_TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  return `…[${String(text.length - limit)} characters cut]…\n${text.slice(text.length - limit)}`;
}
