/**
 * A session: the thing a user talks to, which is one provider plus one guest plus one
 * conversation.
 *
 * `runAgentLoop` runs *a conversation turn*; it has no memory between calls and no opinion
 * about what the model should have been told. Everything a real session needs to add is
 * here, and each piece exists because of a specific way this product can lie to its user:
 *
 * - **The system prompt is built from the tools actually offered.** A prompt that lists a
 *   tool the session does not have teaches the model to call it (`src/agent/prompt.ts`), so
 *   the prompt and `toolsFor()` come from the same `ToolContext`.
 * - **The ports are decorated, not just passed.** `ensure_netlify_config` is the only thing
 *   that knows whether `netlify.toml` validated, and the model is the only thing that talks
 *   about it. The session records the result as it passes through, so the claims check at
 *   the end of the run is judging the reply against what the tool actually returned
 *   (`src/agent/claims.ts`).
 * - **Every run ends with that check.** `send()` returns `claims` alongside the loop's own
 *   result. The loop can only say *how* it stopped; only the session knows whether the
 *   reply's last paragraph is supported by the build history and the preview phase.
 *
 * What it deliberately is not: a React hook, or a singleton. The UI (goal #19) and the E2E
 * runs construct one of these each and drive it, so what a test asserts is what a user's
 * session runs.
 */

import type { ExecutionEnvironment } from "@/env/execution";
import type { BrowserPort, BuildPort, DeviceLocationPort, NetlifyPort, PreviewPort, SubagentPort, ToolContext, ToolOutputChunk } from "./tools/types";
import type { AgentTool } from "./tools/types";
import { toolsFor } from "./tools";
import { subagentTools } from "./tools/subagents";
import { environmentIntegrationProbe } from "./subagent-runner";
import { createSubagentHost, type HostEvent, type SubagentHost, type SubagentRunner } from "./subagent-host";
import { createLoopSubagentRunner, environmentGitPort } from "./subagent-runner";
import { environmentProvisionPort, type GitPort, type ProvisionPort } from "./worktree";
import type { RegistryTask } from "./task-registry";
import { ProcessRegistry } from "./tools/processes";
import { runAgentLoop, type AgentEvent, type AgentRunResult } from "./loop";
import type { PageLifecycle } from "./page-lifecycle";
import {
  buildEvidenceFrom,
  checkClaims,
  emptyEvidence,
  type ClaimCheck,
  type WorkflowEvidence,
} from "./claims";
import { buildSystemPrompt, type AgentMode, type PromptProjectState } from "./prompt";
import type {
  ChatMessage,
  ConversationMessage,
  LLMProvider,
} from "@/llm/types";

/**
 * How a session builds its subagent host (PRD 09 §4, §7, §8, §15).
 *
 * Separate from `agentSessionOptions.subagents` (the `SubagentPort`) on purpose, and the split is the
 * honest one: the port is *whether the tool is offered* — the UI's delegation switch decides that and passes
 * the result in — while this is *what runs the work*. A session that is given a port but no `delegation`
 * uses that port as-is; a session that is given `delegation` builds a host (and a real loop runner) for the
 * caller.  Both fields merge in one place: when `delegation` is present it wins, because a caller that
 * configured a runner meant it.
 */
