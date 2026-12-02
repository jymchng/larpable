# Larpable — First-Class Composer & Workspace Explorer

**Project:** Larpable
**Components:** Composer, Filesystem, Explorer, Editor
**Runtime:** Unkernel
**Language:** TypeScript
**Architecture:** Browser-native, event-driven, workspace-centric
**Status:** Implementation specification

---

# 1. Vision

Transform Larpable's Composer and Filesystem Explorer into first-class development interfaces.

The Composer must become the central interface through which users communicate with the coding agent, provide context, reference files, attach resources, issue commands, and control agent execution.

The Explorer must become a complete, responsive interface to the actual Linux filesystem running inside Unkernel. It must support browsing, editing, creating, moving, deleting, uploading, downloading, searching, and inspecting project files.

Both components must operate on the same live workspace.

The fundamental principle:

**The Composer communicates with the workspace. The Explorer exposes the workspace. Unkernel owns the filesystem.**

Do not introduce an independent browser-side project filesystem.

# 2. Existing Architecture

The implementation agent MUST inspect the current repository before making changes.

Relevant existing components include:

- `src/ui/prompt-composer.tsx`
- `src/ui/chat-panel.tsx`
- `src/ui/file-explorer.tsx`
- `src/ui/use-workspace-files.ts`
- `src/ui/file-operations.ts`
- `src/ui/files-tree.ts`
- `src/ui/change-explorer.tsx`
- `src/agent/tools/fs.ts`
- `src/agent/tools/index.ts`
- `src/agent/tools/types.ts`
- `src/env/execution.ts`
- `src/env/unkernel-environment.ts`
- `src/ui/dashboard.tsx`
- `src/ui/App.tsx`

Current architectural characteristics:

1. The landing page and workspace share a prompt draft.
2. The agent accesses files through filesystem tools.
3. The environment exposes filesystem operations through `ExecutionEnvironment`.
4. `/workspace` is backed by Unkernel's filesystem bridge.
5. The guest and host see the same mounted filesystem.
6. The Explorer already has a file tree, viewer/editor functionality, and file-operation callbacks.
7. Workspace file changes are currently inferred from successive filesystem listings.
8. The Composer is currently text-oriented and does not provide a complete development-context interface.

Preserve existing working capabilities. Extend and consolidate them instead of replacing them with parallel implementations.

# 3. Product Goals

## Composer

- A unified, persistent conversation composer.
- Rich prompt editing.
- File and directory attachments.
- Workspace-aware file references.
- Drag-and-drop support.
- Slash commands.
- Context management.
- Model and execution controls where supported by existing provider architecture.
- Agent run controls.
- Queued messages.
- Clear representation of attached context.
- Responsive desktop and mobile experiences.

## Explorer

- Full visibility into the actual Unkernel workspace.
- Fast directory navigation.
- File creation and editing.
- File and directory operations.
- Search and filtering.
- Multi-selection and bulk operations.
- Upload and download.
- File previews.
- Change tracking.
- Git-aware information where available.
- Context handoff into the Composer.
- Real-time synchronization with agent and terminal operations.

## Shared

- One filesystem source of truth.
- Consistent workspace-relative paths.
- Immediate synchronization between surfaces.
- No stale file content.
- No duplicated project state.
- No interruption of running agent sessions when switching surfaces.

# 4. Core Architecture

## 4.1 Unkernel Owns the Filesystem

The guest filesystem is authoritative.

```text
                    LARPABLE
                       |
          +------------+------------+
          |                         |
      COMPOSER                  EXPLORER
          |                         |
          |                         |
          +------------+------------+
                       |
               WORKSPACE SERVICES
                       |
          +------------+------------+
          |            |            |
       File API     File Events   Search API
          |            |            |
          +------------+------------+
                       |
              ExecutionEnvironment
                       |
                    UNKERNEL
                       |
                 /workspace
                       |
              Shared MemoryFs Mount
                       |
              Persistent Guest Disk
```

The Explorer must never maintain an independent authoritative copy of files.

The Composer must never maintain an independent authoritative copy of files.

All reads and writes must ultimately go through the existing environment abstraction.

## 4.2 Workspace Service

Introduce or consolidate a typed workspace service.

Its responsibility is to provide a consistent application-level API for workspace operations.

Suggested interface:

