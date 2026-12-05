import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { PanelRightClose, PanelRightOpen } from "lucide-react";

import { createConnectorService } from "@/connectors/core/manager";
import { ConnectorServiceProvider, type OpenConnectorsTarget } from "@/connectors/ui/context";
import { ConnectorsPage, type ConnectorsIntent } from "@/connectors/ui/connectors-page";
import { DEFAULT_WORKSPACE_PATH } from "@/env/default-project";
import { summarizeDistro } from "@/env/distro";
import { distroAssetsQueryOptions } from "@/env/queries";
import { applySupportSimulation, detectSupport } from "@/env/support";
import { settingsProblem } from "@/llm/settings";
import { AppShell } from "@/ui/app-shell";
import { AppSidebar, type WorkspaceNavState, type WorkspaceTarget } from "@/ui/app-sidebar";
import { BottomPanel, BuildOutputView } from "@/ui/bottom-panel";
import { ChangeExplorer, deriveChanges } from "@/ui/change-explorer";
import { ChatPanel } from "@/ui/chat-panel";
import { CommandPalette, type CommandDef } from "@/ui/command-palette";
import { ToastHost } from "@/ui/components/toast";
import { IconButton } from "@/ui/components/icon-button";
import { WorkspaceExplorer } from "@/ui/explorer/workspace-explorer";
import { InspectorPanel } from "@/ui/inspector-panel";
import { createBrowserPort } from "@/ui/browser-port";
import { createDeviceLocationPort } from "@/ui/device-location-port";
import { createCaptureBridge } from "@/preview/capture-bridge";
import type { ConsoleEntry } from "@/preview/capture";
import { SubagentsPanel } from "@/ui/subagents-panel";
import { ConsolePanel } from "@/ui/console-panel";
import { conventionalMapPath, createConsoleMapRegistry } from "@/preview/console-map-registry";
import { ProcessesList } from "@/ui/processes-panel";
import { Landing } from "@/ui/landing";
import { detectHandset } from "@/ui/mobile";
import {
  DEFAULT_EDITOR_PREFERENCES,
  applyEditorPatch,
  loadEditorPreferences,
  resetEditorPreferencesValue,
  saveEditorPreferences,
  type EditorPreferences,
} from "@/ui/editor-preferences";
import {
  applyTheme,
  defaultPreferences,
  loadPreferences,
  savePreferences,
  type SubagentPreferences,
  type WorkspacePreferences,
} from "@/ui/preferences";
import { deriveProjectName, uniqueName } from "@/ui/project-naming";
import { ProjectsPage } from "@/ui/projects-page";
import { presetByKind, WORKSPACE_PRESETS } from "@/ui/workspace-presets";
import { readinessNoticeFor } from "@/ui/readiness";
import { DEFAULT_STAGE, stageFromSearch } from "@/ui/stage";
import { Dashboard, targetNeedsBottomBand } from "@/ui/dashboard";
import {
  DEFAULT_SURFACE,
  isSettingsSection,
  surfaceFromSearch,
  type SettingsSection,
  type SurfaceKind,
} from "@/ui/surface";
import { mergePreviewStates, PreviewPane } from "@/ui/preview-pane";
import { usePortBrowser } from "@/ui/port-browser";
import { localUrlFor, newlyReadyHttpPort, openPortInNewTab, PortNotice, PortsMenu } from "@/ui/ports-panel";
import { useWorkspacePorts } from "@/ui/use-workspace-ports";
import { SettingsPage } from "@/ui/settings-page";
import { googleAvailability, WorkspaceGate, signInUnavailableFor } from "@/ui/sign-in";
import { useAuth } from "@/ui/use-auth";
import { overallHealth } from "@/ui/status-summary";
import type { StatusInput } from "@/ui/status-bar";
import type { TemplateDef } from "@/ui/templates";
import { TerminalPanel } from "@/ui/terminal-panel";
import { NO_TERMINAL, type TerminalStatus } from "@/ui/terminal-connection";
import { useAgentChat } from "@/ui/use-agent-chat";
import { subagentDelegationFor } from "@/ui/delegation";
import { useAutoBoot } from "@/ui/use-autoboot";
import { useBuild } from "@/ui/use-build";
import { useEnvironmentBoot } from "@/ui/use-environment";
import { useAppPreview } from "@/ui/use-app-preview";
import { useKeyboardShortcuts } from "@/ui/use-shortcuts";
import { useLlmSettings } from "@/ui/use-llm-settings";
import { usePreviewSettings } from "@/ui/use-preview-settings";
import { useWorkspaceFiles } from "@/ui/use-workspace-files";
import { createWorkspaceService, useReconciliation, WorkspaceServiceContext } from "@/workspace";
import { createWorkspaceIntents, WorkspaceIntentsContext } from "@/workspace/intents";
import { absoluteWorkspacePaths, pathsForShell } from "@/ui/terminal-insert";
import { useRuntimeDownReason } from "@/ui/runtime-transition";
import { useComposerDraft } from "@/composer/draft-store";
import type { ComposerHostCapabilities, ComposerSubmission } from "@/composer/types";
import type { ComposerBinding } from "@/ui/prompt-composer";
import { useNotifications } from "@/ui/use-notifications";
import { useNetlify } from "@/ui/use-netlify";
import { usePreview } from "@/ui/use-preview";
import { useProjects } from "@/ui/use-projects";
import { useToast } from "@/ui/use-toast";
import { useOpenAICallback } from "@/ui/use-openai-callback";
import { describeEnvironment } from "@/env/status";
import type { WorkspacePresetKind } from "@/ui/preferences";

/**
 * Container: owns the async reads, the booted environment, the UI preferences and the
 * surfaces, and hands plain values down. Keeping that here is what lets `Dashboard`,
 * `Landing`, `ProjectsPage`, `SettingsPage` and the shell stay
 * deterministic in tests.
 *
 * The IA remediation (docs/ui-information-architecture.md) keeps every existing wiring —
 * machine, preview, build, agent, projects, toasts — and reorganises the destinations:
 * one Projects directory, one Settings page (the workspace cog navigates instead of
 * rendering a second form, with diagnostics in its Diagnostics section),
 * and a mobile Tools stage. The surfaces stay mounted in the shell, so navigation never
 * drops a streaming reply, a build in flight or the terminal.
 */
function imageMime(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase();
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp" } as Record<string, string>)[ext ?? ""] ?? null;
}