export interface SubagentDelegationOptions {
  /** §7: the workspace-wide ceiling. Default 3, with the host's own enforced maximum of 12. */
  maxConcurrent?: number;
  /**
   * §8.1: git worktree isolation. Default: enabled, branching from `baseRef` off `workspaceRoot`.
   *
   * `null` keeps delegation and gives up isolation deliberately — the only correct use is a workspace with no
   * git repository, where §8's rule (a subagent never works in the shared tree) cannot be honoured at all;
   * the outcome then says so rather than pretending the run was isolated.
   */
  worktrees?:
    | {
        /** Where the repository is. Default: the session's root. */
        workspaceRoot?: string;
        /** The commit or ref to branch from. Default `HEAD`. */
        baseRef?: string;
        /** The git port. Default: `environmentGitPort(environment)`. */
        git?: GitPort;
        /**
         * §8.5: how dependency directories are linked into a new worktree.
         * Default: `environmentProvisionPort(environment)`.
         *
         * `null` means "do not share", which the subagent's outcome reports rather than hides.
         */
        provision?: ProvisionPort | null;
      }
    | null;
  /**
   * What runs each task. Default: `createLoopSubagentRunner` over this session's provider and environment —
   * a real `runAgentLoop` per task, in the task's worktree.
   *
   * Injected so a test can script a subagent's turns without a model, and so a Worker-based host (§6) could
   * be dropped in later without touching this file.
   */
  runner?: SubagentRunner;
  /** How long `spawn_subagent` waits before returning with tasks still running. Default: the tool's 120 s. */
  waitMs?: number;
  /** Forwarded from the host: start, progress, settle and refusal, so a caller can render them (§14). */
  onEvent?: (event: HostEvent) => void;
  /** The whole tree after every change (§14.1). */
  onChange?: (tree: readonly RegistryTask[]) => void;
  /**
   * Paths this project treats as shared and generated — lockfiles, codegen output, snapshots (§11).
   *
   * Supplied by the caller, not hard-coded: only the caller knows the project's conventions, and a module
   * that assumed `package-lock.json` would be silently wrong for a Bun project with a `bun.lock`. Omitted
   * means `review_integration` reports the overlapping-generated-file check as *not performed* rather than
   * as clean.
   */
  generatedPaths?: readonly string[];
}

export interface AgentSessionOptions {
  provider: LLMProvider;
  environment: ExecutionEnvironment;
  /** Guest-absolute project root. Defaults to the environment's workspace. */
  root?: string;
  build?: BuildPort | null;
  netlify?: NetlifyPort | null;
  preview?: PreviewPort | null;
  /** The page the agent may inspect (PRD 07 §9). Absent means the tool is not offered. */
  browser?: BrowserPort | null;
  /**
   * The device's location, over the browser's Geolocation API. Absent means `device_location` is not
   * offered at all.
   *
   * Optional rather than defaulted inside the session on purpose: whether a location request can
   * even be made is a property of the *caller's* environment (a page, a secure context, a user who
   * can be prompted), and a session that quietly assumed it could would offer the model a tool that
   * always answers "refused".
   */
  deviceLocation?: DeviceLocationPort | null;
  /**
   * Delegation to subagents (PRD 09 §4, §7). Explicit `null` turns delegation **off**: `spawn_subagent` is
   * not offered, whatever else is configured. That is the user's §15 switch, and it must be able to win over
   * a default.
   *
   * A caller that wants the session to *build* the host supplies `delegation` below. Supplying a port here
   * means the caller owns the host and the session will not build a second one.
   */
  subagents?: SubagentPort | null;
  /**
   * Build a subagent host for this session, with a real agent loop per task (PRD 09 §4, §8).
   *
   * **Default: off.** An omitted `delegation` is the same as `null`: no host is built, `spawn_subagent` and
   * `review_integration` are not offered, and the session behaves as it did before PRD 09. (This comment
   * previously claimed "default: on" — it was not, and a test asserting it failed, which is how the
   * discrepancy was found. The behaviour is unchanged and the comment now states it.)
   *
   * Why off and not on: building a host here means constructing a real `createLoopSubagentRunner` over the
   * guest, for every session including background turns and tests, whether or not the user wants delegation.
   * The §15 switch belongs to the caller that knows the user's preference — the app's `subagentDelegationFor`
   * — which returns a config when delegation is on and `null` when it is off, and that is the default that
   * matters: delegation is on for a user who has not turned it off (`DEFAULT_SUBAGENT_PREFERENCES`).
   *
   * The honest limit of delegation anyway: this cannot synchronously ask the guest whether the root is a git
   * repository, so in a workspace that is not one each delegated task fails at worktree allocation with git's
   * own message, which the parent reads and reports. That failure mode is deliberate — the alternative
   * (running the subagent in the shared tree) is the one thing §8 forbids — and it is visible rather than
   * silent. Pass `worktrees: null` to keep delegation without isolation where no repository can exist.
   */
  delegation?: SubagentDelegationOptions | null;
  /** Shared with the shell tools. Default: a registry owned by this session. */
  processes?: ProcessRegistry;
  /** Override the tool set. Default: `toolsFor(context)`, i.e. capability-gated. */
  tools?: readonly AgentTool[];
  /** What is already known about the project, for the prompt. */
  project?: PromptProjectState;
  /** Extra instructions appended to the system prompt (a saved preference, a workflow note). */
  instructions?: string;
  /** Strings that must never reach the model, a tool result or the transcript. */
  secrets?: readonly string[];
  /**
   * Tools that change from turn to turn — the connector tools (PRD 05 §10.1). Called at the start
   * of every `send` with the user's request, so the set reflects the permissions, connections and
   * per-conversation switches *as of that turn* and can be narrowed to what the request is about.
   * `instructions` becomes the prompt's connected-apps section. The fixed tools above are
   * unaffected and always win a name clash.
   */
  dynamicTools?: (turn: { prompt: string; reservedToolNames: ReadonlySet<string> }) => {
    tools: readonly AgentTool[];
    instructions: string;
  };
  maxIterations?: number;
  turnTimeoutMs?: number;
  toolTimeoutMs?: number;
  providerRetries?: number;
  maxErrorIterations?: number;
  /** Page visibility, so a request killed in the background resumes on return (`loop.ts`). */
  lifecycle?: PageLifecycle | null;
  now?: () => number;
  onEvent?: (event: AgentEvent) => void;
  onOutput?: (chunk: ToolOutputChunk) => void;
}