```typescript
interface WorkspaceService {
  list(path?: string): Promise<FileEntry[]>;

  stat(path: string): Promise<FileStat>;

  read(path: string): Promise<Uint8Array>;

  readText(path: string): Promise<string>;

  write(
    path: string,
    content: Uint8Array,
    options?: WriteOptions,
  ): Promise<void>;

  createFile(path: string): Promise<void>;

  createDirectory(path: string): Promise<void>;

  rename(path: string, destination: string): Promise<void>;

  move(path: string, destination: string): Promise<void>;

  copy(path: string, destination: string): Promise<void>;

  delete(path: string): Promise<void>;

  search(
    query: string,
    options?: SearchOptions,
  ): Promise<SearchResult[]>;

  subscribe(
    listener: WorkspaceEventListener,
  ): () => void;
}
```

This is a conceptual contract, not permission to duplicate existing filesystem functionality.

Reuse existing environment and file-operation abstractions wherever possible.

The service must:

- Enforce workspace-root confinement.
- Normalize workspace-relative paths.
- Reject path traversal.
- Handle unavailable environments.
- Return typed errors.
- Support cancellation for long-running operations.
- Publish filesystem events after successful mutations.
- Never report a successful mutation before the underlying operation succeeds.

## 4.3 Workspace Events

Introduce a shared event model for filesystem mutations.

```typescript
type WorkspaceEvent =
  | { type: "file.created"; path: string }
  | { type: "file.updated"; path: string }
  | { type: "file.deleted"; path: string }
  | { type: "file.renamed"; from: string; to: string }
  | { type: "file.moved"; from: string; to: string }
  | { type: "directory.created"; path: string }
  | { type: "directory.deleted"; path: string }
  | { type: "workspace.refreshed" };
```

Events must be emitted for operations originating from:

- Explorer actions.
- The Composer's attachments or workspace actions.
- Agent filesystem tools.
- Terminal commands.
- Build and installation processes.
- External processes running inside Unkernel.

Important: agent and terminal changes may occur without passing through the UI workspace service.

Therefore, event notifications alone are insufficient.

Retain filesystem reconciliation through refreshes, polling, or a proven guest-side filesystem watcher. Use events for immediate application-originated changes and reconciliation for changes made elsewhere.

The Explorer must converge on the actual filesystem state.

# 5. First-Class Composer

## 5.1 Product Definition

The Composer is the primary interaction surface of Larpable.

It should feel like a modern AI coding environment rather than a basic textarea with a Send button.

It must support:

- Natural-language instructions.
- Multi-line prompts.
- File references.
- File attachments.
- Directory attachments.
- Drag-and-drop.
- Slash commands.
- Context inspection.
- Queued messages.
- Run cancellation.
- Follow-up instructions.
- Agent execution states.

The landing-page Composer and workspace Composer must remain one logical component and share the same draft state.

Do not introduce separate composer implementations with different behaviour.

## 5.2 Composer Layout

Recommended structure:

```text
+------------------------------------------------------+
|                                                      |
|  Attached context                                    |
|  [ App.tsx ] [ src/components/ ] [ screenshot.png ]  |
|                                                      |
|  Describe the changes you want to make...            |
|                                                      |
|                                                      |
|  +------------------------------------------------+  |
|  | + Attach   / Commands     Context: 4 files      |  |
|  |                                                |  |
|  |                         [Send]  |  |
|  +------------------------------------------------+  |
|                                                      |
+------------------------------------------------------+
```

The interface should be compact, visually polished, and responsive.

The Composer must not consume excessive vertical space.

It must grow with content within a configurable maximum height, then scroll internally.

## 5.3 Draft Management

A draft belongs to the active project conversation.

Requirements:

- Preserve draft text while navigating workspace surfaces.
- Preserve attached context while navigating workspace surfaces.
- Preserve drafts when an agent run starts.
- Never silently discard unsent content.
- Restore the draft when returning to the Composer.
- Clear the submitted draft only after successful submission.
- Support editing queued messages.
- Support clearing the draft with explicit user intent.

Landing and workspace flows must continue to share the same draft lifecycle.

## 5.4 File Attachments

Allow users to attach files and directories from the current workspace.

Attachment sources:

1. Explorer selection.
2. Composer attachment button.
3. Drag-and-drop from the Explorer.
4. File picker for local files.
5. Explicit file references typed into the Composer.

