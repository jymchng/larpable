import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PanelRightClose, PanelRightOpen } from "lucide-react";

import { DEFAULT_WORKSPACE_PATH } from "@/env/default-project";
import { summarizeDistro } from "@/env/distro";
import { distroAssetsQueryOptions } from "@/env/queries";
import { applySupportSimulation, detectSupport } from "@/env/support";
import { AppShell } from "@/ui/app-shell";
import { AppSidebar } from "@/ui/app-sidebar";
import { BottomPanel, BuildOutputView } from "@/ui/bottom-panel";
import { ChangeExplorer } from "@/ui/change-explorer";
import { ChatPanel } from "@/ui/chat-panel";
import { CommandPalette, type CommandDef } from "@/ui/command-palette";
import { ToastHost } from "@/ui/components/toast";
import { IconButton } from "@/ui/components/icon-button";
import { FileExplorer, FileViewer, FILE_VIEWER_LIMIT_BYTES } from "@/ui/file-explorer";
import { InspectorPanel } from "@/ui/inspector-panel";
import { Landing } from "@/ui/landing";
import { detectHandset } from "@/ui/mobile";
import {
  applyTheme,
  DEFAULT_PREFERENCES,
  loadPreferences,
  savePreferences,
  type WorkspacePreferences,
} from "@/ui/preferences";
import { deriveProjectName, uniqueName } from "@/ui/project-naming";
import { presetByKind, WORKSPACE_PRESETS } from "@/ui/workspace-presets";
import { DEFAULT_STAGE, stageFromSearch } from "@/ui/stage";
import { Dashboard } from "@/ui/dashboard";
import { EnvironmentPanel } from "@/ui/environment-panel";
import { PreviewPane } from "@/ui/preview-pane";
import { SettingsPage } from "@/ui/settings-page";
import { SettingsPanel } from "@/ui/settings-panel";
import { StatusFacts } from "@/ui/status-bar-view";
import type { StatusInput } from "@/ui/status-bar";
import { DEFAULT_SURFACE, surfaceFromSearch, type SurfaceKind } from "@/ui/surface";
import type { TemplateDef } from "@/ui/templates";
import { TerminalPanel } from "@/ui/terminal-panel";
import { NO_TERMINAL, type TerminalStatus } from "@/ui/terminal-connection";
import { useAgentChat } from "@/ui/use-agent-chat";
import { useAutoBoot } from "@/ui/use-autoboot";
import { useBuild } from "@/ui/use-build";
import { useEnvironmentBoot } from "@/ui/use-environment";
import { useAppPreview } from "@/ui/use-app-preview";
import { useKeyboardShortcuts } from "@/ui/use-shortcuts";
import { useLlmSettings } from "@/ui/use-llm-settings";
import { usePreviewSettings } from "@/ui/use-preview-settings";
import { useWorkspaceFiles } from "@/ui/use-workspace-files";
import { useNotifications } from "@/ui/use-notifications";
import { useNetlify } from "@/ui/use-netlify";
import { usePreview } from "@/ui/use-preview";
import { useProjects } from "@/ui/use-projects";
import { useToast } from "@/ui/use-toast";
import { looksLikeText } from "@/ui/files-tree";
import { describeEnvironment } from "@/env/status";
import type { WorkspacePresetKind } from "@/ui/preferences";

