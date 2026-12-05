/**
 * The chat, wired to one agent session and one guest.
 *
 * This is the seam between `src/agent/session.ts` (which owns the provider, the tools and the
 * conversation) and `src/ui/chat-controller.ts` (which owns the transcript). Both are already
 * testable on their own; what this hook adds is *lifetime*, and that is the part with the bug
 * surface:
 *
 * - **One session per (guest, provider, model, key).** Changing any of them would otherwise
 *   keep talking to the old API with the old key, or to a guest that no longer exists.
 * - **No session before the machine is ready.** Creating one against a stopped kernel produces
 *   tools that fail in their own words, which reads as the agent's fault rather than the
 *   machine's; the hook refuses instead and the panel prints the reason.
 * - **The key travels as a secret.** `secrets` is what `session.send` redacts out of every
 *   tool result and out of the transcript, so a key in an error message cannot reach the
 *   screen, the guest or the persisted conversation.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ExecutionEnvironment } from "@/env/execution";
import type { AgentSession, SubagentDelegationOptions } from "@/agent/session";
import type { SubagentActivityRecord, SubagentHost } from "@/agent/subagent-host";
import type { RegistryTask } from "@/agent/task-registry";
import { diffCommand, parseUnifiedDiff } from "@/ui/subagent-diff";
import type { SubagentDiffView } from "@/ui/subagent-view";
import { createAgentSession } from "@/agent/session";
import { startBackgroundTurn } from "@/agent/background";
import { browserPageLifecycle } from "@/agent/page-lifecycle";
import { toolsFor } from "@/agent/tools";
import { chatProblem } from "@/ui/availability";
import { settingsProblem } from "@/llm/settings";
import { useMachineStatus } from "@/ui/use-environment-status";
import type { BrowserPort, DeviceLocationPort, BuildPort, NetlifyPort, PreviewPort, SubagentPort } from "@/agent/tools/types";
import { describeFindings } from "@/agent/claims";
import { ProcessRegistry } from "@/agent/tools/processes";
import { createProvider, type LlmSettings } from "@/llm/settings";
import { executeComposerCommand } from "@/ui/composer-command";
import { createChatController, type ChatController } from "@/ui/chat-controller";
import type { ChatState } from "@/ui/chat";
import { initialChat } from "@/ui/chat";
import type { ConnectorPlatform } from "@/connectors/core/manager";
import type { ChatQueueState, ChatSubmission } from "@/ui/chat-controller";
import type { AgentEvent } from "@/agent/loop";
import type { ComposerSubmission, QueuedMessage } from "@/composer/types";
import { connectorMentionCatalog } from "@/composer/connector-mentions";
import type { ConnectorsSnapshot } from "@/connectors/core/service";
import { describeLimitations, resolveSubmission, type MentionResolutionContext } from "@/composer/context";
import type { WorkspaceService } from "@/workspace/types";

export interface UseAgentChatOptions {
  environment: ExecutionEnvironment | null;
  settings: LlmSettings;
  build?: BuildPort | null;
  netlify?: NetlifyPort | null;
  preview?: PreviewPort | null;
  /** The page the agent may inspect (PRD 07 §9.1). Absent means the tool is not offered. */
  browser?: BrowserPort | null;
  /**
   * The device's own position, for `device_location`. Absent means the tool is not offered — see
   * `ToolContext.deviceLocation` for why that is a caller decision and not a session default.
   */
  deviceLocation?: DeviceLocationPort | null;
  /**
   * Delegation to subagents (PRD 09 §4, §7). Absent or null means `spawn_subagent` is not
   * offered at all — `subagentPortFor` in `delegation.ts` is what decides, from the user's
   * Settings switch and whether a host exists.
   */
  subagents?: SubagentPort | null;
  /**
   * Let the session build the subagent host and run a real agent loop per task (PRD 09 §4, §8).
   *
   * `src/ui/delegation.ts`'s `subagentDelegationFor` is what derives this from the §15 switch; the app passes
   * `null` there when delegation is off, which also means `spawn_subagent` is not offered.
   */
  delegation?: SubagentDelegationOptions | null;
  /** Guest-absolute project root. Defaults to the environment's workspace. */
  root?: string;
  selectedTools?: readonly string[];
  /**
   * The connector platform (PRD 05 §10). Its tools are computed per turn, for this conversation
   * (`sessionId`), from the permissions and connections as they are at that moment — so a tool
   * the user disables disappears from the next request without restarting the conversation.
   */
  connectors?: ConnectorPlatform | null;
  /** The conversation the connector selections and approvals belong to. Default `default`. */
  sessionId?: string;
  /**
   * The workspace service (PRD 06 §8): attachments are resolved against it when a turn starts,
   * and the agent's file changes are reported to it so the Explorer can attribute them.
   */
  workspace?: WorkspaceService | null;
}