Represent attachments as structured references:

```typescript
interface ComposerAttachment {
  id: string;
  kind: "workspace-file" | "workspace-directory" | "local-file";
  name: string;
  path?: string;
  mimeType?: string;
  size?: number;
}
```

Workspace attachments must reference paths, not duplicate file contents into Composer state.

Read workspace content when preparing the agent request.

This ensures that the agent receives the latest version of the file.

For local file attachments:

- Keep the file in browser memory.
- Do not silently write it into the project.
- Allow explicit import into the workspace.
- Clearly distinguish local attachments from workspace files.

## 5.5 Attachment Behaviour

Each attachment must display:

- File or directory icon.
- Name.
- Relative path where applicable.
- File type.
- Removal action.

For directories:

- Attach the directory as a contextual reference.
- Do not blindly serialize every file.
- Build a bounded context manifest.
- Exclude ignored directories and generated artifacts.
- Allow the agent to inspect relevant files through its existing tools.

For files:

- Enforce file-size and context-size limits.
- Detect binary files.
- Do not inject arbitrary binary contents into the model context.
- Represent unsupported files honestly.
- Allow the agent to read the original workspace file using filesystem tools.

The Composer must not silently truncate attached context.

If content exceeds the context budget, explain the limitation and preserve the reference.

## 5.6 File Mentions

Support `@` file mentions.

Example:

```text
Please refactor @src/App.tsx and reuse the
components in @src/components/.
```

When the user types `@`:

1. Open a file and directory suggestion popover.
2. Search the current workspace.
3. Display matching paths.
4. Support keyboard navigation.
5. Insert the selected reference.
6. Keep the reference associated with its workspace path.

Requirements:

- Fuzzy filename matching.
- Directory navigation.
- Recently accessed files.
- Keyboard-first interaction.
- Loading and unavailable states.
- Debounced search.
- No full-workspace scan on every keystroke.

File mentions must be resolved against the active project's workspace.

## 5.7 Slash Commands

Implement a command registry.

Example commands:

| Command     | Behaviour                                         |
| ----------- | ------------------------------------------------- |
| `/plan`     | Request a plan before implementation              |
| `/edit`     | Focus the agent on implementation                 |
| `/review`   | Review the current project                        |
| `/fix`      | Investigate and fix an identified issue           |
| `/explain`  | Explain selected code or files                    |
| `/test`     | Run relevant tests                                |
| `/build`    | Run the project build                             |
| `/clear`    | Clear the current conversation, with confirmation |
| `/files`    | Open the Explorer                                 |
| `/terminal` | Open the terminal                                 |
| `/preview`  | Open the preview                                  |

Commands must be registered capabilities, not arbitrary string matching.

Each command should define:

```typescript
interface ComposerCommand {
  name: string;
  description: string;
  aliases?: string[];
  execute(context: ComposerCommandContext): Promise<void> | void;
}
```

Do not advertise commands that have no working implementation.

Commands that simply alter the submitted prompt must be distinguishable from commands that trigger application actions.

## 5.8 Modes

Support explicit execution modes where the agent runtime provides them.

Initial modes:

- **Agent:** Normal autonomous execution.
- **Plan:** Produce a plan without modifying project files.
- **Ask:** Answer questions without making changes.

Mode selection must affect actual runtime behaviour.

Do not implement Plan or Ask as cosmetic prompt prefixes.

If the current agent runtime does not support a mode, implement the required runtime behaviour or defer the mode.

## 5.9 Submission

Submission must:

1. Validate that the draft is not empty.
2. Resolve workspace references.
3. Validate attachments.
4. Capture the active project and conversation identifiers.
5. Build a structured agent request.
6. Submit through the existing agent runtime.
7. Preserve the submitted message in conversation history.
8. Clear the draft only after successful handoff.
9. Display the active run state.

The Composer must not create a second agent loop.

## 5.10 Queued Messages

Support message queuing while the agent is executing.

Requirements:

- Users can submit a follow-up while a run is active.
- Queued messages appear in a visible queue.
- Users can reorder queued messages.
- Users can edit or remove queued messages.
- Users can cancel the queue.
- The agent runtime processes queued messages according to a deterministic policy.

A queued message must not accidentally interrupt the active run.