/**
 * Container: owns the async reads, the booted environment, the UI preferences and the
 * three surfaces, and hands plain values down. Keeping that here is what lets `Dashboard`,
 * `Landing`, `SettingsPage` and the shell stay deterministic in tests.
 *
 * The redesign (prds/02-ui-transformation-prd.md) keeps every existing wiring — machine,
 * preview, build, agent, projects, toasts — and adds the application surfaces around it:
 * the landing page (§4), the inspector (§9), the bottom panel (§10), the settings page
 * (§13), the command palette (§16) and the persisted preferences (§17.5).
 */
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
  // Projects: the manager, the store that remembers them and the autosave watcher, bound to
  // the booted machine. Null until boot, because a project is files in `/workspace` and there
  // is no `/workspace` before the kernel is up — the hook says so rather than listing nothing.
  const projects = useProjects({ environment: environment.environment });
  const activeProjectName = projects.state.active?.name ?? null;
  // The build: one controller per machine, behind the warm-runtime gate, publishing into the
  // pane's strip and the status bar. Its successful id is what the preview publishes, so the
  // frame always shows exactly the bytes that were built.
  const build = useBuild({
    environment: environment.environment,
    onBuilt: (result) => preview.refresh(result.id),
  });
  // The agent's Netlify tool validates against the last successful build, read at call time;
  // the run's own verdict is what the status bar's Netlify segment renders.
  const netlify = useNetlify({
    environment: environment.environment,
    lastBuild: () => build.port?.lastSuccessfulBuild() ?? null,
  });
  // The tools receive the same objects the panes render: one build, one preview, one truth.
  const chat = useAgentChat({
    environment: environment.environment,
    settings: settings.settings,
    build: build.port,
    netlify: netlify.port,
    preview: preview.port,
  });

  // Everything the app has to *announce* is a toast. `notifications.ts` derives one
  // notification per source from the objects above — the machine, the build, the preview, the
  // app server, the Netlify check — and names its colour; this hook raises whatever is new and
  // forgets whatever has gone quiet.
  const toast = useToast();
  useNotifications(toast.raise, {
    environment: environment.snapshot,
    bootStage: environment.stage,
    build: build.status,
    preview: preview.phase,
    app: appPreview.state,
    netlify: netlify.status,
  });

  const distroQuery = useQuery(distroAssetsQueryOptions);
  const distro = summarizeDistro(
    distroQuery.data ?? null,
    distroQuery.error ? distroQuery.error.message : null,
  );

  // The terminal's own answer to "is my shell attached?", held here because the debug popover
  // outlives the panel: the panel is a sibling in the layout and unmounts on the preview stage,
  // and a fact that vanished with it would be worse than no fact.
  const [terminalStatus, setTerminalStatus] = useState<TerminalStatus>(NO_TERMINAL);

  // ---------------------------------------------------------------------------
  // Preferences (UI PRD §17.5): theme, sidebar, workspace layout, inspector, bottom
  // panel. One storage key; the pre-paint script in index.html reads the same key, so
  // the first render already has the right palette.
  // ---------------------------------------------------------------------------
  const [preferences, setPreferences] = useState<WorkspacePreferences>(() => {
    if (typeof window === "undefined") return { ...DEFAULT_PREFERENCES };
    try {
      return loadPreferences(window.localStorage);
    } catch {
      return { ...DEFAULT_PREFERENCES };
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
  // never drops a streaming reply, a build or the terminal (§3, §7.8).
  const [surface, setSurface] = useState<SurfaceKind>(initialSurface);

  // Templates navigation: the landing page, scrolled to the gallery. The scroll respects
  // reduced motion by asking the media query first (§14.7).
  const navigateToTemplates = useCallback(() => {
    setSurface("landing");
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.requestAnimationFrame(() => {
      document
        .getElementById("template-gallery")
        ?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    });
  }, []);

  // The prompt the landing page and the chat composer share: a prompt typed on the
  // landing page is already in the chat's composer when the workspace opens (§12.3).
  const [draft, setDraft] = useState("");

  // ---------------------------------------------------------------------------
  // The workspace's inspector: files, changes, environment, diagnostics (§9).
  // ---------------------------------------------------------------------------
  const files = useWorkspaceFiles({ environment: environment.environment });

  // The viewer's content, for the selected file. Read on selection, not cached: the
  // agent may rewrite the file between two selections.
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ text: string | null; note: string | null; loading: boolean }>({
    text: null,
    note: null,
    loading: false,
  });
  const readToken = useRef(0);

  const openFile = useCallback(
    (path: string) => {
      setSelectedPath(path);
      setViewer({ text: null, note: null, loading: true });
      const token = readToken.current + 1;
      readToken.current = token;
      void (async () => {
        try {
          const bytes = await files.read(path);
          if (readToken.current !== token) return;
          if (bytes.byteLength > FILE_VIEWER_LIMIT_BYTES) {
            setViewer({
              text: null,
              note: `This file is ${(bytes.byteLength / 1024).toFixed(0)} KB — too large for the read-only viewer. Read it in the terminal instead.`,
              loading: false,
            });
            return;
          }
          // A strict decoder refuses invalid UTF-8, which is the honest way to say
          // "this is not text": an image or a font renders as mangled characters.
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            if (readToken.current !== token) return;
            setViewer({ text, note: looksLikeText(path) ? null : "Read as text.", loading: false });
          } catch {
            if (readToken.current !== token) return;
            setViewer({
              text: null,
              note: `This file is not text (${String(bytes.byteLength)} bytes). The viewer shows text files only.`,
              loading: false,
            });
          }
        } catch (cause) {
          if (readToken.current !== token) return;
          setViewer({
            text: null,
            note: `The file could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
            loading: false,
          });
        }
      })();
    },
    [files],
  );

  // ---------------------------------------------------------------------------
  // Creation flow (§12): a prompt becomes a project whose name is derived from the
  // prompt and never overwrites another; then the workspace opens and the agent starts
  // when the machine is ready — otherwise the prompt waits in the composer, visibly.
  // ---------------------------------------------------------------------------
  const createFromPrompt = useCallback(
    (prompt: string) => {
      const name = uniqueName(deriveProjectName(prompt), projects.state.projects.map((p) => p.name));
      void projects.create(name).then(() => {
        setSurface("workspace");
        if (!chat.blocked && chat.problem === null) {
          setDraft("");
          chat.send(prompt);
        } else {
          setDraft(prompt);
          toast.raise({
            id: "creation-wait",
            message:
              "Project created. The agent starts as soon as Linux is ready — press send in the chat to begin.",
            tone: "info",
          });
        }
      }).catch(() => {
        // The failure is in projects.error and the landing page prints it.
      });
    },
    [projects, chat, toast],
  );

  const createFromTemplate = useCallback(
    (template: TemplateDef) => {
      const name = uniqueName(deriveProjectName(template.name), projects.state.projects.map((p) => p.name));
      void projects.create(name).then(() => {
        setSurface("workspace");
        setDraft(template.prompt);
        toast.raise({
          id: "template-created",
          message: `Created “${name}”. The template's starting brief is in the composer — edit it, then send.`,
          tone: "success",
        });
      }).catch(() => {
        // The failure is in projects.error and the landing page prints it.
      });
    },
    [projects, toast],
  );

  const openProjectFromList = useCallback(
    (id: string) => {
      void projects.open(id).then(() => setSurface("workspace")).catch(() => {
        // The failure is in projects.error and the landing page prints it.
      });
    },
    [projects],
  );

  // Projects newest-first, the landing page's and sidebar's shared order (§5.3).
  const sortedProjects = useMemo(
    () => [...projects.state.projects].sort((a, b) => b.updatedAt - a.updatedAt),
    [projects.state.projects],
  );

  // ---------------------------------------------------------------------------
  // Shared status pieces.
  // ---------------------------------------------------------------------------
  const machineReady = environment.snapshot.status === "ready";
  const environmentSummaryText = describeEnvironment(environment.snapshot);
  const environmentNote = machineReady
    ? null
    : support.ok
      ? "Linux is starting — the agent builds as soon as the environment is ready."
      : "This browser cannot boot the Linux environment; the agent needs it to build anything.";

  // Every segment is derived from an object that owns the fact: the environment snapshot,
  // the build status the build hook publishes, the Netlify verdict the Netlify port
  // reported for the last run, the preview controller's own phase, and the terminal's
  // connection state.
  const statusInput: StatusInput = {
    environment: environment.snapshot,
    project: { name: activeProjectName, root: DEFAULT_WORKSPACE_PATH },
    build: build.status,
    netlify: netlify.status,
    preview: preview.phase,
    terminal: terminalStatus,
  };

  const environmentBody = (
    <EnvironmentPanel
      support={support}
      snapshot={environment.snapshot}
      stage={environment.stage}
      busy={environment.busy}
      selfTest={environment.selfTest}
      selfTestBusy={environment.selfTestBusy}
      bootDurationMs={environment.bootDurationMs}
      error={environment.error}
      handset={handset}
      compact
      onBoot={environment.boot}
      onSelfTest={environment.runSelfTest}
      onShutdown={environment.shutdown}
    />
  );

  // ---------------------------------------------------------------------------
  // Inspector bodies (§9). Each one comes from the object that owns its facts.
  // ---------------------------------------------------------------------------
  const inspectorBodies = {
    files: (
      <FileExplorer
        tree={files.tree}
        changedPaths={new Set(files.changes.map((change) => change.path))}
        selectedPath={selectedPath}
        onSelect={openFile}
        unavailable={files.unavailable}
        error={files.error}
        onRefresh={files.refresh}
        viewer={
          <FileViewer
            path={selectedPath}
            text={viewer.text}
            note={viewer.note}
            loading={viewer.loading}
          />
        }
      />
    ),
    changes: (
      <ChangeExplorer
        entries={chat.state.entries}
        observedPaths={files.changes.map((change) => change.path)}
      />
    ),
    environment: (
      <div className="space-y-2">
        <p data-testid="inspector-environment-sentence" className="font-mono text-[11.5px]">
          {environmentSummaryText}
        </p>
        {environmentBody}
      </div>
    ),
    diagnostics: (
      <div className="space-y-2">
        <StatusFacts input={statusInput} />
        {support.problems.length > 0 ? (
          <ul data-testid="inspector-support-problems" className="space-y-1">
            {support.problems.map((problem) => (
              <li key={problem} className="text-muted-foreground text-[11.5px]">
                {problem}
              </li>
            ))}
          </ul>
        ) : null}
        {distro !== null ? (
          <p className="text-muted-foreground text-[11.5px]">
            Linux image: <span className="font-mono">{distro.head}</span> — {distro.detail}
          </p>
        ) : null}
      </div>
    ),
  };

  // ---------------------------------------------------------------------------
  // The bottom panel (§10): the build's own record and the same diagnostics, in the
  // workspace's technical view. The terminal keeps its existing home in the chat pane —
  // a deliberate deviation, documented in docs/ui-redesign.md.
  // ---------------------------------------------------------------------------
  const [bottomTab, setBottomTab] = useState<"build" | "diagnostics">("build");
  const lastSuccessful = build.port?.lastSuccessfulBuild() ?? null;
  const bottomPanel = (
    <BottomPanel
      tab={bottomTab}
      onTabChange={setBottomTab}
      onCollapse={() => updatePreferences({ bottomPanelOpen: false })}
      build={
        <BuildOutputView
          status={build.status}
          lastSuccessful={lastSuccessful}
          packageManager={build.port?.packageManager ?? null}
        />
      }
      diagnostics={<StatusFacts input={statusInput} />}
    />
  );

  // ---------------------------------------------------------------------------
  // The landing page (§4).
  // ---------------------------------------------------------------------------
  const landing = (
    <Landing
      draft={draft}
      onDraftChange={setDraft}
      onSubmitPrompt={createFromPrompt}
      onCreateTemplate={createFromTemplate}
      onOpenProject={openProjectFromList}
      onRenameProject={(id, name) => void projects.rename(id, name)}
      onRemoveProject={(id) => void projects.remove(id)}
      projects={sortedProjects}
      projectsBusy={projects.busy}
      projectsUnavailable={!machineReady}
      projectsError={projects.error}
      environmentNote={environmentNote}
      composerBusy={chat.state.running}
    />
  );

  // ---------------------------------------------------------------------------
  // The workspace: the existing dashboard, now with the inspector and the bottom panel,
  // laid out per the chosen preset (§6.3).
  // ---------------------------------------------------------------------------
  const preset = presetByKind(preferences.preset);
  const workspace = (
    <Dashboard
      version={__APP_VERSION__}
      support={support}
      environment={environment.snapshot}
      initialStage={initialStage}
      distro={distro}
      boot={{
        busy: environment.busy,
        stage: environment.stage,
        error: environment.error,
        onRetry: environment.boot,
      }}
      statusFacts={<StatusFacts input={statusInput} />}
      splitOverride={preset?.chatBasis}
      inspectorButton={
        <IconButton
          testId="inspector-toggle"
          label={preferences.inspectorOpen ? "Hide the inspector" : "Show the inspector"}
          hint="Files, changes and diagnostics"
          tone="nav"
          aria-pressed={preferences.inspectorOpen}
          onClick={() => updatePreferences({ inspectorOpen: !preferences.inspectorOpen })}
        >
          {preferences.inspectorOpen ? <PanelRightClose aria-hidden="true" /> : <PanelRightOpen aria-hidden="true" />}
        </IconButton>
      }
      inspector={
        preferences.inspectorOpen ? (
          <InspectorPanel
            tab={preferences.inspectorTab}
            onTabChange={(tab) => updatePreferences({ inspectorTab: tab })}
            bodies={inspectorBodies}
            onClose={() => updatePreferences({ inspectorOpen: false })}
          />
        ) : undefined
      }
      bottomPanel={preferences.bottomPanelOpen ? bottomPanel : undefined}
      settings={
        <SettingsPanel
          settings={settings.settings}
          onChange={settings.update}
          preview={previewSettings}
          problem={null}
        />
      }
      chat={
        <ChatPanel
          state={chat.state}
          onSend={chat.send}
          onStop={chat.stop}
          // `problem` is a *setting* gap (no key, no model) and is printed under the prompt;
          // `blockedReason` is the machine's half, which is a toast and only reaches the layout
          // as the send button's tooltip (user request: "DO NOT DUPLICATE: YOU ALREADY HAVE A
          // TOAST").
          unavailableReason={chat.problem}
          blocked={chat.blocked}
          blockedReason={chat.blockedReason}
          draft={draft}
          onDraftChange={setDraft}
        />
      }
      environmentPanel={
        <EnvironmentPanel
          support={support}
          snapshot={environment.snapshot}
          stage={environment.stage}
          busy={environment.busy}
          selfTest={environment.selfTest}
          selfTestBusy={environment.selfTestBusy}
          bootDurationMs={environment.bootDurationMs}
          error={environment.error}
          handset={handset}
          // It is the body of the debug popover, so it drops its own card framing and keeps
          // the controls.
          compact
          onBoot={environment.boot}
          onSelfTest={environment.runSelfTest}
          onShutdown={environment.shutdown}
        />
      }
      terminal={
        <TerminalPanel
          ready={environment.snapshot.status === "ready"}
          cwd={DEFAULT_WORKSPACE_PATH}
          openShell={environment.openShell}
          unavailableReason={environment.error}
        />
      }
      preview={
        <PreviewPane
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
        />
      }
    />
  );

  // ---------------------------------------------------------------------------
  // Settings page (§13): the existing provider and preview bodies, plus theme, layout
  // and the environment's facts.
  // ---------------------------------------------------------------------------
  const settingsPage = (
    <SettingsPage
      settings={settings.settings}
      onSettingsChange={settings.update}
      preview={previewSettings}
      theme={preferences.theme}
      onThemeChange={(theme) => updatePreferences({ theme })}
      preset={preferences.preset}
      onPresetChange={applyPreset}
      environmentBody={environmentBody}
      environmentSummary={environmentSummaryText}
      support={support}
      distro={distro}
      bootDurationMs={environment.bootDurationMs}
      version={__APP_VERSION__}
    />
  );

  // ---------------------------------------------------------------------------
  // Command palette (§16): every command maps to a real action, and commands that would
  // do nothing right now remove themselves (`available: false`).
  // ---------------------------------------------------------------------------
  const [paletteOpen, setPaletteOpen] = useState(false);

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
      { id: "go-workspace", label: "Go to Workspace", group: "Navigate", run: () => { setSurface("workspace"); } },
      { id: "go-settings", label: "Go to Settings", group: "Navigate", run: () => { setSurface("settings"); } },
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
        id: "open-environment",
        label: "Open environment information",
        group: "Workspace",
        run: () => {
          updatePreferences({ inspectorOpen: true, inspectorTab: "environment" });
          setSurface("workspace");
        },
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
    ];
  }, [preferences, preview.available, lastSuccessful?.id, navigateToTemplates, applyPreset, updatePreferences]);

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
  // The shell (§3): sidebar left, one surface right, switcher strip on a phone.
  // ---------------------------------------------------------------------------
  const sidebar = (
    <AppSidebar
      collapsed={preferences.sidebarCollapsed}
      onToggleCollapsed={() => updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed })}
      surface={surface}
      onNavigate={(target) => {
        if (target === "templates") navigateToTemplates();
        else setSurface(target);
      }}
      onNewProject={() => setSurface("landing")}
      onOpenProject={openProjectFromList}
      projects={sortedProjects}
      activeProjectId={projects.state.active?.id ?? null}
      projectsUnavailable={!machineReady}
      theme={preferences.theme}
      onToggleTheme={() =>
        updatePreferences({ theme: preferences.theme === "dark" ? "light" : "dark" })
      }
      version={__APP_VERSION__}
      helpUrl="https://github.com/jymchng/larpable#readme"
    />
  );

  return (
    <>
      <AppShell
        surface={surface}
        onNavigate={setSurface}
        sidebar={sidebar}
        landing={landing}
        workspace={workspace}
        settings={settingsPage}
      />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />
      {/* Outside the shell, not inside it: the toast stack is `fixed`, and a `fixed` child of a
          container with `overflow-x-clip` would be clipped by it. */}
      <ToastHost toasts={toast.toasts} onDismiss={toast.dismiss} />
    </>
  );
}
