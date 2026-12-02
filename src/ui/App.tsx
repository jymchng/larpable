import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { AppSidebar } from "@/ui/app-sidebar";
import { BottomPanel, BuildOutputView } from "@/ui/bottom-panel";
import { ChangeExplorer, deriveChanges } from "@/ui/change-explorer";
import { ChatPanel } from "@/ui/chat-panel";
import { downloadZip } from "@/ui/zip-export";
import { remapWorkspacePath } from "@/ui/file-operations";
import { type SlashCommand } from "@/ui/slash-commands";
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
import { ProjectsPage } from "@/ui/projects-page";
import { presetByKind, WORKSPACE_PRESETS } from "@/ui/workspace-presets";
import { readinessNoticeFor } from "@/ui/readiness";
import { DEFAULT_STAGE, stageFromSearch } from "@/ui/stage";
import { Dashboard } from "@/ui/dashboard";
import {
  DEFAULT_SURFACE,
  isSettingsSection,
  surfaceFromSearch,
  type SettingsSection,
  type SurfaceKind,
} from "@/ui/surface";
import { PreviewPane } from "@/ui/preview-pane";
import { SettingsPage } from "@/ui/settings-page";
import { overallHealth } from "@/ui/status-summary";
import type { StatusInput } from "@/ui/status-bar";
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
  // The tools receive the same objects the panes render: one build, one preview, one truth.
  const chat = useAgentChat({
    environment: environment.environment,
    settings: settings.settings,
    build: build.port,
    netlify: netlify.port,
    preview: preview.port,
    ...(selectedTools === null ? {} : { selectedTools }),
    connectors: connectorService,
    sessionId: sessionKey,
  });

  // Everything the app has to *announce* is a toast. `notifications.ts` derives one
  // notification per source from the objects above — the machine, the build, the preview, the
  // app server, the Netlify check — and names its colour; this hook raises whatever is new and
  // forgets whatever has gone quiet. The ownership matrix in `docs/toast.md` records, event by
  // event, which announcements are toasts and which are persistent state.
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

  // The terminal's own answer to "is my shell attached?", held here because the status facts
  // outlive the panel: the panel is a sibling in the layout and unmounts on the preview stage,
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
  // never drops a streaming reply, a build or the terminal.
  const [surface, setSurface] = useState<SurfaceKind>(initialSurface);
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

  // The prompt the landing page and the chat composer share: a prompt typed on the
  // landing page is already in the chat's composer when the workspace opens (§12.3).
  const [draft, setDraft] = useState("");

  // ---------------------------------------------------------------------------
  // The workspace's inspector: files, changes (§9). Machine health is in Settings diagnostics; the inspector inspects the project.
  // ---------------------------------------------------------------------------
  const files = useWorkspaceFiles({ environment: environment.environment });

  // The viewer's content, for the selected file. Read on selection, not cached: the
  // agent may rewrite the file between two selections.
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [manualEditedPaths, setManualEditedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [viewer, setViewer] = useState<{ text: string | null; note: string | null; loading: boolean; sizeBytes: number | null; imageUrl?: string | null }>({
    text: null,
    note: null,
    loading: false,
    sizeBytes: null,
    imageUrl: null,
  });
  const readToken = useRef(0);

  const openFile = useCallback(
    (path: string) => {
      setSelectedPath(path);
      setViewer({ text: null, note: null, loading: true, sizeBytes: null });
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
              sizeBytes: bytes.byteLength,
            });
            return;
          }
      const mime = imageMime(path);
      if (mime !== null) {
        const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
        setViewer({ text: null, note: null, loading: false, sizeBytes: bytes.byteLength, imageUrl: `data:${mime};base64,${btoa(binary)}` });
        return;
      }
          // A strict decoder refuses invalid UTF-8, which is the honest way to say
          // "this is not text": an image or a font renders as mangled characters.
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            if (readToken.current !== token) return;
            setViewer({ text, note: looksLikeText(path) ? null : "Read as text.", loading: false, sizeBytes: bytes.byteLength });
          } catch {
            if (readToken.current !== token) return;
            setViewer({
              text: null,
              note: `This file is not text (${String(bytes.byteLength)} bytes). The viewer shows text files only.`,
              loading: false,
              sizeBytes: bytes.byteLength,
            });
          }
        } catch (cause) {
          if (readToken.current !== token) return;
          setViewer({
            text: null,
            note: `The file could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
            loading: false,
            sizeBytes: null,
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
        // The failure is in projects.error and the surfaces print it.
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
  // landing page's curated section, the Projects directory, the sidebar's recent rows.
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
  const inspectorBodies = {
    files: (
      <FileExplorer
        tree={files.tree}
        changedPaths={new Set(files.changes.map((change) => change.path))}
        selectedPath={selectedPath}
        onSelect={openFile}
        onBackToTree={() => setSelectedPath(null)}
        unavailable={files.unavailable}
        error={files.error}
        onRefresh={files.refresh}
        onCreateFile={(path) => { void files.createFile(path).then(() => setSelectedPath(path)).catch((error: unknown) => toast.raise({ id: "file-create-failed", message: `Could not create file: ${String(error)}`, tone: "danger" })); }}
        onCreateFolder={(path) => { void files.createDirectory(path).catch((error: unknown) => toast.raise({ id: "folder-create-failed", message: `Could not create folder: ${String(error)}`, tone: "danger" })); }}
        onRename={(path, newPath) => { const name = newPath.split("/").at(-1) ?? newPath; void files.renamePath(path, name).then((renamed) => setSelectedPath((current) => remapWorkspacePath(current, path, renamed))).catch((error: unknown) => toast.raise({ id: "file-rename-failed", message: `Could not rename path: ${String(error)}`, tone: "danger" })); }}
        onDelete={(path) => { void files.deletePath(path).then(() => { if (selectedPath === path || selectedPath?.startsWith(`${path}/`)) setSelectedPath(null); }).catch((error: unknown) => toast.raise({ id: "file-delete-failed", message: `Could not delete path: ${String(error)}`, tone: "danger" })); }}
        onDuplicate={(path) => { void files.duplicatePath(path).catch((error: unknown) => toast.raise({ id: "file-duplicate-failed", message: `Could not duplicate path: ${String(error)}`, tone: "danger" })); }}
        onCopy={(path, destination) => { void files.copyPath(path, destination).catch((error: unknown) => toast.raise({ id: "file-copy-failed", message: `Could not copy path: ${String(error)}`, tone: "danger" })); }}
        onMove={(path, destination) => { void files.movePath(path, destination).then(() => setSelectedPath((current) => remapWorkspacePath(current, path, destination))).catch((error: unknown) => toast.raise({ id: "file-move-failed", message: `Could not move path: ${String(error)}`, tone: "danger" })); }}
        onDownloadFile={(path) => { void files.read(path).then((bytes) => { const url = URL.createObjectURL(new Blob([bytes.slice().buffer])); const link = document.createElement("a"); link.href = url; link.download = path.split("/").at(-1) ?? "download"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1_000); }).catch((error: unknown) => toast.raise({ id: "file-download-failed", message: `Could not download file: ${String(error)}`, tone: "danger" })); }}
        onDownloadFolderZip={(path) => { void files.readDirectory(path).then((archive) => downloadZip(`${path.split("/").at(-1) ?? "folder"}.zip`, archive)).catch((error: unknown) => toast.raise({ id: "folder-download-failed", message: `Could not download folder: ${String(error)}`, tone: "danger" })); }}
        onUpload={(directory, upload) => { void Promise.all(Array.from(upload).map(async (file) => ({ path: file.webkitRelativePath || file.name, bytes: new Uint8Array(await file.arrayBuffer()) }))).then((items) => files.uploadFiles(directory, items)).catch((error: unknown) => toast.raise({ id: "file-upload-failed", message: `Could not upload files: ${String(error)}`, tone: "danger" })); }}
        viewer={
          <FileViewer
            path={selectedPath}
            text={viewer.text}
            note={viewer.note}
            sizeBytes={viewer.sizeBytes}
            imageUrl={viewer.imageUrl}
            loading={viewer.loading}
            onDownload={(path) => { void files.read(path).then((bytes) => { const url = URL.createObjectURL(new Blob([bytes.slice().buffer])); const link = document.createElement("a"); link.href = url; link.download = path.split("/").at(-1) ?? "download"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1_000); }).catch((error: unknown) => toast.raise({ id: "file-download-failed", message: `Could not download file: ${String(error)}`, tone: "danger" })); }}
            onSave={async (path, expectedText, content) => { await files.saveText(path, expectedText, content); setManualEditedPaths((paths) => new Set([...paths, path])); openFile(path); }}
            onReload={openFile}
            manualChange={selectedPath !== null && manualEditedPaths.has(selectedPath)}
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
  // The landing page (§4).
  // ---------------------------------------------------------------------------
  const landing = (
    <Landing
      draft={draft}
      onDraftChange={setDraft}
      onSubmitPrompt={createFromPrompt}
      onCreateTemplate={createFromTemplate}
      onOpenProject={openProjectFromList}
      onRenameProject={renameProjectFromLists}
      onRemoveProject={removeProjectFromLists}
      onViewAllProjects={() => setSurface("projects")}
      projects={sortedProjects}
      projectsBusy={projects.busy}
      projectsUnavailable={!machineReady}
      projectsError={projects.error}
      readinessNotice={readinessNotice}
      onOpenDiagnostics={navigateToDiagnostics}
      onOpenProviderSettings={() => navigateToSettings("ai")}
      composerBusy={chat.state.running}
    />
  );

  // ---------------------------------------------------------------------------
  // The Projects directory: the one canonical project manager (§5.2). The landing
  // page's cards and the sidebar's recent rows read the same store; this page owns CRUD.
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
  const workspace = (
    <Dashboard
      version={__APP_VERSION__}
      environment={environment.snapshot}
      initialStage={initialStage}
      terminalRequest={terminalRequest}
      onOpenSettings={() => navigateToSettings("ai")}
      splitOverride={preset?.chatBasis}
      // The workspace as a place: project context, appearance, and the utilities the
      // mobile header cannot carry. Every value is the same one the other surfaces read.
      projects={sortedProjects}
      activeProjectId={projects.state.active?.id ?? null}
      activeProjectName={activeProjectName}
      projectsBusy={projects.busy}
      projectsUnavailable={!machineReady}
      onOpenProject={openProjectFromList}
      onNewProject={() => setSurface("landing")}
      onOpenProjects={() => setSurface("projects")}
      theme={preferences.theme}
      onToggleTheme={() =>
        updatePreferences({ theme: preferences.theme === "dark" ? "light" : "dark" })
      }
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
      chat={
        <ChatPanel
          state={chat.state}
          sessionId={sessionKey}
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
          onSlashCommand={(command: SlashCommand) => {
            switch (command.id) {
              case "clear":
              case "new":
                chat.reset();
                setDraft("");
                break;
              case "stop":
                chat.stop();
                break;
              case "help":
                // The composer renders the catalog locally; help must not consume an agent turn.
                break;
              case "settings":
              case "model":
              case "tools":
                navigateToSettings("ai");
                break;
              case "agent":
                chat.send("Explain the agent's available capabilities and which tools are enabled in this session.");
                break;
              case "status":
                navigateToDiagnostics();
                break;
              case "preview":
                setSurface("workspace");
                preview.refresh(lastSuccessful?.id);
                break;
              case "files":
                updatePreferences({ inspectorOpen: true, inspectorTab: "files" });
                setSurface("workspace");
                break;
              case "changes":
                updatePreferences({ inspectorOpen: true, inspectorTab: "changes" });
                setSurface("workspace");
                break;
              case "build":
                updatePreferences({ bottomPanelOpen: true });
                setSurface("workspace");
                build.run();
                break;
              case "terminal":
                setTerminalRequest((request) => request + 1);
                setSurface("workspace");
                break;
              case "theme":
                updatePreferences({ theme: preferences.theme === "dark" ? "light" : "dark" });
                break;
              case "export": {
                void (async () => {
                  try {
                    const entries = files.entries.filter((entry) => entry.kind === "file");
                    const archiveFiles = await Promise.all(entries.map(async ({ path }) => ({ path, bytes: await files.read(path) })));
                    const name = projects.state.active?.name ?? "project";
                    downloadZip(`${name.replace(/[^A-Za-z0-9._-]+/g, "-")}.zip`, archiveFiles);
                    toast.raise({ id: "project-exported", message: `Downloaded ${archiveFiles.length} project files as ZIP.`, tone: "success" });
                  } catch (error) {
                    toast.raise({ id: "project-export-failed", message: `Could not export project: ${error instanceof Error ? error.message : String(error)}`, tone: "danger" });
                  }
                })();
                break;
              }
              case "retry":
                chat.send("Try the previous request again using the current project state. This is a new model attempt, not an exact replay.");
                break;
              case "undo":
                chat.send("Attempt to undo the agent's most recent project change after inspecting the current state; report if it cannot be done. This is not a guaranteed rollback.");
                break;
              case "compact":
                chat.send("Summarize and compact the conversation context so far.");
                break;
              case "explain":
                chat.send("Explain the current project and conversation context.");
                break;
            }
          }}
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
  // The shell: sidebar left, one surface right, switcher strip on a phone.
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
    <ConnectorServiceProvider service={connectorService} sessionId={sessionKey} onOpenConnectors={openConnectors}>
      <AppShell
        surface={surface}
        onNavigate={setSurface}
        sidebar={sidebar}
        landing={landing}
        projects={projectsPage}
        workspace={workspace}
        settings={settingsPage}
        connectors={connectorsPage}
      />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />
      {/* Outside the shell, not inside it: the toast stack is `fixed`, and a `fixed` child of a
          container with `overflow-x-clip` would be clipped by it. */}
      <ToastHost toasts={toast.toasts} onDismiss={toast.dismiss} />
    </ConnectorServiceProvider>
  );
}