The UI must distinguish:

- Draft.
- Queued.
- Submitted.
- Running.
- Completed.
- Failed.
- Cancelled.

Do not silently merge queued messages into an active LLM request.

## 5.11 Run Controls

The Composer must expose:

- Send.
- Stop.
- Retry where supported.
- Queue follow-up.
- Clear draft.
- Context inspection.

During execution:

- Stop replaces the normal Send action.
- The user can continue typing.
- New submissions can be queued.
- The current run's status remains visible.

Cancellation must propagate to the existing agent runtime and its active tool calls.

## 5.12 Composer Context

Display a compact context summary.

Example:

```text
Context
4 files · 1 directory · Current project
```

Clicking the summary opens a context inspector.

The inspector must show:

- Attached files.
- Attached directories.
- Explicit file mentions.
- Imported local files.
- Context inclusion status.
- File-size warnings.
- Unsupported attachments.

Allow removing individual context items.

Do not confuse the UI's attachment list with the model's complete context window.

## 5.13 Keyboard Interaction

Implement:

- `Enter`: New line.
- `Shift + Enter`: New line.
- `Ctrl/Cmd + Enter`: Submit.
- `@`: File mention.
- `/`: Command menu.
- `Escape`: Dismiss the active popover.
- `Arrow Up`: Restore the previous draft or submitted prompt when appropriate.
- `Arrow Down`: Navigate prompt history.

Never make plain Enter submit a multi-line prompt.

Do not intercept keyboard events while a suggestion popover or another input owns the interaction.

# 6. First-Class Workspace Explorer

## 6.1 Product Definition

The Explorer is the user's direct interface to the Unkernel filesystem.

It must provide a professional development-environment experience.

It is not merely a read-only file tree.

The Explorer must support:

- Directory browsing.
- File selection.
- File editing.
- File creation.
- Directory creation.
- Rename.
- Move.
- Copy.
- Duplicate.
- Delete.
- Upload.
- Download.
- Search.
- Multi-selection.
- Context menus.
- File previews.
- Change indicators.
- Composer integration.

All operations must affect the actual guest filesystem.

## 6.2 Layout

Recommended desktop layout:

```text
+------------------------------------------------------+
| Explorer                              Search  Refresh |
+----------------------+-------------------------------+
| WORKSPACE            | src/App.tsx                    |
|                      |                                |
|  v src               |  import React from "react";    |
|    v components      |                                |
|      Button.tsx      |  export function App() {       |
|      Header.tsx      |    return <main />;            |
|    App.tsx            |  }                             |
|    main.tsx           |                                |
|  v public            |                                |
|  package.json         |                                |
|  vite.config.ts       |                                |
|                      |                                |
+----------------------+-------------------------------+
|  12 files · 3 changed · Workspace ready               |
+------------------------------------------------------+
```

The tree and editor must be independently scrollable.

The user must be able to resize the tree/editor split.

Remember the width per user preference.

On mobile, use a navigable file-list view and a separate editor view.

Do not attempt to squeeze the desktop two-column layout into a phone viewport.

## 6.3 File Tree

Requirements:

- Hierarchical directory navigation.
- Expand and collapse directories.
- File-type icons.
- Selected-file indication.
- Modified-file indication.
- Hidden-file support.
- Empty-directory representation.
- Loading indicators.
- Error states.
- Refresh.
- Sort by name, type, modified time, and size.
- Configurable ignored paths.
- Lazy directory expansion where supported.

The tree must be derived from actual filesystem listings.

Do not assume that every file belongs to a known framework.

Support arbitrary project structures.

## 6.4 File Operations

Implement complete filesystem operations.

| Operation          | Requirement                                   |
| ------------------ | --------------------------------------------- |
| Create file        | Create an empty file at the selected location |
| Create directory   | Create a new directory                        |
| Rename             | Rename a file or directory                    |
| Move               | Move an entry to another directory            |
| Copy               | Copy an entry                                 |
| Duplicate          | Create a sibling copy                         |
| Delete             | Delete files or directories                   |
| Upload             | Import files into the selected directory      |
| Download           | Download a file                               |
| Download directory | Package a directory as ZIP                    |
| Refresh            | Reconcile with the actual filesystem          |

Every operation must:

- Validate the destination.
- Handle name collisions.
- Handle permissions and filesystem errors.
- Update the visible tree.
- Publish workspace events.
- Preserve path correctness.
- Display success or failure feedback.

Destructive operations require confirmation.

Deleting a directory must clearly communicate whether its contents will also be deleted.

## 6.5 Context Menus

Support context menus for files and directories.

File actions:

- Open.
- Open in new editor tab.
- Add to Composer context.
- Copy path.
- Rename.
- Duplicate.
- Move.
- Download.
- Delete.

Directory actions:

- Expand/collapse.
- Open.
- Add to Composer context.
- Copy path.
- New file.
- New directory.
- Upload files.
- Rename.
- Move.
- Download as ZIP.
- Delete.

Support mouse, keyboard, touch, and pen interactions.

Use long-press on touch devices where appropriate.

Context menus must not be the only way to access essential operations.

## 6.6 Editor

The Explorer must include a proper file editor.

Reuse the existing CodeMirror integration.

Requirements:

- Syntax highlighting.
- Line numbers.
- Search within file.
- Replace.
- Word wrap.
- Read-only and editable states.
- Unsaved-change indicator.
- Save.
- Save status.
- Keyboard shortcuts.
- File path breadcrumb.
- Binary-file detection.
- Large-file handling.
- Encoding error handling.

Supported language modes should be extensible.

Initial support should include:

- TypeScript.
- JavaScript.
- TSX/JSX.
- JSON.
- HTML.
- CSS.
- Markdown.
- Python.
- Plain text.

Do not force unsupported files into a text editor.

## 6.7 Editing and Save Semantics

The editor must not silently overwrite changes made by the agent or terminal.

Implement optimistic concurrency protection.

When a file is opened, capture a version fingerprint derived from its contents and available metadata.

Before saving:

1. Read the current file state.
2. Compare it with the editor's original version.
3. If unchanged, save.
4. If changed externally, report a conflict.
5. Offer reload, compare, or explicit overwrite.

A save operation must never silently destroy a newer external change.

The editor must distinguish:

- Clean.
- Dirty.
- Saving.
- Saved.
- Save failed.
- External modification.
- Conflict.

Do not claim a file is saved before the guest filesystem confirms the write.

## 6.8 Editor Tabs

Support multiple open files.

Requirements:

- Open multiple files in tabs.
- Switch between tabs.
- Close tabs.
- Close all tabs.
- Close other tabs.
- Show dirty indicators.
- Warn before discarding unsaved changes.
- Restore open tabs when returning to the workspace.
- Restore selected tab where possible.

Persist tab metadata, not duplicate file contents.

When restoring a tab, read the latest file from Unkernel.

A missing file must produce an explicit unavailable state.

## 6.9 File Search

Implement workspace search.

Support:

- Filename search.
- Path search.
- Content search.
- Extension filtering.
- Case-sensitive option.
- Regular-expression option where safe.
- Search within selected directory.
- Search result previews.

Search results must include:

```typescript
interface SearchResult {
  path: string;
  line?: number;
  column?: number;
  preview?: string;
}
```

For content search, prefer a guest-side search implementation using available tools such as `rg` when installed, with a bounded fallback.

Requirements:

- Do not scan huge generated directories by default.
- Respect configured ignore patterns.
- Limit result count and output size.
- Support cancellation.
- Clearly distinguish incomplete searches from complete searches.

Selecting a result must open the correct file and, when available, position the editor at the matching line.

## 6.10 File Previews

Provide appropriate previews for supported files.

Initial preview types:

- Images.
- SVG.
- Markdown.
- JSON.
- Plain text.
- Source code.
- HTML as source, not automatically executed.

Binary files must have an honest unsupported-preview state.

Do not execute arbitrary project HTML or JavaScript inside the application origin.

Use the existing isolated preview architecture for running project applications.

## 6.11 File Metadata

Display relevant metadata:

- File name.
- Relative path.
- Type.
- Size.
- Last modified time when available.
- File status.
- Whether it is dirty in the editor.
- Whether it changed externally.

Metadata must come from the filesystem where possible.

Do not fabricate modification timestamps or file status.

## 6.12 Explorer Change Tracking

The current change explorer infers changes from successive listings.

Improve the integration so the Explorer can identify:

- Created files.
- Modified files.
- Deleted files.
- Renamed files where reliably detectable.
- Files modified by the current agent run where event attribution exists.
- Unsaved editor changes.

Distinguish observed filesystem changes from editor-local dirty state.

Do not present inferred attribution as fact.

Changes should be filterable and selectable.

Selecting a changed file opens it in the editor.

Where possible, support a diff view comparing the previous observed version with the current version.

Do not promise Git history or durable version history unless implemented.

# 7. Composer and Explorer Integration

This is a core requirement, not an optional enhancement.

## 7.1 Add to Composer

Users must be able to add files or directories to Composer context directly from the Explorer.

Example:

1. User right-clicks `src/App.tsx`.
2. Selects "Add to Composer".
3. The Composer displays an attachment chip.
4. User writes an instruction.
5. Agent receives the file reference and can read the current file.

Support multi-selection and adding several files at once.

## 7.2 Open in Explorer

When the agent references a file path in its response or tool activity, users should be able to open that file in the Explorer.

Examples:

- Agent says it modified `src/App.tsx`.
- User clicks the path.
- Explorer opens the file.
- Editor loads the current filesystem version.

Where possible, tool activity should expose structured file references instead of requiring fragile markdown parsing.

## 7.3 Drag and Drop

Support dragging files from the Explorer into the Composer.

Dragging a directory attaches a directory reference.

Dragging a file attaches a file reference.

Dragging files from the local operating system into the Composer creates local-file attachments.

Dropping local files into the Explorer uploads them into the selected directory.

The drop target must be explicit and visually distinguishable.

## 7.4 Shared Selection

The application may expose a selected-file reference to both components.

Examples:

- Opening a file in Explorer updates the current workspace selection.
- Selecting a file and invoking "Ask AI" opens the Composer with that file attached.
- Agent activity can navigate to affected files.
- Composer references can be opened in Explorer.

Do not couple the Composer directly to Explorer component state.

Use shared application-level workspace state or typed events.

# 8. Agent Runtime Integration

## 8.1 Existing Tool Architecture

The current agent runtime already has filesystem tools and a shared `ToolContext`.

Preserve the existing `AgentTool` abstraction and tool registry.

Do not create a second filesystem tool implementation for the Composer or Explorer.

The UI and agent must operate through compatible workspace capabilities.

## 8.2 Context Resolution

Before submitting a prompt:

- Resolve workspace attachment paths.
- Validate that referenced files still exist.
- Read bounded metadata.
- Preserve the original user text.
- Include structured attachment metadata.
- Allow the agent to use its existing filesystem tools for full file access.

Do not blindly inject every attached file into the LLM context.

The runtime must decide how much content to load based on file size and model context limits.

## 8.3 Tool Activity

Tool activity should communicate filesystem operations clearly.

Examples:

```text
Reading files
  3 files

Editing files
  src/App.tsx
  src/components/Header.tsx

Creating files
  src/components/Footer.tsx

Running command
  npm run build
```

Compress repetitive tool events into meaningful grouped activity.

Keep the individual calls and their outputs inspectable.

Clicking a file path must navigate to the Explorer.

Do not create a separate filesystem activity system that duplicates the existing tool timeline.

## 8.4 External Changes

The agent can change files through:

- Filesystem tools.
- Shell commands.
- Package managers.
- Build tools.
- Other guest processes.

The Explorer must reflect these changes without requiring a page reload.

Use the most reliable available filesystem notification mechanism. Retain reconciliation as a fallback.

# 9. Persistence

## 9.1 Persist UI Metadata

Persist:

- Explorer tree expansion state.
- Selected directory.
- Open editor tabs.
- Selected editor tab.
- Editor layout preferences.
- Sort preferences.
- Search preferences.
- Composer draft.
- Composer attachments.
- Queued messages, where conversation persistence supports them.

Scope state to the active project and conversation as appropriate.

## 9.2 Do Not Duplicate Files

Never persist a second authoritative project filesystem in browser storage.

The Unkernel-backed filesystem remains the source of truth.

Persist only metadata required to restore the UI.

The editor may temporarily hold unsaved content in memory, but it must clearly distinguish that content from saved workspace files.

# 10. Security

Security requirements are mandatory.