export interface AgentChatControl {
  state: ChatState;
  send: (text: string) => void;
  /**
   * PRD 06 §5.9–5.10: run a Composer submission now, or queue it behind the running turn.
   * Returns false when nothing was accepted (blocked, or blank), so the Composer keeps the draft.
   */
  submit: (submission: ComposerSubmission) => boolean;
  queue: readonly QueuedMessage[];
  queuePaused: boolean;
  editQueued: (id: string, submission: ComposerSubmission) => void;
  removeQueued: (id: string) => void;
  moveQueued: (id: string, delta: -1 | 1) => void;
  clearQueue: () => void;
  resumeQueue: () => void;
  stop: () => void;
  reset: () => void;
  /**
   * The agent's record of commands (PRD 08 §6), so the process manager can list them.
   *
   * The same registry the tools run against, not a copy: a process the agent started is in
   * `list()` the moment it starts, and Stop goes through `terminate` on this instance.
   */
  processes: ProcessRegistry;
  /** Why the prompt is unusable right now, or null. Rendered next to the box. */
  /**
   * The *configuration* gap: a missing key, a model that is not set. Printed in the composer,
   * because nothing else says it and nothing happened that a toast could announce.
   *
   * The machine's own state is deliberately not in here any more (user request: "DO NOT
   * DUPLICATE: YOU ALREADY HAVE A TOAST"): "The Linux machine is booting, so the agent has no
   * filesystem to work in yet." was printed under the prompt *and* announced as a blue toast at
   * the top of the same window. `blocked` and `blockedReason` below carry that half without
   * laying it out.
   */
  problem: string | null;
  /** True when a turn cannot be sent at all, whatever the draft says. */
  blocked: boolean;
  /** The whole reason, machine included — for the send button's tooltip, never for the layout. */
  blockedReason: string | null;
  availableTools: readonly { name: string; description: string }[];
  /**
   * The subagent host this session built, or null when delegation is off (PRD 09 §14).
   *
   * The pane needs the same object the tools submit to — not a copy and not a second host. It is read from
   * the session on every render rather than stored in state, because the session is created lazily on the
   * first turn: a state copy taken at mount would be the null from before any session existed, and the panel
   * would stay empty for the life of the page.
   */
  subagents: SubagentHost | null;
  /** The tasks the host holds, or an empty list. Re-read on `subagentVersion` below. */
  subagentTree: readonly RegistryTask[];
  /** Task id -> branch and worktree path (§14.2), from the host — the only thing that knows the pairing. */
  subagentWorktrees: ReadonlyMap<string, { branch: string; path: string }>;
  /** Active and queued counts against the limit (§7, §14.1). */
  subagentCounts: { running: number; queued: number; max: number };
  /** Every event each subagent reported (§14.2, §14.3), from the host — nothing else sees them. */
  subagentActivity: ReadonlyMap<string, SubagentActivityRecord>;
  /**
   * §14.5 "inspect diffs": a parsed diff per task, or a stated reason it could not be read.
   *
   * Fetched on demand by `requestSubagentDiff`, not on every render: reading a diff is a guest command with a
   * byte bound, and a pane that ran one per task per event would make the inspector the heaviest thing in the
   * app. A task with no entry here has *not been fetched*, which is why the panel renders nothing rather than
   * "no changes".
   */
  subagentDiffs: ReadonlyMap<string, SubagentDiffView>;
  /**
   * Ask for one task's diff (§14.5). Resolves when the map above has been updated.
   *
   * The result is reported rather than thrown: a git failure is a value here for the same reason it is in the
   * runner (§10) — the panel needs to *show* the reason, and an exception would become a console message the
   * reviewer never sees.
   */
  requestSubagentDiff: (taskId: string) => void;
}