export interface SendOptions {
  /** Cancels this turn and the tool work under it. */
  signal?: AbortSignal;
  /**
   * PRD 06 §5.8. `plan` and `ask` run with read-only tools only — every tool whose definition is
   * not `readOnly` (writes, commands, builds, deploys, connector side effects) is removed from
   * the turn — and a prompt section that says so. Default `agent`.
   */
  mode?: AgentMode;
  /** Per-turn listener, in addition to the session's own. */
  onEvent?: (event: AgentEvent) => void;
}

export interface AgentSessionResult extends AgentRunResult {
  /** The system prompt this run was given. */
  prompt: string;
  /** What the reply claimed against what the tools showed. */
  claims: ClaimCheck;
  /** The evidence the check used, so a caller can display it. */
  evidence: WorkflowEvidence;
}

export interface AgentSession {
  /** The context the tools receive. The UI reads `environment.snapshot()` from it. */
  readonly context: ToolContext;
  readonly systemPrompt: string;
  readonly tools: readonly AgentTool[];
  /**
   * The subagent host this session built, or null (PRD 09 §14).
   *
   * Null when delegation came in as a caller-supplied port (that host is the caller's, not this session's)
   * and when delegation is off. Exposed so a UI can render `tree()`, `counts()` and `cancel()`; the host's
   * `onEvent`/`onChange` hooks are the push side of the same thing. `reset()` shuts it down (§13.2), which
   * cancels everything running; the host still schedules new tasks afterwards.
   */
  readonly subagents: SubagentHost | null;
  /** The conversation so far, without the system prompt. What a caller persists. */
  messages(): readonly ConversationMessage[];
  /** What the tools have shown about the project, as of now. */
  evidence(): WorkflowEvidence;
  /** Send a user turn. One at a time: a second concurrent call is a programming error. */
  send(prompt: string, options?: SendOptions): Promise<AgentSessionResult>;
  /** Forget the conversation, keeping the session, its ports and its guest. */
  reset(): void;
}

/**
 * Add the delegation tools to a set that lacks them, when the session built the port.
 *
 * A no-op in the two cases it must be one: no port (delegation off — the tools must not appear), and a set that
 * already has `spawn_subagent` (a caller that built its own list from a port of its own).
 *
 * `appendIfMissing` is what keeps a caller's filter authoritative. The app passes `selectedTools`-filtered
 * tools, and if it had deliberately removed `spawn_subagent` this would put it back — so the flag is set only
 * when the session itself created the host, which is exactly when the caller *could not* have included them.
 */