- All filesystem paths must be confined to the workspace root.
- Reject path traversal.
- Do not expose arbitrary guest filesystem paths.
- Validate upload paths and filenames.
- Limit upload sizes.
- Limit ZIP extraction and download resource usage.
- Do not execute files through the editor.
- Do not render untrusted HTML in the application origin.
- Do not inject file contents into the application DOM as trusted HTML.
- Do not silently overwrite externally modified files.
- Confirm destructive actions.
- Bound search output and file reads.
- Cancel long-running operations.
- Respect the existing preview sandbox boundaries.

The browser-native architecture and Unkernel isolation must not be treated as a substitute for application-level security.

# 11. Performance

The Composer and Explorer must remain responsive while the guest is busy.

Requirements:

- Virtualize large file trees where necessary.
- Lazy-load directory contents.
- Debounce search.
- Avoid full-workspace scans on every render.
- Avoid repeatedly reading unchanged files.
- Keep filesystem operations asynchronous.
- Cancel obsolete search requests.
- Avoid blocking the main thread with ZIP creation or large text processing.
- Use workers for expensive operations where appropriate.
- Keep agent streaming responsive while Explorer updates.
- Avoid re-rendering the entire workspace for every filesystem event.

Use measured thresholds rather than arbitrary assumptions.

The application must remain usable during dependency installation and builds.

# 12. Responsive Design

## Desktop

- Composer anchored at the bottom of the conversation.
- Explorer available as a first-class workspace destination.
- Resizable file tree and editor.
- Keyboard shortcuts.
- Context menus.
- Multi-tab editing.

## Tablet

- Explorer and editor adapt to available width.
- File tree can collapse.
- Context actions remain accessible.

## Mobile

- Dedicated file-list stage.
- Selecting a file navigates to a full-screen editor.
- Clear back navigation.
- Large touch targets.
- Long-press context actions.
- Composer attachments displayed as horizontally scrollable chips.
- Attachment picker uses a mobile-friendly sheet.
- No desktop-only hover interactions.

Preserve the existing mobile workspace navigation and mounted-surface behaviour.

# 13. Accessibility

- Full keyboard navigation.
- Visible focus indicators.
- Accessible file tree semantics.
- Screen-reader labels for icon actions.
- Announced save states.
- Announced operation failures.
- Keyboard-accessible context menus.
- Escape dismissal.
- Focus restoration after dialogs.
- Reduced-motion support.
- Minimum 44 px touch targets on mobile.

# 14. Testing

The implementation must include comprehensive tests.

## Composer Unit Tests

- Draft persistence.
- Submission.
- Disabled states.
- Run cancellation.
- Queued messages.
- Attachment addition/removal.
- File mentions.
- Slash commands.
- Keyboard behaviour.
- Context resolution.
- Local-file attachment behaviour.
- Error recovery.

## Explorer Unit Tests

- Tree construction.
- Directory expansion.
- File selection.
- File creation.
- Directory creation.
- Rename.
- Move.
- Copy.
- Duplicate.
- Delete.
- Upload.
- Download.
- Search.
- Filtering.
- Editor tabs.
- Dirty state.
- Save conflicts.
- Binary detection.
- Large-file handling.

## Integration Tests

- Explorer sees files created by the agent.
- Explorer sees files created through the terminal.
- Composer attaches a file from Explorer.
- Agent reads the latest attached file.
- Agent modifications update the Explorer.
- Terminal modifications update open editor state.
- External modifications trigger save conflicts.
- File deletion invalidates open tabs.
- File rename updates references and selection.
- Switching workspace surfaces does not interrupt active runs.
- Browser refresh restores UI metadata and reads actual filesystem contents.

## Guest Tests

Run real Unkernel-backed filesystem tests.

Validate:

- Directory operations.
- File operations.
- Binary files.
- Nested directories.
- Large files.
- Concurrent reads and writes.
- Host-to-guest visibility.
- Guest-to-host visibility.
- Persistence across browser reload where supported.

## Browser Acceptance

Add dedicated Playwright acceptance coverage.

Test:

1. Open a project.
2. Open Explorer.
3. Create a file.
4. Edit and save it.
5. Verify the guest filesystem contains the saved contents.
6. Add the file to Composer.
7. Submit an instruction referencing it.
8. Verify the agent can read it.
9. Verify agent-created changes appear in Explorer.
10. Open the changed file.
11. Verify the latest content is displayed.
12. Verify mobile navigation and attachment interactions.

