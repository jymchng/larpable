# Workspace, Explorer and Composer (PRD 06)

The workspace is the project's files on the in-browser Linux machine. **Unkernel owns the
filesystem**: nothing in the UI keeps an authoritative copy of file contents, and there is no
second filesystem or agent loop. Three pieces sit on top of it.

## Workspace service (`src/workspace/`)

One typed API (`WorkspaceService`, `types.ts`) shared by the Explorer, the Composer and the
agent's change attribution. App creates one per machine and provides it through
`WorkspaceServiceContext`.

- **Paths** are workspace-relative (`src/App.tsx`), normalized and confined: absolute paths,
  `..`, control characters and over-long names are `INVALID_PATH`.
- **Operations** go through the `ExecutionEnvironment`; what it has no primitive for (`stat`,
  `mv`, `cp`, `rm -rf`, `find`, `rg`/`grep`) runs as argv guest commands — never a shell — with
  fallbacks built from the basic file calls when a tool is missing.
- **Versions**: every read returns a SHA-256 `FileVersion`. A UI save passes it back as
  `expectedVersion`; the service re-reads just before writing and refuses with `CONFLICT` if the
  file changed (no silent overwrites). `null` means "must not exist".
- **Events** are emitted only after success and carry an origin you can trust:
  `ui` (through the service), `agent` (from the agent's own fs tool events via
  `noteAgentChange`), `observed` (reconciliation saw it; nobody can say who). Terminal, builds
  and dev servers therefore show up as `observed`, never as "by the agent".
- **Reconciliation** (`useReconciliation`, every 5 s while the tab is visible and the machine is
  ready, plus once after every agent turn) diffs a bounded `find` snapshot. A capped or partial
  snapshot never produces deletions.
- **Search**: name/path over the bounded listing; content via `rg`, then `grep`, then a bounded
  scan. `complete: false` plus a `note` whenever a limit cut it short.

## Explorer (`src/ui/explorer/`, `<WorkspaceExplorer>`)

The inspector's Files tab. Tree with lazy listing, tabs, CodeMirror editor, previews (images,
Markdown, JSON), search, a change log, upload/ZIP download and a context menu (long-press on
touch). Saves use the version the tab read; an external change to a dirty tab shows "changed on
disk" and a save offers Compare / Reload / Overwrite. Folders that failed to list while the
machine booted are listed again as soon as reconciliation succeeds. Per-project layout is kept in
`localStorage` (`larpable.explorer.v1:<project>`); file contents never are. On phones the
Explorer switches between a list stage and an editor stage.

## Composer (`src/composer/`, `src/ui/composer/`)

One component on the landing page and in the chat.

- **Draft** (text, attachments, mode) per project in `localStorage`
  (`larpable.composer.draft.<project>`); bytes of local files are never stored.
- **Attachments** are references. Context is resolved when the turn *starts*
  (`resolveSubmission`), so a queued message sends the latest file. Anything that could not be
  included in full (too large, binary, missing) is reported in the conversation.
- **Modes**: Agent (default), Plan, Ask. Plan and Ask are enforced by the runtime: the turn gets
  only tools whose definition is `readOnly` (including connector tools), and the prompt lists
  only those.
- **Queue**: messages sent during a run wait in order; they can be edited, reordered or removed.
  Stop pauses the queue; sending again resumes it.
- **Commands** are registered capabilities; one whose host action does not work here is not
  listed (`/build`, `/files`, `/terminal`, `/preview`, `/settings`, `/connectors`, `/stop`,
  `/clear`, plus the prompt commands `/plan`, `/ask`, `/agent`, `/edit`, `/review`, `/explain`,
  `/fix`, `/test`). `! cmd` runs a shell command in the workspace.

## Intents (`src/workspace/intents.ts`)

The Composer, the Explorer and the chat talk through one bus instead of each other's state:
`openFile` (file links in the agent's tool activity, attachment chips), `revealDirectory`,
`attach` (Explorer "Ask AI"/drag → Composer) and `focusComposer`. On a wide screen `openFile`
opens the inspector's Files tab; on a phone it switches to the Files stage.

## Known limits

- Guest modification times have one-second resolution; the listing fallback cannot see a
  same-size edit.
- Renames done in a terminal appear as a deletion plus a creation.
- Diffs exist only for files the Explorer read before they changed; there is no git history.
- Very large folders are not virtualized (listing is lazy per folder).