export function useAgentChat(options: UseAgentChatOptions): AgentChatControl {
  const { environment, settings, build, netlify, preview, browser, deviceLocation, subagents, delegation, root, selectedTools } = options;
  const workspaceRef = useRef<WorkspaceService | null>(null);
  workspaceRef.current = options.workspace ?? null;
  const connectorsRef = useRef<{ platform: ConnectorPlatform | null; sessionId: string }>({ platform: null, sessionId: "default" });
  connectorsRef.current = { platform: options.connectors ?? null, sessionId: options.sessionId ?? "default" };
  // One registry for the whole conversation. It used to be built inline in both `useMemo`s
  // below, which meant every re-render produced a *new* registry and therefore forgot every
  // command the previous render had started — so `get_process_output` could not see a process
  // it had been told about one render earlier. A ref keeps it stable across renders while
  // still giving the process manager (PRD 08 §6) something to list.
  const processesRef = useRef<ProcessRegistry | null>(null);
  processesRef.current ??= new ProcessRegistry();
  const processes = processesRef.current;

  const availableTools = useMemo(() => {
    if (environment === null) return [];
    return toolsFor({ environment, root: root ?? environment.workspacePath, build: build ?? null, netlify: netlify ?? null, preview: preview ?? null, browser: browser ?? null, deviceLocation: deviceLocation ?? null, subagents: subagents ?? null, processes })
      .map((tool) => ({ name: tool.definition.name, description: tool.definition.description }));
  }, [environment, root, build, netlify, preview, browser, deviceLocation, subagents, processes]);
  const allowedNames = new Set(availableTools.map((tool) => tool.name));
  const selectedNames = selectedTools === undefined ? allowedNames : new Set(selectedTools.filter((name) => allowedNames.has(name)));
  const effectiveTools = useMemo(() => {
    if (environment === null) return [];
    const candidates = toolsFor({ environment, root: root ?? environment.workspacePath, build: build ?? null, netlify: netlify ?? null, preview: preview ?? null, browser: browser ?? null, deviceLocation: deviceLocation ?? null, subagents: subagents ?? null, processes });
    return candidates.filter((tool) => selectedNames.has(tool.definition.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `selectedNames` derives from `availableTools` and `selectedTools`, both listed.
  }, [environment, root, build, netlify, preview, browser, deviceLocation, subagents, selectedTools, processes]);

  const [state, setState] = useState<ChatState>(initialChat());
  const sessionRef = useRef<AgentSession | null>(null);
  const controllerRef = useRef<ChatController | null>(null);

  // The session reads the *current* options; the ref is what `send` sees, so a re-render with
  // new ports does not force a new conversation.
  const optionsRef = useRef({ environment, settings, build, netlify, preview, browser, deviceLocation, subagents, delegation, root, tools: effectiveTools });
  optionsRef.current = { environment, settings, build, netlify, preview, browser, deviceLocation, subagents, delegation, root, tools: effectiveTools };

  // The status is subscribed state, not a call made during render: a memo over the
  // environment object would freeze the "not available yet" sentence at boot time — measured
  // in the browser run, where the prompt stayed disabled after the guest reported Ready.
  const machine = useMachineStatus(environment);
  const blockedReason = useMemo(() => chatProblem(machine, settings), [machine, settings]);
  // Only the settings half is rendered: the machine half is a toast (see `notifications.ts`).
  const problem = useMemo(() => settingsProblem(settings), [settings]);

  const controller = useMemo(() => {
    return createChatController({
      // A Web Lock while a turn runs (so a backgrounded tab is not frozen mid-turn) and a
      // "Done" title marker when it finishes while the page is hidden.
      background: () => startBackgroundTurn(),
      sendTurn: async ({ prompt, submission, signal, onEvent, notice }) => {
        const current = optionsRef.current;
        const machine = current.environment;
        if (machine === null) {
          throw new Error("There is no Linux machine to run this turn against.");
        }
        const composed = isComposerSubmission(submission.payload) ? submission.payload : null;
        let agentPrompt = await executeComposerCommand(prompt, machine, signal, current.root ?? machine.workspacePath);
        if (agentPrompt === null) {
          if (composed === null) {
            agentPrompt = prompt;
          } else {
            // Resolved now, at the start of the turn, so a queued message sends the latest files —
            // and the latest answer to "can the connector it names be used?".
            const { platform, sessionId } = connectorsRef.current;
            const resolved = await resolveSubmission(
              workspaceRef.current,
              { ...composed, text: prompt },
              undefined,
              signal,
              workspaceMentions(platform, sessionId),
            );
            const limits = describeLimitations(resolved);
            if (limits !== null) notice?.("warn", limits);
            agentPrompt = resolved.prompt;
          }
        }
        const workspace = workspaceRef.current;
        const forward = (event: AgentEvent) => {
          onEvent(event);
          if (workspace !== null) attributeAgentChange(workspace, event);
        };
        if (sessionRef.current === null) {
          sessionRef.current = createAgentSession({
            provider: createProvider(current.settings),
            environment: machine,
            ...(current.root === undefined ? {} : { root: current.root }),
            build: current.build ?? null,
            netlify: current.netlify ?? null,
            preview: current.preview ?? null,
            browser: current.browser ?? null,
            deviceLocation: current.deviceLocation ?? null,
            // `?? null` here would be a bug, and was one: `null` is the §15 "delegation off" switch
            // (`session.ts` tests `options.subagents === null` explicitly so the user's switch can win over a
            // built host), so coercing an *absent* port to `null` turned delegation off for every caller that
            // did not supply a port — which is all of them. The app therefore never offered `spawn_subagent`
            // at all, and nothing showed it: an absent tool looks the same as a tool the model declined to use.
            // Measured in a real browser: 28 tools with `spawn_subagent` once this stopped coercing.
            ...(current.subagents === undefined ? {} : { subagents: current.subagents }),
            delegation: current.delegation ?? null,
            tools: current.tools,
            secrets: current.settings.apiKey.trim().length > 0 ? [current.settings.apiKey] : [],
            // A request that dies while the person is in another app resumes when they return.
            lifecycle: browserPageLifecycle(),
            // Read through the ref at each turn: the platform and the conversation id may change
            // without the session being rebuilt, and the tools must follow them.
            dynamicTools: ({ prompt: turnPrompt, reservedToolNames }) => {
              const { platform, sessionId } = connectorsRef.current;
              if (platform === null) return { tools: [], instructions: "" };
              return platform.agentTools({ sessionId, prompt: turnPrompt, reservedToolNames });
            },
          });
        }
        const session = sessionRef.current;
        const mode = composed?.mode ?? "agent";
        const result = await session.send(agentPrompt, { signal, onEvent: forward, ...(mode === "agent" ? {} : { mode }) });
        // Shell commands and builds change files the tools cannot name: reconcile once per turn.
        if (workspace !== null) void workspace.reconcile().catch(() => undefined);
        return {
          stop: result.stop,
          reason: result.reason,
          claim: { ok: result.claims.ok, summary: describeFindings(result.claims).join(" ") },
        };
      },
    });
  }, []);

  const [queueState, setQueueState] = useState<ChatQueueState>({ items: [], paused: false });

  /**
   * A counter bumped on every change the subagent host reports (PRD 09 §14).
   *
   * The host owns the tree, but it is not React state: it is created inside the session and mutated by task
   * lifecycles. Subscribing here, rather than polling `host.tree()` during render, is what makes the pane
   * live — the same mistake `App.tsx` records for the console panel, where reading a mutable buffer during
   * render froze it at its first value.
   */
  const [subagentVersion, setSubagentVersion] = useState(0);
  // Named `host`, not `subagents`: `subagents` is the *port* this hook was given, and shadowing it here would
  // make the pane render the port rather than the host that owns the tree.
  const host = sessionRef.current?.subagents ?? null;

  useEffect(() => {
    if (host === null) return undefined;
    // Re-read once on subscribe: a task may have settled between the session being created and this effect.
    setSubagentVersion((version) => version + 1);
    return host.subscribe(() => setSubagentVersion((version) => version + 1));
  }, [host]);

  const subagentTree = useMemo(
    () => (host === null ? [] : host.tree()),
    // `subagentVersion` is the dependency that matters: the host mutates in place, so its identity alone
    // would never change and the memo would return the first tree for ever.
    [host, subagentVersion],
  );
  const subagentCounts = host?.counts() ?? { running: 0, queued: 0, max: 0 };
  const subagentWorktrees = useMemo(
    () => host?.worktrees() ?? new Map<string, { branch: string; path: string }>(),
    [host, subagentVersion],
  );
  // Activity (§14.2, §14.3) is read on the same version counter as the tree, because the host appends to it
  // from the same `report` callback that changes the registry's status: one bump covers both, and a second
  // subscription would render the pane twice per event.
  const subagentActivity = useMemo(
    () => host?.activity() ?? new Map<string, SubagentActivityRecord>(),
    [host, subagentVersion],
  );

  /**
   * §14.5 "inspect diffs". Fetched on request, one task at a time.
   *
   * Why not on every render: reading a diff is a guest `git` invocation with its own byte budget, and the host
   * emits a change for every tool call a subagent makes. Deriving this in the memo above would run one `git`
   * per task per event, which makes the inspector the heaviest thing in the app for a pane the user may not
   * have open.
   *
   * The state holds a *decision* per task — read, or why not — and never an empty diff for a failure. That is
   * the distinction `SubagentDiffView` is shaped around: "this task changed nothing" and "I could not look" are
   * different facts, and a reviewer approving work depends on telling them apart.
   */
  const [subagentDiffs, setSubagentDiffs] = useState<ReadonlyMap<string, SubagentDiffView>>(() => new Map());
  /**
   * In-flight guard. The panel can ask twice before the first `git` returns (a double click on a file, or a
   * re-render while the user's pointer is down), and two concurrent reads of the same branch would race to set
   * the map — the loser's answer would win an arbitrary number of times.
   */
  const diffsInFlightRef = useRef(new Set<string>());

  const requestSubagentDiff = useCallback(
    (taskId: string): void => {
      const machine = optionsRef.current.environment;
      const currentHost = sessionRef.current?.subagents ?? null;
      if (machine === null || currentHost === null) {
        setSubagentDiffs((previous) => {
          const next = new Map(previous);
          next.set(taskId, { ok: false, reason: "No workspace is running, so there was nothing to read a diff with." });
          return next;
        });
        return;
      }
      if (diffsInFlightRef.current.has(taskId)) return;
      diffsInFlightRef.current.add(taskId);

      // Everything the read needs, resolved *before* awaiting anything: the branch is only known while the
      // task is in the host's map, and a task that finishes mid-read would otherwise be read against a branch
      // name we picked up after it was forgotten.
      const branch = currentHost.branches().get(taskId) ?? null;
      const baseRef = currentHost.baseCommitOf(taskId);
      const root = optionsRef.current.root ?? machine.workspacePath;
      const settle = (view: SubagentDiffView): void => {
        diffsInFlightRef.current.delete(taskId);
        setSubagentDiffs((previous) => new Map(previous).set(taskId, view));
      };

      if (branch === null) {
        // A branchless task is one that ran without a worktree (§8 cannot be honoured without a repository).
        // Its changes are in the workspace itself, so there is no branch to diff — said plainly rather than
        // reported as an empty diff.
        settle({
          ok: false,
          reason: "This task ran without its own branch, so there is no branch to diff. Its changes are in the workspace itself.",
        });
        return;
      }
      if (baseRef === null) {
        settle({
          ok: false,
          reason: "The commit this task branched from could not be read when it started, so there is no base to diff against.",
        });
        return;
      }

      const BUDGET = 2 * 1024 * 1024;
      void machine
        .executeArgv("git", diffCommand({ baseRef, branch }), { cwd: root, maxBufferBytes: BUDGET })
        .then((result) => {
          // A non-zero exit is a *failure to read*, never an empty diff: `git diff` exits 1 only with
          // `--exit-code`, and every other non-zero here is a real error (bad ref, not a repository).
          if (result.exitCode !== 0) {
            settle({
              ok: false,
              reason: `git could not produce the diff (exit ${String(result.exitCode ?? "from a signal")}): ${(result.stderr.trim() || "no explanation on stderr").slice(0, 400)}`,
            });
            return;
          }
          // `truncated` is the guest's own report that it hit `maxBufferBytes`, forwarded rather than
          // guessed: the parser cannot know whether the text it was given is the whole diff.
          const parsed = parseUnifiedDiff(result.stdout, { truncated: result.truncated });
          settle({ ok: true, files: parsed.files, truncated: parsed.truncated });
        })
        .catch((cause: unknown) => {
          settle({ ok: false, reason: `Reading the diff failed: ${cause instanceof Error ? cause.message : String(cause)}` });
        });
    },
    [],
  );

  useEffect(() => {
    controllerRef.current = controller;
    setState(controller.state());
    setQueueState(controller.queue());
    const stopState = controller.subscribe(setState);
    const stopQueue = controller.subscribeQueue(setQueueState);
    return () => {
      stopState();
      stopQueue();
    };
  }, [controller]);

  // A different guest, provider, model or key is a different conversation: the tool context
  // and the credentials both changed under it.
  useEffect(() => {
    sessionRef.current = null;
    controller.reset();
  }, [controller, environment, settings.provider, settings.model, settings.apiKey]);

  // Tool selection changes affect the next session's capabilities, not the visible conversation.
  // Invalidate only the session so the next send creates it with the updated tool set.
  useEffect(() => {
    sessionRef.current = null;
  }, [selectedTools]);

  // Switching delegation on or off changes the tool set, so the next turn must build a session
  // whose context has (or has not) a port. The concurrency limit is not here: it is fixed on the
  // host's gate when the host is created, and raising it takes effect for future scheduling. It is
  // also invalidated, because a host is built with its limit and a new limit needs a new host.
  useEffect(() => {
    sessionRef.current = null;
  }, [subagents, delegation]);

  const send = useCallback(
    (text: string) => {
      if (problem !== null) return;
      controller.send(text);
    },
    [controller, problem],
  );

  const submit = useCallback(
    (composerSubmission: ComposerSubmission): boolean => {
      if (problem !== null || blockedReason !== null) return false;
      return controller.submit(toChatSubmission(composerSubmission)) !== "ignored";
    },
    [controller, problem, blockedReason],
  );

  const queue = useMemo<readonly QueuedMessage[]>(
    () =>
      queueState.items.map((item) => ({
        id: item.id,
        submission: isComposerSubmission(item.submission.payload) ? item.submission.payload : { text: item.submission.text, attachments: [], mode: "agent" },
        status: "queued",
        createdAt: item.createdAt,
      })),
    [queueState],
  );

  const stop = useCallback(() => controller.stop(), [controller]);
  const reset = useCallback(() => {
    sessionRef.current = null;
    controller.reset();
  }, [controller]);

  return {
    state,
    send,
    submit,
    queue,
    queuePaused: queueState.paused,
    editQueued: (id, next) => controller.updateQueued(id, toChatSubmission(next)),
    removeQueued: (id) => controller.removeQueued(id),
    moveQueued: (id, delta) => controller.moveQueued(id, delta),
    clearQueue: () => controller.clearQueue(),
    resumeQueue: () => controller.resumeQueue(),
    stop,
    reset,
    problem,
    blocked: blockedReason !== null,
    blockedReason,
    availableTools,
    processes,
    subagents: host,
    subagentTree,
    subagentCounts,
    subagentWorktrees,
    subagentActivity,
    subagentDiffs,
    requestSubagentDiff,
  };
}

/**
 * The connectors platform in the shape context resolution needs.
 *
 * Built here, at the start of each turn, rather than handed to `resolveSubmission` as a snapshot
 * taken at send time: a queued message must describe the connector as it is *now*, exactly as it
 * must send the file as it is now. Null (no platform, e.g. a test or the landing page) is fine —
 * a mention is then reported as unavailable rather than dropped.
 */
function workspaceMentions(platform: ConnectorPlatform | null, sessionId: string): MentionResolutionContext {
  // Read through a guard, not straight off the platform: a partial implementation (a test double,
  // an older host) must not take a whole turn down for a cosmetic feature. Without a snapshot the
  // mentions are simply reported as unavailable, which is what they are.
  let snapshot: ConnectorsSnapshot | null = null;
  try {
    snapshot = typeof platform?.getSnapshot === "function" ? platform.getSnapshot() : null;
  } catch {
    snapshot = null;
  }
  return { catalog: connectorMentionCatalog(snapshot), snapshot, sessionId };
}

function isComposerSubmission(value: unknown): value is ComposerSubmission {
  return typeof value === "object" && value !== null && typeof (value as ComposerSubmission).text === "string" && Array.isArray((value as ComposerSubmission).attachments);
}

/** The controller's submission for a Composer one: the payload is resolved when the turn starts. */
export function toChatSubmission(submission: ComposerSubmission): ChatSubmission<ComposerSubmission> {
  return {
    text: submission.text,
    payload: submission,
    meta: {
      attachments: submission.attachments.map((attachment) => ({
        name: attachment.name,
        kind: attachment.kind,
        ...(attachment.path === undefined ? {} : { path: attachment.path }),
      })),
      ...(submission.mode === "agent" ? {} : { mode: submission.mode }),
    },
  };
}

/**
 * Report the agent's own file changes to the workspace (PRD 06 §6.12): attribution only where the
 * tool says what it touched. Anything else (shell, build) is left to reconciliation as "observed".
 */
export function attributeAgentChange(workspace: WorkspaceService, event: AgentEvent): void {
  if (event.type !== "tool-end" || !event.execution.ok) return;
  const data = event.execution.data as { path?: unknown; created?: unknown } | undefined;
  const path = typeof data?.path === "string" ? data.path : null;
  if (path === null) return;
  switch (event.execution.name) {
    case "write_file":
      workspace.noteAgentChange({ type: data?.created === true ? "file.created" : "file.updated", path });
      return;
    case "edit_file":
      workspace.noteAgentChange({ type: "file.updated", path });
      return;
    case "delete_file":
      workspace.noteAgentChange({ type: "file.deleted", path });
      return;
    case "create_directory":
      workspace.noteAgentChange({ type: "directory.created", path });
      return;
    default:
      return;
  }
}