export function App() {
  const support = useMemo(
    () => applySupportSimulation(detectSupport(), window.location.search, import.meta.env.DEV),
    [],
  );
  // Which half of the app a phone opens on, from `?pane=preview` when a link says so. Read once:
  // the switcher owns the value afterwards, so a deep link does not fight the user's presses.
  const initialStage = useMemo(
    () => (typeof window === "undefined" ? DEFAULT_STAGE : stageFromSearch(window.location.search)),
    [],
  );
  // Which surface a link asks for (`?surface=workspace`), with the same read-once rule.
  const initialSurface = useMemo(
    () => (typeof window === "undefined" ? DEFAULT_SURFACE : surfaceFromSearch(window.location.search)),
    [],
  );
  // Which Settings section a `?section=ai` link names — the deep link the workspace cog
  // produces. Null when no link named one, so a normal visit highlights nothing. Read
  // once, for the same reason as the surface.
  const initialSettingsSection = useMemo<SettingsSection | null>(() => {
    if (typeof window === "undefined") return null;
    const value = new URLSearchParams(window.location.search).get("section");
    return isSettingsSection(value) ? value : null;
  }, []);
  // The device, read once: the handset notes are about the hardware, which does not change
  // during a session, and re-reading a user agent on every render buys nothing.
  const handset = useMemo(() => detectHandset(), []);
  const environment = useEnvironmentBoot();
  // The machine starts itself. One attempt per mount, none on a browser that cannot
  // boot, and no second attempt after a failure or a shut-down: the retry is a person's
  // press, not a loop. The rules — and why the indicator is derived from status rather
  // than a timer — are in `src/ui/autoboot.ts`.
  useAutoBoot({
    supported: support.ok,
    status: environment.snapshot.status,
    boot: environment.boot,
  });
  // The preview shares the booted machine with the terminal: same kernel, one HTTP door.
  // It is created lazily and does nothing at all until the user asks for a build. The port and
  // the build directory are the user's (Settings → Preview): one port for both previews, and
  // the directory a static build is read from.
  const previewSettings = usePreviewSettings();
  const preview = usePreview({
    environment: environment.environment,
    http: environment.guestHttp,
    port: previewSettings.settings.port,
    root: previewSettings.settings.buildDirectory,
    // The Settings switch: off (the default) attaches to the server the user runs, on the same
    // port; on is the build-and-serve preview this app has always had.
    prod: previewSettings.settings.prod,
  });
  // The other preview: the project's own server (`next start`), for projects that have no
  // `dist/` because they render per request. It is idle until the user clicks "Run the app",
  // and it is torn down with the machine, so it never holds a port after shutdown.
  const appPreview = useAppPreview({
    environment: environment.environment,
    http: environment.guestHttp,
    port: previewSettings.settings.port,
  });

  const settings = useLlmSettings();
  const [toolSelectionBySession, setToolSelectionBySession] = useState<Record<string, string[]>>({});
  const [terminalRequest, setTerminalRequest] = useState(0);
  // Projects: the manager, the store that remembers them and the autosave watcher, bound to
  // the booted machine. Null until boot, because a project is files in `/workspace` and there
  // is no `/workspace` before the kernel is up — the hook says so rather than listing nothing.
  const projects = useProjects({ environment: environment.environment });
  const sessionKey = projects.state.active?.id ?? "default";
  const selectedTools = toolSelectionBySession[sessionKey] ?? null;
  const activeProjectName = projects.state.active?.name ?? null;
  // The build: one controller per machine, behind the warm-runtime gate, publishing into the
  // pane's strip, the status facts and the build panel. Its successful id is what the preview
  // publishes, so the frame always shows exactly the bytes that were built.
  const build = useBuild({
    environment: environment.environment,
    onBuilt: (result) => preview.refresh(result.id),
  });
  // The agent's Netlify tool validates against the last successful build, read at call time;
  // the run's own verdict is what the status facts' Netlify segment renders.
  const netlify = useNetlify({
    environment: environment.environment,
    lastBuild: () => build.port?.lastSuccessfulBuild() ?? null,
  });
  // Connectors: ONE service for the whole app. The Connectors surface, the composer's
  // per-session switches, the chat's approval cards and the agent's tools all read and drive
  // this same instance. `initialize` only loads persisted state; it opens no connection.
  const connectorService = useMemo(() => createConnectorService(), []);
  useEffect(() => {
    void connectorService.initialize().catch(() => {
      // A storage failure is published as the snapshot's `storageWarning`, which the
      // Connectors page shows; nothing else to do here.
    });
  }, [connectorService]);
  // The workspace (PRD 06 §4): ONE service per machine, shared by the Explorer, the Composer's
  // attachments and the agent's change attribution. Unkernel owns the files; this is the API.
  const workspaceService = useMemo(() => createWorkspaceService(environment.environment), [environment.environment]);
  // External changes (terminal, builds, dev servers) surface as `observed` events (§6.12).
  // The timer catches them within five seconds; `reconcileNow` is what makes a terminal command show
  // up in the Explorer as soon as it finishes rather than up to five seconds later (PRD 08 §8).
  const reconciliation = useReconciliation(workspaceService);
  // How the Composer, the Explorer and the chat ask each other for things (§7.4).
  const workspaceIntents = useMemo(() => createWorkspaceIntents(), []);
  // The page the agent may inspect (PRD 07 §9.1). A ref because the pane replaces the frame on
  // every tab switch and viewport change; the port reads whatever is there when a tool is called.
  const previewFrameRef = useRef<HTMLIFrameElement | null>(null);
  // The latest settings, for callbacks that outlive a render (the capture listener is one).
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Console and network history (PRD 07 §18.5). Created once: the listener has to be live before the
  // page logs anything, and a page that logged before the listener existed cannot be asked to
  // repeat itself.
  //
  // `trusted` is the frame identity rule, not the origin rule: the preview is same-origin, so any
  // iframe the page itself adds shares its origin and could post capture messages. Only the frame
  // this app is showing is believed — the same two-part check `src/gateway/ws-bridge.ts` uses.
  const captureBridge = useMemo(() => {
    if (typeof window === "undefined") return null;
    return createCaptureBridge({
      window,
      appOrigin: window.location.origin,
      trusted: (source) => source !== null && source === previewFrameRef.current?.contentWindow,
      // The same secret the agent's own redaction uses (`use-agent-chat.ts`), so a configured key
      // cannot escape through a console line just because it has no recognisable shape. Read through
      // a ref-like closure so a settings change does not tear down and rebuild the listener.
      secrets: () => {
        const key = settingsRef.current.settings.apiKey.trim();
        return key.length > 0 ? [key] : [];
      },
    });
  }, []);
  // StrictMode mounts effects, runs their cleanup, then mounts again — and `useMemo` does NOT
  // recompute across that. So the cleanup disposes this bridge and nothing would ever restore it,
  // leaving it alive but deaf (measured: every console message dropped, panel permanently empty).
  // The bridge therefore attaches in the effect as well as at creation; `attach()` is idempotent.
  useEffect(() => {
    if (captureBridge === null) return;
    captureBridge.attach();
    return () => captureBridge.dispose();
  }, [captureBridge]);

  // The base URL of the build being served, read through a ref so the map loader below does not capture a
  // stale phase and close over it (which would fetch a previous build's `.map` after a republish).
  const previewPhaseRef = useRef<string | null>(null);
  useEffect(() => {
    previewPhaseRef.current = preview.phase.kind === "ready" ? preview.phase.url : null;
  }, [preview.phase]);

  // PRD 07 P6: the build's source maps, so a console line's minified location can be improved to the
  // file someone wrote. Synchronous and cache-only on purpose — `resolve` runs inside a render path and
  // must never fetch. The first read after a new generated file appears is therefore unmapped (it prints
  // the generated location and starts a fetch); the next read maps. That is the deliberate trade: a
  // blocking fetch mid-render, or a guessed location, would both be worse.
  const consoleMaps = useMemo(
    () =>
      createConsoleMapRegistry(async (path) => {
        // Read through the same preview URL the pane uses, so the bytes are the ones being served — a
        // `.map` fetched from anywhere else could describe a different build.
        const base = previewPhaseRef.current;
        if (base === null) return null;
        try {
          const response = await fetch(new URL(path, base).toString());
          if (!response.ok) return null;
          return await response.text();
        } catch {
          return null;
        }
      }),
    [],
  );
  // A new build means new bytes, so the cached maps are about a different build and must not be reused.
  const buildKey = preview.phase.kind === "ready" ? preview.phase.buildId : null;
  useEffect(() => {
    consoleMaps.forget();
  }, [buildKey, consoleMaps]);

  /**
   * The Geolocation port (user goal: the agent can ask for the device's location).
   *
   * `globalThis.navigator` rather than a frame: the position belongs to the *device*, not to the page
   * in the preview, so this reads the top-level navigator and the permission prompt names this app.
   * Built over `typeof navigator === "undefined" ? null : navigator` so a non-browser render (SSR, a
   * test) gets a port that answers `unsupported` instead of throwing at import time.
   */
  const deviceLocationPort = useMemo(
    () => createDeviceLocationPort(typeof navigator === "undefined" ? null : navigator),
    [],
  );

  const browserPort = useMemo(
    () =>
      createBrowserPort(
        () => previewFrameRef.current,
        () =>
          captureBridge === null
            ? null
            : {
                console: {
                  available: true,
                  text: (() => {
                    // Load what this read needs, then describe. The prefetch starts fetches whose results
                    // land on a *later* read: a synchronous describe cannot await a map, so the first read
                    // after a new generated file appears prints the generated location only. The
                    // alternative is a guessed location, which is the thing this whole module refuses.
                    const sources = captureBridge.consoleSources();
                    consoleMaps.prefetch(sources, (file) => {
                      const base = previewPhaseRef.current;
                      return base === null ? conventionalMapPath(file) : new URL(conventionalMapPath(file), base).pathname;
                    });
                    return captureBridge.describeConsole(undefined, (source) => consoleMaps.resolve(source));
                  })(),
                  counts: captureBridge.summary(),
                },
                network: {
                  available: true,
                  text: captureBridge.describeNetwork(),
                  counts: captureBridge.summary(),
                },
              },
      ),
    [captureBridge],
  );

  // ---------------------------------------------------------------------------
  // Preferences (UI PRD §17.5): theme, sidebar, workspace layout, inspector, bottom
  // panel. One storage key; the pre-paint script in index.html reads the same key, so
  // the first render already has the right palette.
  // ---------------------------------------------------------------------------
  const [preferences, setPreferences] = useState<WorkspacePreferences>(() => {
    if (typeof window === "undefined") return defaultPreferences();
    try {
      return loadPreferences(window.localStorage);
    } catch {
      return defaultPreferences();
    }
  });
  useEffect(() => {
    try {
      savePreferences(window.localStorage, preferences);
    } catch {
      // A refused store keeps the session in-memory; nothing to announce.
    }
    applyTheme(preferences.theme);
  }, [preferences]);

  const updatePreferences = useCallback((patch: Partial<WorkspacePreferences>) => {
    setPreferences((current) => ({ ...current, ...patch }));
  }, []);

  /**
   * Delegation (PRD 09 §4, §7, §15), applied at the one place it can enter a session.
   *
   * The app passes a **configuration**, not a host: `createAgentSession` builds the host and a real
   * `createLoopSubagentRunner` from its own provider and guest, because only the session has those. The switch
   * is `subagentDelegationFor`, which returns `null` when the user turned delegation off in Settings — and
   * `null` means `spawn_subagent` is not offered, so the model is never told it can delegate.
   *
   * `maxConcurrent` travels with it: §7's gate is fixed when the host is built, so changing the limit in
   * Settings invalidates the session (the hook lists `delegation` as a dependency) and the next turn builds a
   * host with the new ceiling. Tasks already running keep their slot, which is what §7 asks for.
   */
  const subagentDelegation = useMemo(
    () => subagentDelegationFor(preferences.subagents),
    [preferences.subagents],
  );

  /** The §15 switch, for the panel's explanation when it has nothing to show. */
  const delegationEnabled = subagentDelegation !== null;

  const updateSubagentPreferences = useCallback(
    (patch: Partial<SubagentPreferences>) => {
      setPreferences((current) => ({
        ...current,
        subagents: { ...current.subagents, ...patch },
      }));
    },
    [],
  );

  // The tools receive the same objects the panes render: one build, one preview, one truth.
  const chat = useAgentChat({
    environment: environment.environment,
    settings: settings.settings,
    build: build.port,
    netlify: netlify.port,
    preview: preview.port,
    browser: browserPort,
    // `device_location` is offered only when there is a real navigator to prompt. Built once: the
    // port holds no state, so re-creating it per render would only churn the tool list.
    deviceLocation: deviceLocationPort,
    delegation: subagentDelegation,
    ...(selectedTools === null ? {} : { selectedTools }),
    connectors: connectorService,
    sessionId: sessionKey,
    workspace: workspaceService,
  });

  // Everything the app has to *announce* is a toast. `notifications.ts` derives one
  // notification per source from the objects above — the machine, the build, the preview, the
  // app server, the Netlify check — and names its colour; this hook raises whatever is new and
  // forgets whatever has gone quiet. The ownership matrix in `docs/toast.md` records, event by
  // event, which announcements are toasts and which are persistent state.
  const toast = useToast();

  // The OpenAI sign-in's return leg, mounted here rather than in the panel that starts it.
  //
  // The flow navigates the whole page to OpenAI and back, so the page reloads on
  // `/auth/callback` — where nothing has chosen the settings surface yet. A hook that lived only
  // in `OpenAIAccountControl` would therefore never run on the one navigation it exists for, and
  // the code would sit in the address bar unexchanged. Mounted at the root, it runs on whatever
  // surface the callback lands, spends the code, and raises one sentence.
  const openAICallback = useOpenAICallback();
  const callbackMessage = openAICallback.state.status === "failed" ? openAICallback.state.message : null;
  const callbackEmail = openAICallback.state.status === "signed-in" ? openAICallback.state.email : null;
  useEffect(() => {
    if (callbackMessage !== null) {
      toast.raise({ id: "openai-signin", message: callbackMessage, tone: "danger" });
      openAICallback.acknowledge();
      return;
    }
    if (callbackEmail !== null) {
      toast.raise({ id: "openai-signin", message: `Signed in to OpenAI as ${callbackEmail}.`, tone: "success" });
      openAICallback.acknowledge();
    }
    // `acknowledge` clears the state it just read, and the values are what change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callbackMessage, callbackEmail]);
  useNotifications(toast.raise, {
    environment: environment.snapshot,
    build: build.status,
    preview: preview.phase,
    app: appPreview.state,
    netlify: netlify.status,
  });

  // PRD 07: the workspace's listening ports (one discovery per machine and project) and the
  // gateway that lets the preview reach them as `localhost:<port>`. `portBrowser` is what the
  // address bar, the Ports panel, terminal links and the new-port notice all open ports through.
  const [portNotice, setPortNotice] = useState<number | null>(null);
  const workspacePorts = useWorkspacePorts({
    environment: environment.environment,
    workspaceId: projects.state.active?.id ?? "default",
    onEvents: (events) => {
      const ready = newlyReadyHttpPort(events);
      if (ready !== null) setPortNotice(ready.port);
      // A notice for a port that went away would open an error page.
      for (const event of events) {
        if (event.type === "port.closed") setPortNotice((current) => (current === event.port.port ? null : current));
      }
    },
  });
  // The browser's tabs live here, one session per workspace (PRD 07 §6.3, §8): switching project
  // switches session, so no tab can resolve a port against another workspace's machine.
  const portBrowser = usePortBrowser({
    resolve: workspacePorts.resolve,
    gateway: workspacePorts.gateway,
    unavailableReason:
      environment.environment === null ? "The Linux machine is not running, so the workspace has no ports to open." : null,
    workspaceId: projects.state.active?.id ?? "default",
    buildReady: mergePreviewStates(preview.phase, appPreview).kind === "ready",
    persist: true,
  });
  const openInBrowser = portBrowser.open;
  const openPort = useCallback(
    (port: number, path = "/") => {
      setPortNotice((current) => (current === port ? null : current));
      // A phone switches to its Preview stage; a laptop already shows it.
      workspaceIntents.dispatch({ type: "openPreview" });
      // The active tab when it is blank or on this port, the tab already on it, else a new tab.
      void openInBrowser(port, path);
    },
    [openInBrowser, workspaceIntents],
  );
  const copyPortUrl = useCallback(
    (port: number) => {
      const url = localUrlFor(port);
      void (async () => {
        try {
          await navigator.clipboard.writeText(url);
          toast.raise({ id: "port-copy", message: `Copied ${url}`, tone: "success" });
        } catch {
          toast.raise({ id: "port-copy", message: `Could not copy ${url}: the browser refused clipboard access.`, tone: "danger" });
        }
      })();
    },
    [toast],
  );
  // PRD 07 §4.5: SIGTERM the port's process inside the guest (same `executeArgv` transport as
  // discovery), then discovery re-polls so the row turns unavailable promptly.
  const stopPortProcess = useCallback(
    async (port: number, pid: string) => {
      const result = await workspacePorts.stop(port, pid);
      if (result.ok) {
        toast.raise({ id: "port-stop", message: `Sent SIGTERM to process ${pid} on port ${String(port)}.`, tone: "success" });
      } else {
        toast.raise({ id: "port-stop", message: result.message, tone: "danger" });
      }
    },
    [workspacePorts.stop, toast],
  );

  const distroQuery = useQuery(distroAssetsQueryOptions);
  const distro = summarizeDistro(
    distroQuery.data ?? null,
    distroQuery.error ? distroQuery.error.message : null,
  );

  // The terminal's own answer to "is my shell attached?", held here because the status facts
  // outlive the panel: the panel is a sibling in the layout and unmounts on the preview stage,
  // and a fact that vanished with it would be worse than no fact.
  const [terminalStatus, setTerminalStatus] = useState<TerminalStatus>(NO_TERMINAL);

  // ---------------------------------------------------------------------------
  // Editor preferences (`editor-preferences.ts`): the workspace code editor's appearance. A
  // separate storage key from `preferences` on purpose — the Explorer's editor is not the
  // shell's chrome, and a font size is not a layout preset. Loaded the same never-throw way.
  // ---------------------------------------------------------------------------
  const [editorPreferences, setEditorPreferences] = useState<EditorPreferences>(() => {
    if (typeof window === "undefined") return { ...DEFAULT_EDITOR_PREFERENCES };
    try {
      return loadEditorPreferences(window.localStorage);
    } catch {
      return { ...DEFAULT_EDITOR_PREFERENCES };
    }
  });
  useEffect(() => {
    try {
      saveEditorPreferences(window.localStorage, editorPreferences);
    } catch {
      // A refused store keeps the session in-memory; the controls still work.
    }
  }, [editorPreferences]);

  const updateEditorPreferences = useCallback((patch: Partial<EditorPreferences>) => {
    setEditorPreferences((current) => applyEditorPatch(current, patch));
  }, []);

  const resetEditorPreferences = useCallback(() => {
    setEditorPreferences(resetEditorPreferencesValue());
  }, []);

  // Presets (§6.3): one action that writes the four layout preferences a preset names.
  const applyPreset = useCallback(
    (kind: WorkspacePresetKind) => {
      const def = presetByKind(kind);
      if (def === null) return;
      updatePreferences({
        preset: def.kind,
        inspectorOpen: def.inspectorOpen,
        inspectorTab: def.inspectorTab,
        bottomPanelOpen: def.bottomPanelOpen,
      });
    },
    [updatePreferences],
  );

  // Which surface is on screen. The others stay mounted (see `AppShell`), so switching
  // never drops a streaming reply, a build or the terminal.
  const [surface, setSurface] = useState<SurfaceKind>(initialSurface);
  // Paths the Explorer asked to put at the prompt (PRD 08 §8). The token distinguishes two
  // identical requests, so inserting the same file twice actually inserts it twice.
  const [terminalInsert, setTerminalInsert] = useState<{ text: string; token: number } | null>(null);
  // The Settings section a deep link (or the workspace cog) asked for. Null when the user
  // navigated here normally — the highlight is an arrival cue, not decoration.
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(
    initialSettingsSection,
  );

  const navigateToSettings = useCallback(
    (section: SettingsSection | null) => {
      setSettingsSection(section);
      setSurface("settings");
    },
    [],
  );

  const navigateToDiagnostics = useCallback(() => navigateToSettings("diagnostics"), [navigateToSettings]);

  // Templates navigation: the landing page, scrolled to the gallery. The scroll respects
  // reduced motion by asking the media query first (§14.7). The gallery's section carries
  // `id="templates"` and `tabIndex={-1}` (landing.tsx) — the id the old code guessed at,
  // which matched nothing — and the jump hands focus to the section, so a keyboard user's
  // next Tab starts at the gallery and a screen reader announces where the jump landed
  // (audit PRD §6 P2: orientation after an anchor jump is perceivable, not only visual).
  const navigateToTemplates = useCallback(() => {
    setSurface("landing");
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.requestAnimationFrame(() => {
      const section = document.getElementById("templates");
      if (section === null) return;
      // Same contract as the landing's own hero shortcut: scroll (where the API exists)
      // and hand the section focus, so the jump is announced, not only painted.
      if (typeof section.scrollIntoView === "function") {
        section.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
      }
      section.focus({ preventScroll: true });
    });
  }, []);

  // "Open Connectors" from anywhere — the sidebar, the composer's "Manage connectors", an
  // agent's connect request. The intent carries a nonce so asking twice still lands.
  const [connectorsIntent, setConnectorsIntent] = useState<ConnectorsIntent | null>(null);
  const openConnectors = useCallback((target?: OpenConnectorsTarget) => {
    setConnectorsIntent((current) => ({ ...(target ?? {}), nonce: (current?.nonce ?? 0) + 1 }));
    setSurface("connectors");
  }, []);

  // On a wide screen "open this file" means: the inspector, on its Files tab, in the workspace.
  // (Phones switch to the Files stage in the Dashboard.)
  useEffect(
    () =>
      workspaceIntents.subscribe((intent) => {
        if (intent.type === "insertInTerminal") {
          // The token makes the same paths twice in a row two separate requests; without it the
          // panel's effect would see an unchanged prop and insert nothing.
          setTerminalInsert((previous) => ({
            // Absolute, because the shell's cwd is wherever the user left it: the Explorer's
            // relative paths would name a different file (or none) from anywhere but the root.
            text: pathsForShell(absoluteWorkspacePaths(intent.paths, DEFAULT_WORKSPACE_PATH)),
            token: (previous?.token ?? 0) + 1,
          }));
          // The terminal lives in the bottom panel, which may be collapsed; showing it is what
          // makes the insert visible rather than a write into a hidden pty.
          updatePreferences({ bottomPanelOpen: true });
          return;
        }
        if (intent.type !== "openFile" && intent.type !== "revealDirectory") return;
        updatePreferences({ inspectorOpen: true, inspectorTab: "files" });
        setSurface("workspace");
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- both setters are stable
    [workspaceIntents],
  );
  // The draft the landing page and the chat composer share (text, attachments, mode), one per
  // project and persisted (PRD 06 §5.12): a prompt typed on the landing page is already in the
  // chat's composer when the workspace opens (§12.3).
  const composerDraft = useComposerDraft(sessionKey);
  // A draft to hand to the project that is being created (blocked machine, template brief):
  // applied once the new project's key is live, so it lands in that project's draft.
  const pendingHandoff = useRef<ComposerSubmission | null>(null);
  const applyDraft = composerDraft.onDraftChange;
  useEffect(() => {
    const handoff = pendingHandoff.current;
    if (handoff === null) return;
    pendingHandoff.current = null;
    applyDraft({ text: handoff.text, attachments: handoff.attachments, mode: handoff.mode });
  }, [sessionKey, applyDraft]);

  // ---------------------------------------------------------------------------
  // The workspace's inspector: files, changes (§9). Machine health is in Settings diagnostics; the inspector inspects the project.
  // ---------------------------------------------------------------------------
  const files = useWorkspaceFiles({ environment: environment.environment, service: workspaceService });


  // ---------------------------------------------------------------------------
  // Creation flow (§12): a prompt becomes a project whose name is derived from the
  // prompt and never overwrites another; then the workspace opens and the agent starts
  // when the machine is ready — otherwise the prompt waits in the composer, visibly.
  // ---------------------------------------------------------------------------
  const createFromSubmission = useCallback(
    (submission: ComposerSubmission) => {
      const prompt = submission.text;
      const name = uniqueName(deriveProjectName(prompt), projects.state.projects.map((p) => p.name));
      void projects.create(name).then(() => {
        setSurface("workspace");
        if (!chat.blocked && chat.problem === null) {
          chat.submit(submission);
        } else {
          pendingHandoff.current = submission;
          toast.raise({
            id: "creation-wait",
            message:
              "Project created. The agent starts as soon as Linux is ready — press send in the chat to begin.",
            tone: "info",
          });
        }
      }).catch(() => {
        // The failure is in projects.error and the surfaces print it.
      });
    },
    [projects, chat, toast],
  );
  const createFromPrompt = useCallback(
    (prompt: string) => createFromSubmission({ text: prompt, attachments: [], mode: "agent" }),
    [createFromSubmission],
  );

  const createFromTemplate = useCallback(
    (template: TemplateDef) => {
      const name = uniqueName(deriveProjectName(template.name), projects.state.projects.map((p) => p.name));
      void projects.create(name).then(() => {
        setSurface("workspace");
        pendingHandoff.current = { text: template.prompt, attachments: [], mode: "agent" };
        toast.raise({
          id: "template-created",
          message: `Created “${name}”. The template's starting brief is in the composer — edit it, then send.`,
          tone: "success",
        });
      }).catch(() => {
        // The failure is in projects.error and the surfaces print it.
      });
    },
    [projects, toast],
  );

  const openProjectFromList = useCallback(
    (id: string) => {
      void projects.open(id).then(() => setSurface("workspace")).catch(() => {
        // The failure is in projects.error and the surfaces print it.
      });
    },
    [projects],
  );

  // Deletion is an event (the matrix in docs/toast.md announces it once) and every
  // surface's list reflects the result, because they all read the same store.
  const removeProjectFromLists = useCallback(
    (id: string) => {
      const name = projects.state.projects.find((project) => project.id === id)?.name ?? null;
      void projects.remove(id).then(() => {
        toast.raise({
          id: "project-deleted",
          message: name === null ? "Project deleted." : `Deleted “${name}”.`,
          tone: "success",
        });
      }).catch(() => {
        // The failure is in projects.error and the surfaces print it.
      });
    },
    [projects, toast],
  );

  const renameProjectFromLists = useCallback(
    (id: string, name: string) => {
      void projects.rename(id, name);
    },
    [projects],
  );

  // Projects newest-first, the one order every project surface shares (§5.3): the
  // Projects directory and the workspace's project selector.
  const sortedProjects = useMemo(
    () => [...projects.state.projects].sort((a, b) => b.updatedAt - a.updatedAt),
    [projects.state.projects],
  );

  // ---------------------------------------------------------------------------
  // Shared status pieces: one derivation per fact, consumed by the status facts list,
  // the workspace indicator and Settings diagnostics.
  // ---------------------------------------------------------------------------
  const machineReady = environment.snapshot.status === "ready";
  const environmentSummaryText = describeEnvironment(environment.snapshot);

  // PRD 08 §10: reconcile displayed process state when the runtime goes away. The decision of
  // *when* that is lives in `runtime-transition.ts`, so it can be tested without a browser.
  const runtimeDownReason = useRuntimeDownReason(environment.snapshot.status);
  useEffect(() => {
    if (runtimeDownReason !== null) chat.processes.reconcileDisconnected(runtimeDownReason);
  }, [runtimeDownReason, chat.processes]);

  // The landing's first-run notice (audit PRD §4.1): Linux readiness and provider
  // readiness are separate prerequisites with separate destinations, so the sentence is
  // computed from both, and every action it offers navigates to the canonical owner —
  // Settings diagnostics for the machine, AI settings for the provider. Nothing here duplicates
  // what those pages do; the notice only describes and points.
  const readinessNotice = readinessNoticeFor({
    machineStatus: environment.snapshot.status,
    supportOk: support.ok,
    providerProblem: settingsProblem(settings.settings),
  });

  // Every segment is derived from an object that owns the fact: the environment snapshot,
  // the build status the build hook publishes, the Netlify verdict the Netlify port
  // reported for the last run, the preview controller's own phase, and the terminal's
  // connection state. This input is the status facts' whole diet — and, through
  // `overallHealth`, the workspace chip's and Settings diagnostics' verdict.
  const statusInput: StatusInput = {
    environment: environment.snapshot,
    project: { name: activeProjectName, root: DEFAULT_WORKSPACE_PATH },
    build: build.status,
    netlify: netlify.status,
    preview: preview.phase,
    terminal: terminalStatus,
  };

  const health = useMemo(
    () =>
      overallHealth({
        environment: environment.snapshot,
        support,
        build: build.status,
        netlify: netlify.status,
        preview: preview.phase,
        terminal: terminalStatus,
      }),
    [environment.snapshot, support, build.status, netlify.status, preview.phase, terminalStatus],
  );

  // ---------------------------------------------------------------------------
  // Inspector bodies (§9). Files and changes — the two views that inspect the project.
  // ---------------------------------------------------------------------------
  // The preview's console, re-rendering when the bridge reports a new entry.
  //
  // This must be a subscription, not a read during render: the bridge is filled by `window` message
  // events, which React does not observe. A plain `captureBridge.console()` here froze the panel at its
  // first render — measured in the live app as five minutes of "logged nothing" while the page logged.
  // `consoleEntries` starts from the buffer so a panel opened late still shows the history.
  const [consoleEntries, setConsoleEntries] = useState<readonly ConsoleEntry[]>(() => captureBridge?.console() ?? []);
  useEffect(() => {
    if (captureBridge === null) {
      setConsoleEntries([]);
      return;
    }
    // Re-seed on mount: the buffer may have filled between the initial state and this effect.
    setConsoleEntries(captureBridge.console());
    return captureBridge.subscribe(() => {
      setConsoleEntries(captureBridge.console());
    });
  }, [captureBridge]);

  const inspectorBodies = {
    // PRD 06 §6: the Explorer (tree, tabs, editor, preview, search, changes) on the shared
    // workspace service. It persists its own layout per project and never stores contents.
    files: (
      <WorkspaceExplorer
        service={workspaceService}
        storageKey={sessionKey}
        unavailableReason={files.unavailable}
        editor={editorPreferences}
        onNotify={(message, tone) => toast.raise({ id: `explorer-${tone}`, message, tone })}
      />
    ),
    changes: (
      <ChangeExplorer
        entries={chat.state.entries}
        observedPaths={files.changes.map((change) => change.path)}
      />
    ),
    // PRD 07 P6: the page's console, with a click-through to the source map's answer. `resolve` reads
    // the cache the console read already primed, so opening this tab maps whatever is already known and
    // the next console read (which prefetches) fills in the rest.
    // PRD 09 §14: the subagents this conversation delegated to. `tree` is already the host's own snapshot,
    // re-read on each change the host reports; nothing here polls and nothing keeps a second copy of the tree.
    agents: (
      <SubagentsPanel
        tree={chat.subagentTree}
        worktrees={chat.subagentWorktrees}
        activity={chat.subagentActivity}
        // §14.5 "inspect diffs": read on demand when a task's details are opened, which is why this is a
        // callback and not the diff itself.
        diffs={chat.subagentDiffs}
        onRequestDiff={chat.requestSubagentDiff}
        capacity={chat.subagentCounts}
        // Cancel goes straight to the host's own `cancel`, which also cancels the task's children (§13.2).
        // Omitted entirely before a session exists, so the panel does not offer a button that would do
        // nothing: `chat.subagents` is null until the first turn builds the session's host.
        onCancel={
          chat.subagents === null
            ? undefined
            : (taskId) => {
                void chat.subagents?.cancel(taskId);
              }
        }
        // §14.5's "send instructions", wired the same way and omitted on the same condition. The host's
        // refusal reason is reported rather than dropped, so the panel can show why an instruction to a
        // finished task did nothing instead of appearing to have sent it.
        //
        // A success is now a real delivery, so there is no notice to show. `host.instruct` returns `ok` only
        // when the text went into an inbox the running loop has *opened*, and refuses with a reason when the
        // runner never opened one (`subagent-host.ts`). This block previously attached a notice saying the
        // command was built but never delivered, which was true before the delivery seam existed and became
        // false once it did — removed rather than left as a stale horizon statement.
        onInstruct={
          chat.subagents === null
            ? undefined
            : (taskId, instruction) => {
                const outcome = chat.subagents?.instruct(taskId, instruction);
                if (outcome === undefined) return { ok: false as const, reason: `No subagent host to instruct "${taskId}".` };
                if (!outcome.ok) return { ok: false as const, reason: outcome.reason };
                return { ok: true as const };
              }
        }
        unavailableReason={
          delegationEnabled
            ? null
            : "Delegation is switched off in Settings, so the agent cannot start subagents. Anything already running is still shown here."
        }
      />
    ),
    console: (
      <ConsolePanel
        entries={consoleEntries}
        // Same cache the console read primed; `locate` gives the parts the panel needs to open a file.
        resolve={(generated) => consoleMaps.locate(generated)}
        onOpen={(path, line) => {
          setSurface("workspace");
          workspaceIntents.dispatch({ type: "openFile", path, ...(line === undefined ? {} : { line }) });
        }}
      />
    ),
  };

  // ---------------------------------------------------------------------------
  // The bottom panel (§10): the build's own record, in the workspace's technical view.
  // The terminal keeps its existing home in the chat pane — a deliberate deviation,
  // documented in docs/ui-redesign.md. Diagnostics lives in Settings.
  // ---------------------------------------------------------------------------
  const lastSuccessful = build.port?.lastSuccessfulBuild() ?? null;
  const bottomPanel = (
    <BottomPanel
      onCollapse={() => updatePreferences({ bottomPanelOpen: false })}
      build={
        <BuildOutputView
          status={build.status}
          lastSuccessful={lastSuccessful}
          packageManager={build.port?.packageManager ?? null}
          history={build.port?.history() ?? []}
        />
      }
    />
  );

  // ---------------------------------------------------------------------------
  // The Composer (PRD 06 §5): what its commands can do here. A capability that does not work
  // in this app state is left out, so its command is not offered.
  // ---------------------------------------------------------------------------
  const composerHost: ComposerHostCapabilities = {
    openFiles: () => {
      updatePreferences({ inspectorOpen: true, inspectorTab: "files" });
      setSurface("workspace");
      // Through the intents bus too, so a phone or tablet switches to its Files stage.
      workspaceIntents.dispatch({ type: "revealDirectory", path: "" });
    },
    openTerminal: () => {
      setTerminalRequest((request) => request + 1);
      setSurface("workspace");
    },
    ...(preview.available
      ? {
          openPreview: () => {
            setSurface("workspace");
            preview.refresh(lastSuccessful?.id);
          },
        }
      : {}),
    ...(build.port === null
      ? {}
      : {
          build: () => {
            updatePreferences({ bottomPanelOpen: true });
            setSurface("workspace");
            build.run();
          },
        }),
    openSettings: () => navigateToSettings("ai"),
    openConnectors: () => openConnectors(),
    clearConversation: () => {
      if (chat.state.entries.length > 0 && !window.confirm("Clear this conversation? The messages cannot be restored.")) return;
      chat.reset();
      composerDraft.clear();
    },
    ...(chat.state.running ? { stop: chat.stop } : {}),
  };
  const workspaceComposer: ComposerBinding = {
    ...composerDraft.binding,
    onSubmit: (submission) => chat.submit(submission),
    running: chat.state.running,
    onStop: chat.stop,
    queue: chat.queue,
    onEditQueued: chat.editQueued,
    onRemoveQueued: chat.removeQueued,
    onMoveQueued: chat.moveQueued,
    host: composerHost,
    service: workspaceService,
  };
  // The landing composer creates a project from the submission; the machine is not needed yet.
  const landingComposer: ComposerBinding = {
    ...composerDraft.binding,
    onSubmit: (submission) => {
      createFromSubmission(submission);
      return true;
    },
    canQueue: false,
    host: { openSettings: composerHost.openSettings, openConnectors: composerHost.openConnectors },
    service: workspaceService,
  };

  // ---------------------------------------------------------------------------
  // The landing page (§4).
  // ---------------------------------------------------------------------------
  const landing = (
    <Landing
      draft={composerDraft.draft.text}
      onDraftChange={(text) => composerDraft.onDraftChange({ ...composerDraft.draft, text })}
      onSubmitPrompt={createFromPrompt}
      composer={landingComposer}
      onCreateTemplate={createFromTemplate}
      onViewAllProjects={() => setSurface("projects")}
      projectsUnavailable={!machineReady}
      readinessNotice={readinessNotice}
      onOpenDiagnostics={navigateToDiagnostics}
      onOpenProviderSettings={() => navigateToSettings("ai")}
      composerBusy={chat.state.running}
    />
  );

  // ---------------------------------------------------------------------------
  // The Projects directory: the one canonical project manager (§5.2). The landing
  // hero shortcut and the sidebar's Projects row hand off here; this page owns CRUD.
  // ---------------------------------------------------------------------------
  const projectsPage = (
    <ProjectsPage
      projects={sortedProjects}
      projectsBusy={projects.busy}
      projectsUnavailable={!machineReady}
      projectsError={projects.error}
      activeProjectId={projects.state.active?.id ?? null}
      onOpenProject={openProjectFromList}
      onRenameProject={renameProjectFromLists}
      onRemoveProject={removeProjectFromLists}
      onNewProject={() => setSurface("landing")}
    />
  );

  // ---------------------------------------------------------------------------
  // The workspace: the existing dashboard, now with the inspector and the bottom panel,
  // laid out per the chosen preset (§6.3). Both stay mounted whether or not they are
  // visible — the phone's Tools stage shows them, and visibility never remounts them.
  // ---------------------------------------------------------------------------
  const preset = presetByKind(preferences.preset);
  // The Tools screen's two readouts come from the same facts the panes render: the change
  // count is the change explorer's own derivation, and the build word is the build status
  // the status facts use. One derivation per fact, read by two surfaces — not a copy.
  const workspaceChangesCount = deriveChanges(chat.state.entries).length;
  const workspaceBuildLabel =
    build.status.kind === "none" ? null : build.status.kind === "running" ? "building" : build.status.kind;
  // The command palette's open state; the sidebar's App segment opens it too.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // The one sidebar's sheet (below `lg`): the shell header's toggle and the workspace's
  // floating toggle both open it, so its state lives here, above both.
  const [sidebarSheetOpen, setSidebarSheetOpen] = useState(false);
  // The sidebar's Workspace segment drives the workspace's places through a request, and
  // reads the workspace's current stage back for its `aria-current`.
  const [workspaceNavigationRequest, setWorkspaceNavigationRequest] = useState<{ target: WorkspaceTarget; seq: number } | null>(null);
  const [workspaceNav, setWorkspaceNav] = useState<WorkspaceNavState>({ stage: initialStage, toolsView: "menu" });
  const openWorkspaceTarget = (target: WorkspaceTarget) => {
    setSurface("workspace");
    // On the desktop every pane is on screen; Build output and Processes live in the bottom
    // band, so the jump opens it (Files and Changes open the inspector through `onInspectorTab`).
    // Without this a laptop user clicking Processes sees the band stay closed and nothing happen
    // — the launcher that offers the row is phone-only (`lg:hidden`).
    if (targetNeedsBottomBand(target, preferences.bottomPanelOpen).shouldOpen) {
      updatePreferences({ bottomPanelOpen: true });
    }
    setWorkspaceNavigationRequest((previous) => ({ target, seq: (previous?.seq ?? 0) + 1 }));
  };
  const workspaceSurface = (
    <Dashboard
      version={__APP_VERSION__}
      environment={environment.snapshot}
      initialStage={initialStage}
      terminalRequest={terminalRequest}
      splitOverride={preset?.chatBasis}
      // The workspace as a place: project context, appearance, and the utilities the
      // mobile header cannot carry. Every value is the same one the other surfaces read.
      projects={sortedProjects}
      activeProjectId={projects.state.active?.id ?? null}
      projectsBusy={projects.busy}
      projectsUnavailable={!machineReady}
      onOpenProject={openProjectFromList}
      onOpenHome={() => setSurface("landing")}
      // The header's sidebar toggle: the desktop column from `lg` up, the sheet below it —
      // the same `AppSidebar` either way.
      onToggleSidebar={() => updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed })}
      sidebarCollapsed={preferences.sidebarCollapsed}
      onOpenSidebar={() => setSidebarSheetOpen(true)}
      sidebarOpen={sidebarSheetOpen}
      navigationRequest={workspaceNavigationRequest}
      onNavigationChange={setWorkspaceNav}
      onInspectorTab={(tab) => updatePreferences({ inspectorOpen: true, inspectorTab: tab })}
      changesCount={workspaceChangesCount}
      buildLabel={workspaceBuildLabel}
      inspectorButton={
        <IconButton
          testId="inspector-toggle"
          label={preferences.inspectorOpen ? "Hide the inspector" : "Show the inspector"}
          hint="Files and changes"
          tone="nav"
          aria-pressed={preferences.inspectorOpen}
          onClick={() => updatePreferences({ inspectorOpen: !preferences.inspectorOpen })}
        >
          {preferences.inspectorOpen ? <PanelRightClose aria-hidden="true" /> : <PanelRightOpen aria-hidden="true" />}
        </IconButton>
      }
      inspector={
        <InspectorPanel
          tab={preferences.inspectorTab}
          onTabChange={(tab) => updatePreferences({ inspectorTab: tab })}
          bodies={inspectorBodies}
        />
      }
      inspectorVisible={preferences.inspectorOpen}
      bottomPanel={bottomPanel}
      bottomPanelVisible={preferences.bottomPanelOpen}
      // The process manager reads the agent's own registry, so the list is live: a command that
      // is running now is a row now. Stopping goes through the registry's `terminate`, which is
      // the same abort the tool uses.
      // The count the Tools menu badges: derived from the same list the panel renders, so the
      // badge and the rows can never disagree (PRD 08 §6.2).
      runningProcesses={chat.processes.list().filter((process) => process.state === "running").length}
      processes={
        <div data-testid="processes-panel" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-1">
          <ProcessesList
            processes={chat.processes.list()}
            onStop={(id) => {
              // §6.3: the kill reaches the guest through the same abort the tool uses. The row's
              // label comes from the record, so it says "Stopped" only once `state` says so.
              chat.processes.terminate(id);
            }}
            onCopyCommand={(command) => {
              void (async () => {
                try {
                  await navigator.clipboard.writeText(command);
                  toast.raise({ id: "process-copy", message: "Copied the command.", tone: "success" });
                } catch {
                  toast.raise({
                    id: "process-copy",
                    message: "Could not copy the command: the browser refused clipboard access.",
                    tone: "danger",
                  });
                }
              })();
            }}
            // §8 "open a process's working directory in Explorer": the same intent the Composer's
            // /files uses, so a phone switches to its Files stage and a laptop opens the inspector.
            onOpenCwd={(cwd) => {
              updatePreferences({ inspectorOpen: true, inspectorTab: "files" });
              setSurface("workspace");
              workspaceIntents.dispatch({ type: "revealDirectory", path: cwd });
            }}

          />
        </div>
      }
      chat={
        <ChatPanel
          state={chat.state}
          sessionId={sessionKey}
          onSend={chat.send}
          // Restoring a previous message is `chat.send`, not a replay channel of its own: the prompt
          // then meets the same blocked gate and the same queue as one the user types now.
          // `chat.send` → `controller.send` → `api.submit`, which runs now when idle and *queues*
          // behind a running turn (§5.10, never merging into it) — so restore cannot start a second
          // concurrent turn by a side door, it waits its turn like any other message.
          onRestore={chat.send}
          onStop={chat.stop}
          // `problem` is a *setting* gap (no key, no model) and is printed under the prompt;
          // `blockedReason` is the machine's half, which is a toast and only reaches the layout
          // as the send button's tooltip (user request: "DO NOT DUPLICATE: YOU ALREADY HAVE A
          // TOAST").
          unavailableReason={chat.problem}
          blocked={chat.blocked}
          blockedReason={chat.blockedReason}
          composer={workspaceComposer}
        />
      }
      terminal={
        <TerminalPanel
          ready={environment.snapshot.status === "ready"}
          cwd={DEFAULT_WORKSPACE_PATH}
          openShell={environment.openShell}
          unavailableReason={environment.error}
          // PRD 07 §11.2: a printed `http://localhost:3000/` opens in this app's browser.
          onOpenLocalUrl={({ port, path }) => openPort(port, path)}
          // PRD 08 §6: a shell opened here is a process, so it appears in the process manager
          // beside the agent's commands and can be ended from either place.
          processes={chat.processes}
          // PRD 08 §5.3 "open current directory in Explorer": the path handed over is the one the
          // shell last reported, not what the pane was opened with, so the Explorer and the shell
          // cannot disagree about where the user is.
          onOpenCwd={(cwd) => {
            updatePreferences({ inspectorOpen: true, inspectorTab: "files" });
            setSurface("workspace");
            workspaceIntents.dispatch({ type: "revealDirectory", path: cwd });
          }}
          // PRD 08 §8: a path printed by a command opens in the editor. The path is already
          // workspace-relative and safe — `terminal-paths.ts` refuses host paths and any climb out
          // of the workspace before this is called.
          onOpenPath={(path) => {
            setSurface("workspace");
            workspaceIntents.dispatch({ type: "openFile", path });
          }}
          {...(terminalInsert === null ? {} : { insertAtPrompt: terminalInsert })}
          // PRD 08 §8: a command's output going quiet means it has probably finished, so the
          // Explorer is relisted now instead of waiting for the five-second timer. `reconcileNow`
          // coalesces with a reconciliation already in flight, and never rejects, so a burst of
          // shells finishing at once costs one run.
          onCommandFinished={() => {
            void reconciliation.reconcileNow();
          }}
        />
      }
      preview={
        <PreviewPane
          // The agent's `browser_snapshot` reads the page on screen: the pane hands out the
          // active tab's frame, and the port reads it. A ref, because the pane replaces the frame
          // on every tab switch and viewport change.
          onFrameReady={(frame) => {
            // A replaced frame is a different page: its console and requests are not this one's.
            // Clearing on the *change* rather than on every read keeps history across a re-render,
            // which is the common case since the pane hands out the same frame until it navigates.
            if (frame !== previewFrameRef.current) captureBridge?.clear();
            previewFrameRef.current = frame;
          }}
          phase={preview.phase}
          // The reload arrow hands back the build id it is showing, so a reload re-publishes
          // that build rather than whatever happens to be in `dist/`. In dev mode the same
          // arrow attaches to the user's server again, which is what makes it useful after
          // they restart it.
          onRefresh={(buildId) => preview.refresh(buildId)}
          available={preview.available}
          app={appPreview}
          build={build}
          prod={previewSettings.settings.prod}
          port={previewSettings.settings.port}
          // The address bar's `localhost:1234`: a guest server of the user's choosing, which
          // is not necessarily the port in Settings.
          onAttach={(port) => preview.attach(port)}
          // A refused address is news, and news is a toast (the app's own rule): the frame
          // keeps the page it had, so a strip of chrome under the bar would push the page
          // down to say something the user can read over it.
          onRefuseAddress={(message) =>
            toast.raise({ id: "preview-address", message, tone: "danger" })
          }
          // PRD 07 §6.2: `localhost:3000` goes through the workspace's port gateway, in the
          // active tab; the Ports panel, terminal links and the new-port notice use `openPort`.
          browser={portBrowser}
          onCopy={(text) => {
            void (async () => {
              try {
                await navigator.clipboard.writeText(text);
                toast.raise({ id: "preview-copy", message: `Copied ${text}`, tone: "success" });
              } catch {
                toast.raise({ id: "preview-copy", message: "The clipboard is not available here.", tone: "danger" });
              }
            })();
          }}
          portsMenu={
            <PortsMenu
              ports={workspacePorts.ports}
              onOpen={(port) => openPort(port)}
              onCopy={copyPortUrl}
              onOpenInNewTab={(port) => void openPortInNewTab(port)}
              newTabUnavailableReason={
                workspacePorts.gateway.kind === "ready"
                  ? null
                  : workspacePorts.gateway.kind === "failed"
                    ? `The port gateway failed: ${workspacePorts.gateway.message}`
                    : "The port gateway is not running yet"
              }
              onStop={stopPortProcess}
              unavailableReason={
                environment.environment === null ? "Start the Linux machine to see the servers listening in it." : null
              }
            />
          }
          notice={
            portNotice !== null &&
            !portBrowser.session.tabs.some((tab) => tab.port === portNotice && tab.guest?.kind === "open") ? (
              <PortNotice
                port={portNotice}
                onOpen={() => openPort(portNotice)}
                onDismiss={() => setPortNotice(null)}
              />
            ) : null
          }
        />
      }
    />
  );

  /**
   * The account gate (see `src/ui/sign-in.tsx`'s `WorkspaceGate`): the workspace is the one
   * surface that needs an account. Landing, Projects and Connectors stay public — the visitor
   * can look at everything before deciding to sign in, which is the whole reason the gate is
   * on this surface and not on the app.
   *
   * The signed-out branch is derived here from a real `GET /auth/me`, never from a stored
   * token (`useAuth`), so a revoked session shows the sign-in screen instead of a workspace the
   * service would refuse on the first call.
   *
   * WHAT THIS DOES NOT GATE, stated rather than hidden: **the rendering only.** Everything
   * above this line still runs when signed out.
   *
   * - The Linux machine: `useEnvironmentBoot`/`useAutoBoot` boot on mount whatever the account
   *   state, because the landing page's project creation writes into the guest's `/workspace`
   *   and Projects reads it — both are public surfaces that need a machine. Not booting until
   *   sign-in would mean moving the boot below a gate the other surfaces can never open.
   * - The workspace's own hooks (`useAgentChat`, `useProjects`, `useWorkspaceFiles`, the port
   *   browser): they live here, not in `Dashboard`, so they are mounted whichever branch the
   *   gate takes. Gating them would mean splitting `App` into a signed-in shell and a signed-out
   *   one — a restructure of a 1500-line component that `tests/autoboot.test.ts` and
   *   `tests/inspector-agents-tab.test.tsx` inspect by source. Their cost is an idle hook tree
   *   (nothing polls until there is a machine and a surface asking); the machine and the
   *   conversation are what cost, and the machine boots either way for the public surfaces.
   */
  const auth = useAuth();
  const workspace = <WorkspaceGate auth={auth} workspace={workspaceSurface} />;

  // ---------------------------------------------------------------------------
  // Settings page: the one settings destination (§10). The provider and preview bodies
  // are the same components the old popover rendered — one implementation — and the
  // machine's facts are not here: System Status owns them, and this page links there.
  // ---------------------------------------------------------------------------
  const settingsPage = (
    <SettingsPage
      settings={settings.settings}
      onSettingsChange={settings.update}
      toolOptions={chat.availableTools}
      selectedTools={selectedTools ?? chat.availableTools.map((tool) => tool.name)}
      onToolsChange={(tools) => setToolSelectionBySession((current) => ({ ...current, [sessionKey]: tools }))}
      preview={previewSettings}
      editor={{
        preferences: editorPreferences,
        onChange: updateEditorPreferences,
        onReset: resetEditorPreferences,
      }}
      agents={{
        preferences: preferences.subagents,
        onChange: updateSubagentPreferences,
      }}
      theme={preferences.theme}
      onThemeChange={(theme) => updatePreferences({ theme })}
      preset={preferences.preset}
      onPresetChange={applyPreset}
      section={settingsSection}
      diagnostics={{
        health,
        environmentSummary: environmentSummaryText,
        support,
        environment: environment.snapshot,
        distro,
        statusInput,
        stage: environment.stage,
        busy: environment.busy,
        selfTest: environment.selfTest,
        selfTestBusy: environment.selfTestBusy,
        bootDurationMs: environment.bootDurationMs,
        error: environment.error,
        handset,
        onBoot: environment.boot,
        onSelfTest: environment.runSelfTest,
        onShutdown: environment.shutdown,
      }}
      version={__APP_VERSION__}
    />
  );

  // ---------------------------------------------------------------------------
  // Connectors (PRD 05): the user's MCP servers, their connections and the audit trail.
  // ---------------------------------------------------------------------------
  const connectorsPage = (
    <ConnectorsPage
      intent={connectorsIntent}
      sessionLabel={(id) =>
        id === "default" ? "Default conversation" : (projects.state.projects.find((project) => project.id === id)?.name ?? id)
      }
    />
  );

  // ---------------------------------------------------------------------------
  // Command palette (§16): every command maps to a real action, and commands that would
  // do nothing right now remove themselves (`available: false`).
  // (`paletteOpen` is declared above the workspace: its header has a palette button.)
  // ---------------------------------------------------------------------------

  const commands: CommandDef[] = useMemo(() => {
    return [
      { id: "new-project", label: "New project", group: "Create", run: () => { setSurface("landing"); } },
      {
        id: "open-templates",
        label: "Browse templates",
        group: "Create",
        run: navigateToTemplates,
      },
      { id: "go-landing", label: "Go to Home", group: "Navigate", run: () => { setSurface("landing"); } },
      { id: "go-projects", label: "Go to Projects", group: "Navigate", run: () => { setSurface("projects"); } },
      { id: "go-workspace", label: "Go to Workspace", group: "Navigate", run: () => { setSurface("workspace"); } },
      {
        id: "go-connectors",
        label: "Open Connectors",
        group: "Navigate",
        keywords: "mcp apps integrations plugins tools",
        run: () => openConnectors(),
      },
      { id: "go-settings", label: "Go to Settings", group: "Navigate", run: () => { navigateToSettings(null); } },
      {
        id: "go-settings-ai",
        label: "Open AI settings",
        group: "Navigate",
        keywords: "provider model key",
        run: () => navigateToSettings("ai"),
      },
      {
        id: "go-settings-preview",
        label: "Open preview settings",
        group: "Navigate",
        keywords: "port build directory",
        run: () => navigateToSettings("preview"),
      },
      { id: "go-diagnostics", label: "Open Settings diagnostics", group: "Navigate", run: navigateToDiagnostics },
      {
        id: "toggle-sidebar",
        label: preferences.sidebarCollapsed ? "Expand the sidebar" : "Collapse the sidebar",
        group: "View",
        shortcut: "Ctrl+B",
        run: () => updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed }),
      },
      {
        id: "toggle-inspector",
        label: preferences.inspectorOpen ? "Hide the inspector" : "Show the inspector",
        group: "View",
        run: () => updatePreferences({ inspectorOpen: !preferences.inspectorOpen }),
      },
      {
        id: "toggle-bottom-panel",
        label: preferences.bottomPanelOpen ? "Collapse the bottom panel" : "Show the bottom panel",
        group: "View",
        shortcut: "Ctrl+J",
        run: () => updatePreferences({ bottomPanelOpen: !preferences.bottomPanelOpen }),
      },
      ...WORKSPACE_PRESETS.map((candidate) => ({
        id: `preset-${candidate.kind}`,
        label: `Layout: ${candidate.name}`,
        group: "View",
        keywords: "workspace layout preset",
        run: () => applyPreset(candidate.kind),
      })),
      {
        id: "toggle-theme",
        label: preferences.theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme",
        group: "View",
        run: () => updatePreferences({ theme: preferences.theme === "dark" ? "light" : "dark" }),
      },
      {
        id: "reload-preview",
        label: "Reload the preview",
        group: "Workspace",
        available: preview.available,
        run: () => preview.refresh(lastSuccessful?.id),
      },
      {
        id: "open-files",
        label: "Open the file explorer",
        group: "Workspace",
        run: () => {
          updatePreferences({ inspectorOpen: true, inspectorTab: "files" });
          setSurface("workspace");
        },
      },
      {
        id: "open-changes",
        label: "Open the change explorer",
        group: "Workspace",
        run: () => {
          updatePreferences({ inspectorOpen: true, inspectorTab: "changes" });
          setSurface("workspace");
        },
      },
      {
        id: "open-build-output",
        label: "Open the build output",
        group: "Workspace",
        run: () => {
          updatePreferences({ bottomPanelOpen: true });
          setSurface("workspace");
        },
      },
    ];
  }, [preferences, preview.available, lastSuccessful?.id, navigateToTemplates, navigateToSettings, navigateToDiagnostics, applyPreset, updatePreferences, openConnectors]);

  useKeyboardShortcuts(
    useMemo(
      () => ({
        onPalette: () => setPaletteOpen((open) => !open),
        onToggleSidebar: () => updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed }),
        onToggleBottomPanel: () =>
          updatePreferences({ bottomPanelOpen: !preferences.bottomPanelOpen }),
      }),
      [preferences.sidebarCollapsed, preferences.bottomPanelOpen, updatePreferences],
    ),
  );

  // ---------------------------------------------------------------------------
  // The shell: the one sidebar (desktop column, or the sheet below `lg`), one surface right.
  // ---------------------------------------------------------------------------
  const renderSidebar = (presentation: "rail" | "sheet", close: () => void) => (
    <AppSidebar
      presentation={presentation}
      onDismiss={close}
      collapsed={preferences.sidebarCollapsed}
      onToggleCollapsed={() => updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed })}
      surface={surface}
      onNavigate={(target) => {
        if (target === "templates") navigateToTemplates();
        else setSurface(target);
      }}
      onOpenSettings={() => setSurface("settings")}
      onOpenPalette={() => setPaletteOpen(true)}
      onNewProject={() => setSurface("landing")}
      onWorkspaceTarget={openWorkspaceTarget}
      workspaceNav={workspaceNav}
      activeProjectName={activeProjectName}
      projectsUnavailable={!machineReady}
      theme={preferences.theme}
      onToggleTheme={() =>
        updatePreferences({ theme: preferences.theme === "dark" ? "light" : "dark" })
      }
      version={__APP_VERSION__}
      helpUrl="https://github.com/jymchng/larpable#readme"
      // The sidebar's account row is the same account as the workspace's gate: one `useAuth()`,
      // so signing in from the sidebar signs in here, and signing out from either is the same
      // revocation. `signInUnavailableFor` is the row's hint while the service reports no usable
      // provider — the same fact the sign-in screen prints in full.
      // Pressing Login opens the sign-in screen; it only leaves for Google when a provider is
      // actually usable. Redirecting regardless is what produced a bare
      // `{"error":"google_not_configured"}` page: the service answers that with JSON, and the
      // person is left staring at it with no way back. The screen explains the same fact in a
      // sentence and offers a retry.
      onSignIn={() => {
        if (googleAvailability(auth.providers).kind === "available") auth.signIn();
        else setSurface("workspace");
      }}
      signInUnavailable={signInUnavailableFor(auth.providers)}
      account={auth.user === null ? null : { name: auth.user.name, email: auth.user.email, picture: auth.user.picture }}
      onSignOut={auth.signOut}
    />
  );

  return (
    <WorkspaceServiceContext.Provider value={workspaceService}>
    <WorkspaceIntentsContext.Provider value={workspaceIntents}>
    <ConnectorServiceProvider service={connectorService} sessionId={sessionKey} onOpenConnectors={openConnectors}>
      <AppShell
        surface={surface}
        onNavigate={setSurface}
        sidebar={renderSidebar}
        sidebarSheetOpen={sidebarSheetOpen}
        onSidebarSheetOpenChange={setSidebarSheetOpen}
        landing={landing}
        projects={projectsPage}
        workspace={workspace}
        settings={settingsPage}
        connectors={connectorsPage}
      />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />
      {/* Outside the shell, not inside it: the toast stack is `fixed`, and a `fixed` child of a
          container with `overflow-x-clip` would be clipped by it. */}
      <ToastHost toasts={toast.toasts} onDismiss={toast.dismiss} onPause={toast.pause} onResume={toast.resume} />
    </ConnectorServiceProvider>
    </WorkspaceIntentsContext.Provider>
    </WorkspaceServiceContext.Provider>
  );
}