Include desktop, tablet, portrait mobile, and landscape mobile viewports.

## Coverage

- Greater than 90% coverage for newly introduced business logic.
- No weakening or removal of existing tests to achieve a passing suite.
- All existing tests must continue to pass.
- Build and typecheck must pass.

# 15. Implementation Phases

## Phase 1 — Workspace Foundation

- Audit existing filesystem implementation.
- Consolidate workspace operations behind a typed service.
- Establish filesystem event contracts.
- Add reconciliation and invalidation.
- Ensure all operations use the existing Unkernel environment.
- Add concurrency-safe file writes.

**Deliverable:** One reliable workspace interface shared by the application.

## Phase 2 — Explorer

- Improve file tree.
- Implement complete context menus.
- Improve file operations.
- Implement multi-selection.
- Add robust editor save states.
- Add multi-tab editing.
- Add file search.
- Improve previews.
- Add change tracking.

**Deliverable:** A production-quality filesystem Explorer and editor.

## Phase 3 — Composer

- Upgrade the shared Composer.
- Add attachment chips.
- Add workspace file references.
- Add `@` file mentions.
- Add slash command registry.
- Add context inspector.
- Add run controls.
- Add message queue.
- Add local-file attachments.

**Deliverable:** A first-class agent interaction surface.

## Phase 4 — Deep Integration

- Add to Composer from Explorer.
- Drag and drop.
- Open agent-referenced files in Explorer.
- Synchronize filesystem events.
- Add structured file references to tool activity.
- Ensure external modifications invalidate stale editor state.

**Deliverable:** Composer and Explorer operate as one cohesive workflow.

## Phase 5 — Hardening

- Security review.
- Performance testing.
- Accessibility review.
- Mobile acceptance.
- Guest integration tests.
- Browser acceptance.
- Documentation.

**Deliverable:** Production-ready implementation.

# 16. Definition of Done

The implementation is complete when:

- Composer is a first-class, context-aware agent interface.
- Landing and workspace use the same Composer implementation.
- Drafts and attachments survive workspace navigation.
- Users can reference files using `@`.
- Users can attach files and directories.
- Slash commands invoke real registered capabilities.
- Queued messages work without interrupting active runs.
- Explorer is a complete filesystem interface.
- Users can create, edit, rename, move, copy, duplicate, delete, upload, and download files.
- Multiple files can be open in the editor.
- External file changes are detected.
- Conflicting edits cannot silently overwrite newer content.
- Composer and Explorer share workspace context.
- Agent and terminal changes appear in Explorer.
- The actual Unkernel filesystem remains the single source of truth.
- No second agent runtime or filesystem implementation exists.
- Desktop and mobile acceptance tests pass.
- Greater than 90% coverage is achieved for new business logic.
- Existing functionality and tests remain intact.

# 17. Instructions to the Implementation Agent

Before coding:

1. Read `AGENTS.md` and all repository-specific instructions.
2. Inspect the current Composer, chat, Explorer, file operations, filesystem hooks, and application state ownership.
3. Inspect the actual `ExecutionEnvironment` interface and Unkernel adapter.
4. Inspect the existing agent filesystem tools and tool registry.
5. Inspect the Unkernel SDK implementation and verify its actual filesystem capabilities.
6. Identify existing functionality that can be reused.
7. Identify missing functionality and architectural gaps.
8. Produce a concise implementation plan before making changes.

Implementation rules:

- Do not replace working components without a clear reason.
- Do not introduce a second filesystem abstraction that duplicates existing functionality.
- Do not introduce a second agent loop.
- Do not use browser storage as the authoritative filesystem.
- Do not fake filesystem events.
- Do not claim external change attribution without evidence.
- Do not silently overwrite concurrent changes.
- Do not advertise unsupported Composer capabilities.
- Do not invent Unkernel APIs.
- Do not sacrifice mobile usability for desktop features.
- Do not regress existing acceptance tests.

Use the repository's existing conventions, design system, and state ownership.

Implement incrementally, test each phase, and update documentation with actual measured behaviour.

**The final result should feel like a cohesive AI development environment: the user describes work in the Composer, navigates and edits the actual Linux workspace in the Explorer, and the agent operates on precisely that same filesystem.**