function withDelegationTools(
  tools: readonly AgentTool[],
  options: { port: SubagentPort | null; appendIfMissing: boolean },
): readonly AgentTool[] {
  if (options.port === null || !options.appendIfMissing) return tools;
  if (tools.some((tool) => tool.definition.name === "spawn_subagent")) return tools;
  return [...tools, ...subagentTools(options.port)];
}

export function createAgentSession(options: AgentSessionOptions): AgentSession {
  const root = options.root ?? options.environment.workspacePath;
  const processes = options.processes ?? new ProcessRegistry();

  /**
   * The subagent host, when this session is asked to provide one (PRD 09 §4, §7, §8).
   *
   * One per session, so §7's ceiling is the workspace's rather than each turn's. The runner is a real
   * `runAgentLoop` per task, in the task's worktree — the last link between PRD 09's libraries and the
   * product, and the thing `tests/agent-session.test.ts` drives end to end.
   *
   * `options.subagents` (a caller-supplied port) wins outright when `delegation` is absent: a caller that
   * built its own host owns that host, and wrapping it in another one would give the workspace two gates.
   */
  const delegation = options.delegation ?? null;
  const git = delegation?.worktrees?.git ?? environmentGitPort(options.environment);
  // §8.5, and the reason it is defaulted here rather than left to the caller: without it every subagent
  // worktree has no `node_modules`, so every subagent's test command fails and §8.6's "report tests executed"
  // is unsatisfiable. A default that is silently absent would make "delegation on" look like "delegation
  // works" while nothing could ever be verified.
  const provision =
    delegation?.worktrees?.provision === undefined
      ? environmentProvisionPort(options.environment)
      : delegation.worktrees.provision;
  const baseRef = delegation?.worktrees?.baseRef ?? "HEAD";
  const host: SubagentHost | null =
    delegation === null
      ? null
      : createSubagentHost({
          runner:
            delegation.runner ??
            createLoopSubagentRunner({
              provider: options.provider,
              environment: options.environment,
              root,
              git,
              baseRef,
              ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
            }),
          ...(delegation.maxConcurrent === undefined ? {} : { maxConcurrent: delegation.maxConcurrent }),
          // `null` is a caller deliberately giving up isolation (§8 cannot be honoured without a repository);
          // anything else gets one worktree per task, because a session that quietly skipped it is the bug
          // the whole PRD is about.
          worktrees:
            delegation.worktrees === null
              ? null
              : { workspaceRoot: delegation.worktrees?.workspaceRoot ?? root, baseRef, git, provision },
          ...(delegation.onEvent === undefined ? {} : { onEvent: delegation.onEvent }),
          ...(delegation.onChange === undefined ? {} : { onChange: delegation.onChange }),
        });
  /**
   * The port the tools and the prompt see.
   *
   * `options.subagents === null` is the user's §15 switch saying *off*, and it must win over a host this
   * session could build — so this is an explicit `=== null` test and not `??`, which would treat the switch
   * as "unset" and fall through to the host. That bug existed here for one mutation run: the test that
   * caught it passes `subagents: null` *with* a `delegation` config, which is exactly the app's shape when
   * the switch is off.
   */
  const builtPort: SubagentPort | null =
    host === null
      ? null
      : {
          host,
          ...(delegation?.waitMs === undefined ? {} : { waitMs: delegation.waitMs }),
          // §11: without a facts probe there is no `integration` port, so `review_integration` is never
          // built and the foreground agent merges subagent branches having checked nothing. The probe reads
          // the guest through the same `GitPort` the worktree allocator uses, so "where the work happened"
          // and "what git says about it" cannot disagree about which repository they mean.
          integration: environmentIntegrationProbe({
            git,
            parentRoot: root,
            host,
            // The commit a task's branch was cut from, resolved by the host at allocation time. Re-resolving
            // here would read a moved `HEAD` and report a base the work was never cut from.
            baseCommitOf: (taskId) => host.baseCommitOf(taskId),
            ...(delegation?.generatedPaths === undefined ? {} : { generatedPaths: delegation.generatedPaths }),
          }),
        };
  const subagentPort: SubagentPort | null = options.subagents === null ? null : (options.subagents ?? builtPort);

  /**
   * The Netlify port, wrapped so the session knows what the tool last returned.
   *
   * `ToolContext` is what the tools see, so the wrapper has to be *in* the context rather
   * than beside it; and the wrapper has to be transparent, because `ensureNetlifyConfig`
   * returns the whole plan and the tool reports it verbatim.
   */
  let netlifyResult: { ok: boolean; errors: string[] } | null = null;
  const netlifySource = options.netlify ?? null;
  const netlifyPort: NetlifyPort | null =
    netlifySource === null
      ? null
      : {
          ensure: async (ensureOptions) => {
            const result = await netlifySource.ensure(ensureOptions);
            netlifyResult = {
              ok: result.ok,
              errors: result.validation.issues
                .filter((issue) => issue.severity === "error")
                .map((issue) => issue.message),
            };
            return result;
          },
        };

  const context: ToolContext = {
    environment: options.environment,
    root,
    build: options.build ?? null,
    netlify: netlifyPort,
    preview: options.preview ?? null,
    browser: options.browser ?? null,
    deviceLocation: options.deviceLocation ?? null,
    subagents: subagentPort,
    processes,
    ...(options.onOutput === undefined ? {} : { onOutput: options.onOutput }),
  };

  /**
   * The tool set the loop is given.
   *
   * `tools` from the caller is the complete set *except* for delegation, and that exception is the one thing a
   * caller cannot express: the `spawn_subagent` family is built from a `SubagentPort`, and a port wraps a
   * host — which the session creates below, after this caller's list was computed. So when the session built
   * the host itself (`delegation`, not a caller-supplied port) and the caller's list has no delegation tools,
   * they are appended: leaving them out would be the "a tool nobody wired" bug this whole change is about, in
   * the one caller (the app) that passes an explicit list.
   *
   * What is *not* done: a caller that passes a port owns its tools. Its list is used verbatim, so its filter
   * (the app's `selectedTools`) still decides, and a subagent tool it deliberately omitted is not re-added.
   */
  const tools = withDelegationTools(options.tools ?? toolsFor(context), {
    port: subagentPort,
    // Only the port this session built can be missing from a caller's explicit list: a caller that supplied
    // its own port either built its own tools or asked for a set without them.
    appendIfMissing: subagentPort !== null && subagentPort === builtPort,
  });
  const promptOptions = {
    root,
    tools: tools.map((tool) => tool.definition),
    capabilities: {
      build: context.build !== null,
      netlify: context.netlify !== null,
      preview: context.preview !== null,
      browser: context.browser != null,
      deviceLocation: context.deviceLocation != null,
    },
    ...(options.project === undefined ? {} : { project: options.project }),
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
  };
  const systemPrompt = buildSystemPrompt(promptOptions);
  const fixedNames: ReadonlySet<string> = new Set(tools.map((tool) => tool.definition.name));

  /** This turn's tools and prompt: the fixed set plus whatever `dynamicTools` offers now. */
  function forTurn(prompt: string, mode: AgentMode = "agent"): { tools: readonly AgentTool[]; prompt: string } {
    const restrict = (set: readonly AgentTool[]) => (mode === "agent" ? set : set.filter((tool) => tool.definition.readOnly));
    const withMode = mode === "agent" ? {} : { mode };
    let dynamic: { tools: readonly AgentTool[]; instructions: string } = { tools: [], instructions: "" };
    if (options.dynamicTools !== undefined) {
      try {
        dynamic = options.dynamicTools({ prompt, reservedToolNames: fixedNames });
      } catch {
        // A broken connector layer must not take the agent down with it: run with the fixed tools.
        dynamic = { tools: [], instructions: "" };
      }
    }
    const extra = dynamic.tools.filter((tool) => !fixedNames.has(tool.definition.name));
    const connectors = dynamic.instructions.trim() === "" ? {} : { connectors: dynamic.instructions };
    const plain = mode === "agent" && connectors.connectors === undefined;
    return {
      tools: restrict([...tools, ...extra]),
      prompt: plain
        ? systemPrompt
        : buildSystemPrompt({
            ...promptOptions,
            // The prompt names exactly the fixed tools this turn can call (read-only in Plan/Ask).
            tools: restrict(tools).map((tool) => tool.definition),
            ...connectors,
            ...withMode,
          }),
    };
  }

  let history: ConversationMessage[] = [];
  let inFlight = false;

  function evidence(): WorkflowEvidence {
    const base = emptyEvidence();
    const preview = options.preview ?? null;
    const phase = preview === null ? null : preview.phase();
    return {
      build:
        options.build === null || options.build === undefined
          ? base.build
          : buildEvidenceFrom(options.build.history()),
      netlify:
        netlifyResult === null
          ? base.netlify
          : { attempted: true, ok: netlifyResult.ok, errors: netlifyResult.errors },
      preview:
        phase === null
          ? base.preview
          : {
              kind: phase.kind,
              buildId: phase.kind === "ready" ? phase.buildId : null,
            },
    };
  }

  return {
    context,
    systemPrompt,
    tools,
    subagents: host,

    messages() {
      return [...history];
    },

    evidence,

    async send(prompt: string, sendOptions: SendOptions = {}): Promise<AgentSessionResult> {
      if (inFlight) {
        throw new Error(
          "This session is already running a turn. Wait for it to finish: two turns at once would interleave tool calls on one guest.",
        );
      }
      inFlight = true;

      const turn = forTurn(prompt, sendOptions.mode);
      const user: ChatMessage = { role: "user", content: prompt };
      const system: ChatMessage = { role: "system", content: turn.prompt };
      const signal = sendOptions.signal;
      // The tools read the signal from the context, so the context has to carry the current
      // one. Cleared in `finally`: a stale signal would make the *next* turn abort at once.
      if (signal !== undefined) context.signal = signal;

      try {
        const result = await runAgentLoop({
          provider: options.provider,
          tools: turn.tools,
          context,
          messages: [system, ...history, user],
          ...(options.maxIterations === undefined ? {} : { maxIterations: options.maxIterations }),
          ...(options.turnTimeoutMs === undefined ? {} : { turnTimeoutMs: options.turnTimeoutMs }),
          ...(options.toolTimeoutMs === undefined ? {} : { toolTimeoutMs: options.toolTimeoutMs }),
          ...(options.providerRetries === undefined
            ? {}
            : { providerRetries: options.providerRetries }),
          ...(options.maxErrorIterations === undefined
            ? {}
            : { maxErrorIterations: options.maxErrorIterations }),
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.lifecycle === undefined ? {} : { lifecycle: options.lifecycle }),
          ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
          ...(signal === undefined ? {} : { signal }),
          onEvent: (event) => {
            options.onEvent?.(event);
            sendOptions.onEvent?.(event);
          },
        });

        // The system prompt is rebuilt on every run, so it is not part of the history: a
        // persisted transcript that carried it would pin an old prompt into the next turn.
        history = result.messages.filter((message) => message.role !== "system");

        const current = evidence();
        return {
          ...result,
          prompt: turn.prompt,
          evidence: current,
          claims: checkClaims(finalAssistantText(result), current),
        };
      } finally {
        inFlight = false;
        if (signal !== undefined) delete context.signal;
      }
    },

    reset() {
      history = [];
      netlifyResult = null;
      // §13.2: a teardown cancels every running task and waits (bounded) for it. Fired, not awaited:
      // `reset()` is synchronous by contract, and `shutdown()` aborts synchronously before returning its
      // promise, so nothing survives past this line that the host was going to cancel anyway.
      void host?.shutdown().catch(() => undefined);
    },
  };
}

/**
 * The assistant's last word.
 *
 * `AgentRunResult.text` accumulates every turn's text, including the "now let me install the
 * dependencies" that preceded a failure. The claims check is about what the user is left
 * with, so it reads the final assistant message with no tool calls — the reply — and falls
 * back to the accumulated text when a run ended before producing one.
 */
export function finalAssistantText(result: AgentRunResult): string {
  for (let index = result.messages.length - 1; index >= 0; index -= 1) {
    const message = result.messages[index];
    if (message?.role !== "assistant") continue;
    if ((message.toolCalls?.length ?? 0) > 0) continue;
    return message.content;
  }
  return result.text;
}
