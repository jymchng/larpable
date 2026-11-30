# Larpable
## AI-Native Website Development Workspace
### Comprehensive UI/UX Transformation PRD

**Repository:** `jymchng/larpable`  
**Project:** Larpable  
**Document type:** Product Requirements & Implementation Specification  
**Priority:** High  
**Scope:** Complete application UI/UX transformation  
**Primary references:** Lovable, Bolt.new, Replit  
**Existing stack:** React, TypeScript, Vite, Tailwind CSS, shadcn/ui conventions

---

# 1. Executive Summary

Transform Larpable from its current functional browser-native AI development interface into a polished, modern, premium AI website development platform.

The redesigned experience should take inspiration from the best UX patterns found in Lovable and Bolt.new.

The objective is to make Larpable feel like a purpose-built AI product rather than a conventional developer tool with an AI chat panel attached.

Users should be able to:

1. Start a new website project from a natural-language description.
2. Select a project template or start from scratch.
3. Interact with an AI coding agent through a sophisticated conversational interface.
4. Watch the AI agent plan and execute development tasks.
5. See generated and modified files.
6. Observe terminal commands and their execution.
7. Preview the generated website in real time.
8. Iterate on the website through conversational instructions.
9. Manage multiple projects.
10. Configure the development environment.
11. Build and prepare projects for deployment.

The application should provide an intuitive experience for non-technical users without compromising the capabilities required by experienced developers.

## 1.1 Product Design Philosophy

The following principles govern the redesign.

### A. AI-first, not IDE-first

The primary entry point should be a conversational creation experience.

Users should not be required to understand filesystems, terminals, package managers or build systems before creating their first website.

Advanced development tools should remain accessible without overwhelming the primary experience.

### B. Preview-first development

The generated website is the primary artifact.

The preview should receive the most visual prominence during active development.

Chat, files, terminal and execution details should support the creation experience rather than compete with it.

### C. Progressive disclosure

Present essential controls by default.

Reveal advanced functionality when users need it.

For example:

- Beginners see the prompt composer and website preview.
- Intermediate users can inspect generated files and build progress.
- Advanced users can open the terminal, inspect environment information and configure development settings.

### D. Persistent workspace

A project should feel like a persistent development workspace.

Users should be able to leave and return without losing the project context, conversation history, settings or previously generated work.

### E. Honest execution visibility

Larpable has an important architectural distinction: actual Linux execution occurs inside the browser.

The UI must accurately communicate:

- Machine initialization.
- Runtime detection.
- Dependency installation.
- File modifications.
- Command execution.
- Build progress.
- Preview availability.

Never display simulated progress or fabricated execution results.

---

# 2. Competitive UX Analysis

The implementation should study the following reference products before beginning.

## 2.1 Lovable-inspired UX

Reference: https://lovable.dev/

Adopt the following patterns:

| Feature | Desired implementation |
|---|---|
| Landing page | Minimalist, centered AI creation experience |
| Prompt composer | Large, prominent conversational input |
| Project creation | Natural-language-first workflow |
| Project dashboard | Visually attractive project cards |
| Chat interface | Clean conversational experience |
| AI activity | Human-readable development progress |
| Project navigation | Simple, uncluttered navigation |
| Visual hierarchy | Strong emphasis on the generated website |
| Onboarding | Minimal friction between opening the application and creating a project |

Lovable's strongest characteristic is making software creation feel approachable.

Larpable should preserve that simplicity.

## 2.2 Bolt.new-inspired UX

Reference: https://bolt.new/

Adopt the following patterns:

| Feature | Desired implementation |
|---|---|
| Workspace | Integrated development environment |
| Chat | Dedicated AI interaction panel |
| Preview | Prominent live website preview |
| Files | Accessible project file explorer |
| Development | Integrated development controls |
| Responsive layout | Adjustable panels |
| Preview toolbar | Browser-like navigation and viewport controls |
| Iteration | Prompt-driven modification of existing projects |

Bolt.new's strongest characteristic is its integrated development workspace.

Larpable should provide comparable visibility into the development process.

## 2.3 Replit-inspired UX

Reference: https://replit.com/

Adopt selected patterns:

- Project-centric navigation.
- Clear execution status.
- Integrated terminal.
- Discoverable development tools.
- Well-organized project settings.
- Persistent project context.

Do not reproduce Replit's full IDE complexity.

## 2.4 Competitive Positioning

The resulting interface should combine:

- Lovable's accessibility.
- Bolt.new's development workspace.
- Replit's execution visibility.
- Larpable's browser-native Linux environment.

---

# 3. Information Architecture

Reorganize the application into four primary surfaces.

1. Landing / Dashboard.
2. Project Workspace.
3. Project Settings.
4. Global Application Settings.

The user should be able to navigate between these surfaces without losing project state.

## 3.1 Application Navigation

Introduce a consistent application shell.

### Primary navigation

A collapsible left sidebar should contain:

- Larpable logo.
- New project button.
- Projects.
- Recent projects.
- Templates.
- Settings.
- Help / Documentation.
- User or application preferences, if applicable.

### Navigation behaviour

The sidebar should:

- Support expanded and collapsed modes.
- Remember its preferred state.
- Display active navigation clearly.
- Support keyboard navigation.
- Provide tooltips when collapsed.
- Avoid unnecessarily occupying screen space.

### Project navigation

Within an active project, provide:

- Back to dashboard.
- Project name.
- Project status.
- Project-specific actions.
- Settings.
- Share or export actions where implemented.

Do not introduce a project popover simply to recreate an earlier header-based project selector. Provide an actual project navigation experience.

---

# 4. Landing Page and Dashboard

This is one of the most important parts of the redesign.

The initial experience should resemble the approachable creation experience of Lovable.

## 4.1 Landing Page Layout

The default dashboard should contain:

1. Application navigation.
2. Welcome heading.
3. Large AI prompt composer.
4. Suggested prompt examples.
5. Template discovery section.
6. Recent projects.

Suggested visual hierarchy:

```text
┌──────────────────────────────────────────────────────────────┐
│ LARPABLE                                         Settings     │
├───────────────┬──────────────────────────────────────────────┤
│               │                                              │
│  + New        │          What would you like                  │
│    Project    │          to build today?                      │
│               │                                              │
│  Projects     │  ┌────────────────────────────────────────┐  │
│               │  │ Describe the website you want to       │  │
│  Recent       │  │ create...                              │  │
│               │  │                                        │  │
│  Templates    │  │                                        │  │
│               │  │ + Attach       Model       Create →    │  │
│  Settings     │  └────────────────────────────────────────┘  │
│               │                                              │
│               │  Suggested ideas                             │
│               │  [ SaaS Dashboard ] [ Portfolio ]            │
│               │  [ E-commerce ]     [ Landing Page ]         │
│               │                                              │
│               │  Recent projects                             │
│               │  ┌──────────┐ ┌──────────┐ ┌──────────┐     │
│               │  │ Preview  │ │ Preview  │ │ Preview  │     │
│               │  │ Project A│ │ Project B│ │ Project C│     │
│               │  └──────────┘ └──────────┘ └──────────┘     │
└───────────────┴──────────────────────────────────────────────┘
```

This is a conceptual layout, not a requirement to reproduce the ASCII dimensions exactly.

## 4.2 Welcome Section

Display a contextual heading.

Examples:

- What would you like to build today?
- Turn your ideas into websites.
- Your next website starts here.

The heading should be accompanied by a concise explanation of Larpable's capabilities.

Avoid excessive marketing copy.

## 4.3 Prompt Composer

The prompt composer should be the primary call to action.

Requirements:

- Large multiline textarea.
- Auto-expanding height.
- Clear placeholder.
- Submit button.
- Keyboard submission.
- Loading and disabled states.
- Optional attachment support.
- Optional model selection.
- Optional advanced settings.

The composer should support:

- Enter to submit.
- Shift + Enter for a new line.
- Paste.
- Text selection.
- Appropriate focus handling.

The initial implementation must not advertise attachment types that the agent cannot actually process.

## 4.4 Suggested Prompts

Provide attractive suggestion cards.

Examples:

- Build a modern SaaS landing page.
- Create an analytics dashboard.
- Build an e-commerce storefront.
- Create a personal portfolio.
- Design a restaurant website.
- Build an admin dashboard.

Clicking a suggestion should populate the composer.

Do not automatically submit unless explicitly configured.

## 4.5 Template Gallery

Introduce a template discovery experience.

Categories:

- Landing Pages.
- SaaS Applications.
- Dashboards.
- E-commerce.
- Portfolios.
- Blogs.
- Documentation.
- Other.

Each template card should contain:

- Preview image.
- Template name.
- Short description.
- Technology/framework information when known.
- Create from template action.

Templates should be data-driven rather than hardcoded into individual UI components.

A template must correspond to an actual scaffold or supported starting project.

---

# 5. Project Dashboard

The dashboard should make project discovery and management straightforward.

## 5.1 Project Cards

Each project should be represented by a visually appealing card.

Display:

- Project thumbnail.
- Project name.
- Short description, if available.
- Last modified timestamp.
- Technology/framework, if detected.
- Build status.
- Project actions.

Use actual project previews when available.

If no preview exists, display a purposeful placeholder rather than an empty image.

## 5.2 Project Actions

Support:

- Open.
- Rename.
- Duplicate.
- Delete.
- Export/download, when implemented.

Destructive actions must require confirmation.

## 5.3 Project Search and Filtering

Provide:

- Search by project name.
- Sort by recently modified.
- Sort by creation date.
- Alphabetical sorting.
- Optional status filters.

## 5.4 Empty State

When there are no projects, show:

- A clear explanation.
- The primary creation prompt.
- Template suggestions.

Do not display an empty project list without guidance.

---

# 6. Project Workspace

This is the central application surface.

The project workspace should combine conversational AI development with an integrated preview and developer tooling.

## 6.1 Overall Layout

Use a three-region workspace.

```text
┌──────────────────────────────────────────────────────────────┐
│ Larpable / Project Name             Build   Preview   Settings│
├──────────────┬──────────────────────────────┬────────────────┤
│              │                              │                │
│              │                              │                │
│  AI CHAT     │       WEBSITE PREVIEW        │   INSPECTOR    │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
│              │                              │                │
├──────────────┴──────────────────────────────┴────────────────┤
│ Terminal / Build Output / Diagnostics / Environment          │
└──────────────────────────────────────────────────────────────┘
```

The inspector and bottom panel should be configurable.

The initial default should prioritize the preview.

Suggested desktop dimensions:

| Region | Initial width/height |
|---|---:|
| Chat | 340–400 px |
| Preview | Remaining available width |
| Inspector | 260–320 px |
| Bottom panel | 180–240 px when expanded |

These values are defaults, not fixed dimensions.

## 6.2 Resizable Panels

All major workspace panels should be resizable.

Requirements:

- Drag handles.
- Minimum and maximum dimensions.
- Persisted panel dimensions.
- Double-click to restore default size.
- Collapse and expand.
- Keyboard-accessible resizing where practical.

The preview should automatically occupy the available remaining space.

Avoid layouts that cause horizontal overflow.

## 6.3 Workspace Layout Presets

Provide three layout presets.

### A. Preview Focus

- Minimal chat width.
- Large preview.
- Inspector hidden.
- Terminal collapsed.

Ideal for non-technical users.

### B. Balanced

- Chat visible.
- Preview prominent.
- Inspector available.
- Terminal collapsed by default.

This should be the default workspace layout.

### C. Developer

- Chat visible.
- Preview visible.
- File explorer expanded.
- Terminal available.
- Additional development controls accessible.

Persist the user's chosen layout.

---

# 7. AI Chat Experience

The conversational experience must be substantially improved.

## 7.1 Chat Layout

The chat should feel like a modern AI assistant.

Support:

- User messages.
- Assistant messages.
- Streaming responses.
- Markdown rendering.
- Syntax-highlighted code blocks.
- Copy buttons.
- Error messages.
- Tool execution activities.
- Build summaries.
- Message timestamps where useful.

Avoid displaying raw internal tool-call JSON to ordinary users.

## 7.2 AI Message Presentation

Assistant responses should be visually distinct from user messages.

Use a clean conversational layout rather than unnecessarily large chat bubbles.

Support:

- Headings.
- Lists.
- Inline code.
- Code blocks.
- Links.
- Tables.
- Collapsible technical details.

## 7.3 AI Activity Timeline

This is a particularly important requirement.

Users should be able to understand what the agent is doing without interpreting raw terminal output.

Introduce structured activity entries.

Example:

```text
Working on your website

✓ Analyzed your requirements
✓ Created the React project
✓ Installed dependencies
● Building the homepage
○ Generating responsive layouts
○ Starting the website preview
```

Activity entries must reflect actual agent events.

Possible event categories:

- Planning.
- Reading files.
- Writing files.
- Updating files.
- Installing dependencies.
- Running commands.
- Building.
- Previewing.
- Error recovery.
- Completed.

Each activity should have:

- Icon.
- Human-readable description.
- Current state.
- Optional expandable details.
- Timestamp or duration where useful.

## 7.4 Collapsible Tool Activities

Individual tool executions should be collapsible.

For example:

```text
▾ Updated 3 files

  src/App.tsx             Modified
  src/components/Hero.tsx Created
  src/index.css           Modified
```

Another example:

```text
▸ Installed dependencies
  Command: npm install
  Exit code: 0
  Duration: 42 seconds
```

Technical details should be available without dominating the chat.

## 7.5 Agent Execution States

Define consistent visual states:

- Idle.
- Thinking.
- Planning.
- Executing.
- Waiting for tool.
- Building.
- Recovering from error.
- Completed.
- Failed.
- Cancelled.

Never leave the interface in an indefinite loading state.

## 7.6 Stop and Cancel

When an agent execution is active:

- Display a Stop button.
- Allow the user to cancel execution.
- Reflect the actual cancellation state.
- Preserve already completed work.
- Show an appropriate completion or cancellation message.

Use the existing cancellation mechanisms.

Do not create a UI-only cancellation mechanism that leaves guest processes running.

## 7.7 Follow-up Prompting

After a successful generation, keep the composer available.

Examples:

- Make the navigation bar smaller.
- Change the primary colour to purple.
- Add a pricing section.
- Make the page responsive.
- Improve the mobile layout.
- Add a dark mode.

The user should not have to start a new project to iterate.

## 7.8 Conversation History

Support:

- Persistent conversation history.
- Message scrolling.
- New message indicators when the user scrolls away.
- Scroll-to-bottom button.
- Streaming without unwanted scroll jumps.
- Restoration after switching projects.

Do not destroy conversation state when switching workspace tabs.

---

# 8. Website Preview Experience

The preview should be the visual centerpiece of the project workspace.

Larpable already has a browser-like preview with navigation, reload, build identity and viewport controls.

Retain and improve these capabilities.

## 8.1 Preview Toolbar

Provide:

- Back.
- Forward.
- Reload.
- Address/path display.
- Open in new tab, if safely supported.
- Desktop viewport.
- Tablet viewport.
- Mobile viewport.
- Fullscreen.
- Zoom controls, if implemented.

The address bar must continue reflecting the actual preview location.

Do not turn it into a fake browser navigation interface.

## 8.2 Preview States

Design polished states for:

### Empty

Display an attractive placeholder explaining how to generate the website.

### Initializing

Show that the preview environment is being prepared.

### Building

Show real build activity.

### Publishing

Show when the generated build is being made available to the preview.

### Ready

Render the actual website.

### Failed

Display:

- Clear failure message.
- Relevant error information.
- Retry action where appropriate.
- Link or action to inspect diagnostics.

### Refreshing

Provide unobtrusive loading feedback without unnecessarily blanking the existing preview.

## 8.3 Responsive Preview

Support:

- Desktop.
- Tablet.
- Mobile.

Display exact viewport dimensions in tooltips or an appropriate device selection menu.

Clearly communicate that viewport sizing is not equivalent to a full hardware device emulator.

## 8.4 Preview Fullscreen

Allow the preview to occupy the entire workspace.

In fullscreen mode:

- Hide unnecessary chat and inspector panels.
- Preserve an accessible exit control.
- Retain the ability to return to the previous layout.
- Avoid losing project state.

## 8.5 Preview Interaction

Consider introducing a visual selection mode.

The user should eventually be able to select an element in the preview and provide instructions about it.

Example:

1. User activates Select Element.
2. User clicks a heading in the preview.
3. Larpable identifies the selected element where technically possible.
4. The selection is reflected in the chat context.
5. The user asks the agent to modify it.

This is an enhancement requiring a separate technical feasibility assessment.

Do not compromise the existing preview sandbox to implement it.

---

# 9. Inspector and File Explorer

Introduce a contextual right-side inspector.

It should provide multiple tabs.

## 9.1 Inspector Tabs

Suggested tabs:

1. Files.
2. Changes.
3. Environment.
4. Diagnostics.

The selected tab should persist within a project session.

## 9.2 File Explorer

Display the actual guest filesystem.

Requirements:

- Hierarchical directory tree.
- Expand/collapse folders.
- File icons.
- File type recognition.
- Search.
- Selected file state.
- Modified-file indication.
- File context menu.

Example:

```text
my-project/
├── public/
│   └── favicon.ico
├── src/
│   ├── components/
│   │   ├── Hero.tsx
│   │   └── Navbar.tsx
│   ├── App.tsx
│   └── main.tsx
├── package.json
├── index.html
└── netlify.toml
```

The file explorer must use the existing filesystem abstraction.

It must not maintain an independent, potentially inconsistent copy of the project filesystem.

## 9.3 File Viewer

When a user selects a file:

- Display the file content.
- Apply syntax highlighting where supported.
- Show the relative file path.
- Provide a copy action.
- Display appropriate binary/unsupported-file states.

A full-featured code editor is not mandatory for the initial release.

The first implementation can use a read-only code viewer.

## 9.4 Change Explorer

Display files modified during the current agent execution.

Show:

- Created files.
- Modified files.
- Deleted files.
- File paths.
- Change counts.

Where practical, provide a diff viewer.

The data must come from actual filesystem changes or agent tool execution records.

Never infer changes from assistant message text.

---

# 10. Terminal and Execution Panel

Larpable already has a terminal implementation.

Preserve its functionality while improving its integration with the workspace.

## 10.1 Bottom Panel

Introduce a collapsible bottom panel with tabs:

- Terminal.
- Build.
- Agent Activity.
- Diagnostics.

Avoid duplicating information already visible in the chat.

The panel should provide a more technical view of the same execution events.

## 10.2 Terminal

Retain:

- Shell interaction.
- Multiple terminal tabs.
- Command execution.
- Output streaming.
- Keyboard interaction.
- Process termination.
- Terminal clearing.

The terminal should not be recreated or replaced with a simulated console.

## 10.3 Build Output

Provide a dedicated build view.

Display:

- Current build status.
- Build command.
- Build output.
- Exit code.
- Duration.
- Output directory.
- Build errors.

Only show information that is available from the actual build manager.

## 10.4 Environment Status

Introduce a compact environment indicator.

Possible states:

- Not initialized.
- Initializing.
- Ready.
- Failed.
- Shutting down.

A detailed environment view should show:

- Linux distribution.
- Architecture.
- Node.js version.
- npm version.
- Bun version, when available.
- Package manager selected.
- Runtime detection outcome.
- Environment startup duration.

Larpable should explain limitations instead of displaying unsupported capabilities as available.

---

# 11. Global and Project-Level Status

Reduce visual clutter by introducing a coherent status system.

## 11.1 Global Status

The application header should communicate only the most important information.

Examples:

- Environment ready.
- Environment starting.
- Agent working.
- Build successful.
- Preview ready.

Use compact indicators.

## 11.2 Project Status

Display project-specific information:

- Active project name.
- Last saved state, if persistence can establish it.
- Current execution state.
- Last successful build.
- Preview status.

## 11.3 Notifications

Use the existing toast system.

Toast notifications should be reserved for events requiring user attention.

Examples:

- Build completed.
- Build failed.
- Project exported.
- Project deleted.
- Settings saved.
- An operation was cancelled.

Avoid duplicating every status message in both the chat and toast system.

Use consistent notification severity:

- Success.
- Information.
- Warning.
- Error.

---

# 12. Project Creation Workflow

The new project creation workflow should be seamless.

## 12.1 Creation Methods

Support:

1. Natural-language prompt.
2. Template.
3. Blank project.

Additional creation methods can be introduced later.

## 12.2 Project Naming

Generate an initial project name from the prompt when appropriate.

Allow users to rename the project.

Never silently overwrite another project with the same name.

## 12.3 Creation Flow

Expected workflow:

```text
Dashboard
   |
   v
User enters prompt
   |
   v
Optional template selection
   |
   v
Create project
   |
   v
Initialize environment
   |
   v
Agent starts execution
   |
   v
Agent generates website
   |
   v
Dependencies installed
   |
   v
Production build
   |
   v
Preview published
   |
   v
Project workspace ready
```

The workspace should appear as early as possible.

Do not force users to wait for every initialization step before seeing the project interface.

Show accurate progress as the environment initializes.

---

# 13. Settings Experience

Replace fragmented or difficult-to-discover configuration controls with a unified settings experience.

## 13.1 Settings Categories

Organize settings into:

### General

- Theme.
- Default workspace layout.
- Sidebar preference.
- Default landing page.
- Application preferences.

### AI Providers

- Provider selection.
- API key configuration.
- Model selection.
- Model parameters where supported.

### Preview

Retain existing preview settings:

- Port.
- Build directory.
- Production/static preview mode.

### Environment

- Linux environment information.
- Runtime information.
- Network configuration.
- Boot information.

### Advanced

- Diagnostic information.
- Development/debug information.
- Advanced configuration.

Only expose settings that are actually supported.

## 13.2 Settings UX

Use a dedicated settings page or a well-structured dialog.

Requirements:

- Clear categories.
- Search where useful.
- Validation.
- Save-state feedback.
- Sensitive-field masking.
- Reset-to-default actions.

## 13.3 Security

The redesign must not worsen existing security boundaries.

In particular:

- Do not expose API keys in visible logs.
- Do not expose API keys in project files.
- Do not expose secrets through chat rendering.
- Preserve the existing preview sandbox.
- Do not weaken filesystem path restrictions.
- Do not introduce unsafe HTML rendering.

The existing security documentation identifies a localStorage/origin-sharing limitation involving the preview.

The UI redesign must not claim that this issue has been resolved unless the underlying architecture is changed and verified.

---

# 14. Visual Design System

Establish a consistent design system across the entire application.

The existing repository already uses Tailwind CSS and shadcn/ui-style semantic CSS variables.

Extend the existing system instead of introducing an unrelated styling framework.

## 14.1 Visual Direction

The desired aesthetic:

- Modern.
- Minimalist.
- Premium.
- Clean.
- Professional.
- Developer-friendly.
- Approachable to beginners.

Avoid excessive gradients, glowing effects, glassmorphism and decorative animations.

Use visual effects sparingly.

## 14.2 Colour System

Retain semantic CSS variables.

Define a consistent palette for:

- Background.
- Foreground.
- Surface.
- Elevated surface.
- Border.
- Muted text.
- Primary actions.
- Secondary actions.
- Success.
- Warning.
- Error.
- Information.

Dark mode should be the default experience.

Light mode must remain fully supported.

Do not hardcode colours throughout individual components.

## 14.3 Typography

Establish a clear typographic hierarchy.

Suggested characteristics:

- Modern sans-serif for application UI.
- Monospace for code and technical information.
- Readable line heights.
- Consistent heading sizes.
- Subtle text-weight differentiation.

Avoid excessive font sizes and unnecessarily dense text.

## 14.4 Spacing

Use a consistent spacing scale.

Maintain visual rhythm across:

- Cards.
- Dialogs.
- Sidebars.
- Navigation.
- Chat messages.
- Tool activities.
- Preview toolbar.
- Terminal panel.

## 14.5 Components

Standardize:

- Buttons.
- Icon buttons.
- Input fields.
- Textareas.
- Dropdowns.
- Popovers.
- Tooltips.
- Dialogs.
- Cards.
- Tabs.
- Badges.
- Alerts.
- Skeletons.
- Toasts.
- Empty states.
- Loading states.

Use existing components where appropriate.

Avoid introducing duplicate implementations of components that already exist.

## 14.6 Iconography

Use the existing Lucide icon library.

Maintain consistent:

- Icon sizes.
- Stroke weights.
- Spacing.
- Button dimensions.

Do not mix unrelated icon libraries.

## 14.7 Motion and Animation

Introduce subtle transitions for:

- Panel resizing.
- Sidebar collapsing.
- Dialog appearance.
- Tab switching.
- Toast notifications.
- Agent activity.
- Preview loading.

Requirements:

- Avoid unnecessary animation.
- Respect reduced-motion preferences.
- Do not animate large regions during builds.
- Preserve UI responsiveness.

---

# 15. Responsive Design

The redesigned application must support desktop, tablet and mobile layouts.

## 15.1 Desktop

Desktop is the primary target.

Support:

- Three-region workspace.
- Resizable panels.
- Integrated terminal.
- File explorer.
- Full preview.

## 15.2 Tablet

Adapt the workspace.

Possible layout:

- Chat and preview as switchable panels.
- Collapsible inspector.
- Bottom panel accessible through tabs.

Do not force the complete desktop layout into a narrow screen.

## 15.3 Mobile

Provide a deliberately simplified experience.

The mobile workspace should use a single primary panel at a time:

- Chat.
- Preview.
- Files.

Use a persistent bottom navigation or segmented panel switcher.

Requirements:

- No horizontal page overflow.
- Accessible touch targets.
- Safe-area support.
- Readable chat.
- Functional prompt composer.
- Preview navigation.
- Appropriate keyboard behaviour.

The existing mobile acceptance report identifies touch-target and overlay-related failures.

Address these rather than assuming that the current mobile layout is already production-ready.

Target a minimum 44 × 44 CSS pixel interactive area for primary mobile controls.

---

# 16. Keyboard Accessibility

Implement application-wide keyboard accessibility.

Suggested shortcuts:

| Shortcut | Action |
|---|---|
| Ctrl/Cmd + Enter | Submit prompt |
| Ctrl/Cmd + Shift + P | Open command palette |
| Ctrl/Cmd + B | Toggle sidebar |
| Ctrl/Cmd + J | Toggle bottom panel |
| Escape | Close active dialog or popover |
| Ctrl/Cmd + K | Open project search |

Avoid overriding browser or operating-system shortcuts unnecessarily.

Display shortcuts in tooltips or menus.

## 16.1 Command Palette

Introduce a command palette for power users.

Potential commands:

- New project.
- Open dashboard.
- Open settings.
- Toggle terminal.
- Toggle file explorer.
- Switch workspace layout.
- Build project.
- Reload preview.
- Open environment information.

Commands must invoke actual application actions.

Do not advertise unavailable commands.

---

# 17. Architecture and Implementation Constraints

This is a UI/UX transformation, not an excuse to rewrite the underlying execution engine.

The implementation must preserve the existing architecture.

## 17.1 Mandatory Existing Architecture Preservation

Preserve:

- `ExecutionEnvironment`.
- `UnkernelEnvironment`.
- Filesystem bridge.
- Shell execution.
- Agent runtime.
- LLM provider abstractions.
- Tool execution framework.
- Build manager.
- Preview server.
- Preview controller.
- Preview iframe sandbox.
- Project persistence.
- Netlify configuration generation.
- Existing notification system.

Do not replace working functionality with mock implementations.

## 17.2 State Management

Use the existing React and TanStack Query architecture.

Separate:

- Application navigation state.
- Workspace layout state.
- Project state.
- Conversation state.
- Agent execution state.
- Environment state.
- Build state.
- Preview state.
- Inspector state.

Avoid duplicating state already owned by existing controllers and hooks.

Where an existing hook is the source of truth, new components should consume that hook rather than implement another state machine.

## 17.3 Component Architecture

Organize the UI into reusable components.

Suggested structure:

```text
src/ui/
├── app/
│   ├── app-shell.tsx
│   ├── app-sidebar.tsx
│   ├── app-header.tsx
│   └── command-palette.tsx
│
├── dashboard/
│   ├── dashboard-page.tsx
│   ├── welcome-section.tsx
│   ├── prompt-composer.tsx
│   ├── template-gallery.tsx
│   ├── recent-projects.tsx
│   └── project-card.tsx
│
├── workspace/
│   ├── workspace-page.tsx
│   ├── workspace-header.tsx
│   ├── workspace-layout.tsx
│   ├── workspace-panels.tsx
│   ├── workspace-toolbar.tsx
│   └── workspace-layout-presets.tsx
│
├── chat/
│   ├── chat-panel.tsx
│   ├── chat-message.tsx
│   ├── chat-composer.tsx
│   ├── chat-history.tsx
│   ├── agent-activity.tsx
│   ├── tool-execution.tsx
│   └── build-summary.tsx
│
├── inspector/
│   ├── inspector-panel.tsx
│   ├── inspector-tabs.tsx
│   ├── file-explorer.tsx
│   ├── file-viewer.tsx
│   ├── change-explorer.tsx
│   ├── environment-view.tsx
│   └── diagnostics-view.tsx
│
├── preview/
│   └── Existing preview components
│
├── terminal/
│   └── Existing terminal components
│
├── settings/
│   ├── settings-page.tsx
│   ├── general-settings.tsx
│   ├── provider-settings.tsx
│   ├── preview-settings.tsx
│   └── environment-settings.tsx
│
├── components/
│   └── Existing shared components
│
└── hooks/
    └── Workspace-specific hooks
```

This is a suggested organization.

The implementation agent must first inspect the actual repository and reuse or reorganize existing components where appropriate.

Do not mechanically create files for every suggested filename.

## 17.4 Panel Management

Use a suitable resizable-panel implementation.

Before introducing a dependency:

1. Inspect existing dependencies.
2. Determine whether a suitable implementation already exists.
3. Verify React and Vite compatibility.
4. Evaluate accessibility.
5. Avoid unnecessary dependencies.

## 17.5 Persistence

Persist the appropriate UI state.

Examples:

- Sidebar collapsed state.
- Workspace layout preset.
- Panel dimensions.
- Inspector selected tab.
- Bottom panel visibility.
- Theme.
- Project-specific workspace preferences.

Use appropriate storage boundaries.

Project-specific preferences must not accidentally leak between projects.

Do not assume UI persistence proves project filesystem persistence.

The existing Definition of Done identifies a remaining browser-reload persistence proof. Address that separately and accurately.

---

# 18. Performance Requirements

The UI must remain responsive while the agent is executing commands and building websites.

## 18.1 Rendering

Avoid:

- Unnecessary full-workspace rerenders.
- Repeated expensive filesystem scans.
- Re-rendering every chat message during token streaming.
- Excessive polling.
- Expensive syntax highlighting on invisible files.
- Blocking animations.

## 18.2 Large Conversations

Support long conversations.

Requirements:

- Efficient message rendering.
- Appropriate memoization.
- Virtualization when justified by measurements.
- Stable scrolling.
- No unnecessary DOM growth.

## 18.3 Lazy Loading

Consider lazy loading:

- Settings sections.
- Advanced inspector panels.
- File viewers.
- Heavy syntax-highlighting dependencies.
- Additional development tools.

Do not delay rendering of the initial application shell.

## 18.4 Performance Acceptance

Use actual measurements.

Target:

- No UI freezes during builds.
- No unnecessary main-thread blocking.
- Smooth panel interactions.
- Stable chat streaming.
- Responsive preview interactions.

Retain and extend the existing performance acceptance infrastructure.

---

# 19. Error Handling and Empty States

Every major component must have intentional states.

Implement:

- Loading.
- Empty.
- Success.
- Failure.
- Disabled.
- Unavailable.
- Recovering.

Examples:

### No projects

Explain how to create the first project.

### No conversation

Display the welcome prompt.

### No files

Explain that files will appear when the project is initialized.

### No preview

Explain that a successful build or running application is required.

### Environment unavailable

Explain what is unavailable and how the user can retry where supported.

### Build failure

Show a concise error summary and provide access to technical details.

### Provider misconfiguration

Explain what configuration is missing without exposing sensitive values.

Never show a blank panel when a useful explanation can be provided.

---

# 20. Testing Requirements

The UI redesign must be comprehensively tested.

Do not treat successful compilation as evidence that the UX works.

## 20.1 Unit Tests

Test:

- Sidebar state.
- Navigation.
- Prompt composer.
- Keyboard interactions.
- Workspace layout.
- Panel resizing state.
- Project cards.
- Chat messages.
- Activity timeline.
- Inspector tabs.
- File explorer.
- Theme switching.
- Settings.
- Empty states.
- Error states.

## 20.2 Component Tests

Use the existing testing framework and conventions.

Test accessible roles and observable behaviour rather than implementation-specific CSS classes.

## 20.3 Integration Tests

Verify:

1. Creating a project from the dashboard.
2. Opening an existing project.
3. Sending a prompt.
4. Receiving agent messages.
5. Rendering tool activities.
6. Updating the file explorer after file writes.
7. Displaying terminal output.
8. Showing build progress.
9. Rendering a successful preview.
10. Displaying build failures.
11. Switching workspace layouts.
12. Restoring UI preferences.
13. Switching between projects.
14. Returning to a previous conversation.

## 20.4 End-to-End Tests

Use browser automation to test realistic workflows.

### Scenario A: First website

1. Open Larpable.
2. Enter a website description.
3. Create a project.
4. Wait for environment initialization.
5. Observe agent activity.
6. Verify files are created.
7. Verify a successful build.
8. Verify the preview renders.

### Scenario B: Modify a website

1. Open an existing project.
2. Send a modification prompt.
3. Observe modified-file information.
4. Verify the new build.
5. Verify the updated preview.

### Scenario C: Developer workflow

1. Open the file explorer.
2. Inspect a source file.
3. Open the terminal.
4. Execute a command.
5. Open build output.
6. Return to preview mode.

### Scenario D: Responsive workspace

1. Open the dashboard at desktop width.
2. Open a project.
3. Resize the viewport.
4. Verify tablet layout.
5. Verify mobile layout.
6. Test touch interactions.
7. Verify no horizontal overflow.

### Scenario E: Persistence

1. Create a project.
2. Change the workspace layout.
3. Reload the browser.
4. Verify the appropriate UI preferences.
5. Verify project restoration.
6. Verify project files and conversation history where persistence supports them.

Do not mark this scenario successful unless the underlying persistence is actually demonstrated.

---

# 21. Accessibility Requirements

Target WCAG 2.2 AA where applicable.

Requirements:

- Semantic HTML.
- Keyboard-accessible navigation.
- Visible focus states.
- Sufficient colour contrast.
- Screen-reader labels.
- Accessible dialogs.
- Accessible tabs.
- Accessible resizable controls.
- Reduced-motion support.
- Proper form labels.
- Appropriate live regions for execution updates.

Streaming agent output must not cause excessive or disruptive screen-reader announcements.

---

# 22. Implementation Phases

Implement the transformation incrementally.

## Phase 1: Design Foundation

- Audit existing UI components.
- Establish design tokens.
- Standardize shared components.
- Establish typography and spacing.
- Implement theme consistency.
- Build application shell.

Deliverable: Consistent visual foundation.

## Phase 2: Dashboard

- Implement new landing page.
- Implement prompt composer.
- Implement suggested prompts.
- Implement template gallery.
- Improve project cards.
- Implement project navigation.

Deliverable: Lovable-inspired creation experience.

## Phase 3: Workspace Redesign

- Implement three-region layout.
- Implement resizable panels.
- Introduce workspace presets.
- Improve workspace header.
- Improve panel navigation.

Deliverable: Modern integrated development workspace.

## Phase 4: AI Chat and Agent Activity

- Redesign chat messages.
- Improve markdown rendering.
- Implement structured activity timeline.
- Improve tool execution presentation.
- Improve execution states.
- Improve stop/cancel interaction.

Deliverable: Polished AI development experience.

## Phase 5: Developer Tools

- Improve file explorer.
- Introduce inspector tabs.
- Introduce change explorer.
- Improve terminal integration.
- Introduce build output panel.
- Improve environment information.

Deliverable: Bolt.new-inspired development experience.

## Phase 6: Preview Experience

- Improve preview toolbar.
- Improve preview empty states.
- Improve loading states.
- Improve responsive preview controls.
- Implement fullscreen mode.
- Improve error presentation.

Deliverable: Preview-first experience.

## Phase 7: Settings and Preferences

- Consolidate settings.
- Introduce workspace preferences.
- Persist layouts.
- Improve provider configuration.
- Improve environment information.

Deliverable: Consistent configuration experience.

## Phase 8: Responsive and Accessibility

- Improve tablet layout.
- Improve mobile layout.
- Fix touch-target failures.
- Improve keyboard navigation.
- Improve accessibility.
- Verify reduced-motion behaviour.

Deliverable: Responsive application.

## Phase 9: Testing and Optimization

- Run unit tests.
- Run integration tests.
- Run E2E tests.
- Run mobile acceptance.
- Run performance acceptance.
- Verify existing functionality.
- Update documentation.

Deliverable: Production-ready UI transformation.

---

# 23. Explicit Acceptance Criteria

The implementation is complete only when all applicable criteria below are satisfied.

## Dashboard

- [ ] The landing page has a clear, prominent AI prompt composer.
- [ ] Users can create a project directly from the landing page.
- [ ] Suggested prompts populate the composer.
- [ ] Recent projects are displayed.
- [ ] Project cards use actual project information.
- [ ] Users can open existing projects.
- [ ] Users can rename and delete projects.
- [ ] An intentional empty state exists.
- [ ] The navigation is consistent across application surfaces.

## Workspace

- [ ] The workspace uses a coherent three-region layout.
- [ ] Chat and preview are visible in the default desktop layout.
- [ ] The inspector can be opened and closed.
- [ ] The bottom panel can be opened and closed.
- [ ] Panels are resizable.
- [ ] Panel dimensions persist appropriately.
- [ ] Workspace presets function correctly.
- [ ] Switching layouts does not lose project or conversation state.

## AI Chat

- [ ] Messages render correctly.
- [ ] Streaming works.
- [ ] Markdown is supported.
- [ ] Code blocks are readable and copyable.
- [ ] Tool activities are displayed in human-readable form.
- [ ] Actual execution states are reflected.
- [ ] Users can stop an active execution.
- [ ] Long conversations remain usable.
- [ ] Conversation history is restored where persistence supports it.

## Developer Tools

- [ ] File explorer reflects the actual guest filesystem.
- [ ] File selection displays actual file content.
- [ ] Created and modified files are identifiable.
- [ ] Terminal functionality is preserved.
- [ ] Build output is accessible.
- [ ] Environment information reflects actual runtime facts.
- [ ] No simulated execution results are displayed.

## Preview

- [ ] Existing preview functionality is preserved.
- [ ] Browser navigation works.
- [ ] The displayed address follows actual frame navigation.
- [ ] Desktop, tablet and mobile viewport controls work.
- [ ] Preview states are visually clear.
- [ ] Build failures are communicated accurately.
- [ ] Fullscreen mode works.
- [ ] The preview sandbox is not weakened.

## Settings

- [ ] Settings are consistently organized.
- [ ] Existing provider settings work.
- [ ] Existing preview settings work.
- [ ] Theme switching works.
- [ ] Workspace preferences persist.
- [ ] Sensitive values remain appropriately protected.

## Responsive Design

- [ ] Desktop layout works.
- [ ] Tablet layout works.
- [ ] Mobile layout works.
- [ ] No horizontal overflow occurs.
- [ ] Primary mobile controls meet the 44 px touch-target requirement.
- [ ] Safe areas are respected.
- [ ] Mobile panel switching works.

## Quality

- [ ] Existing unit tests pass.
- [ ] New unit tests pass.
- [ ] Integration tests pass.
- [ ] Relevant E2E tests pass.
- [ ] TypeScript typecheck passes.
- [ ] Production build succeeds.
- [ ] Existing Linux execution functionality remains intact.
- [ ] Existing security boundaries remain intact.
- [ ] Performance acceptance passes.
- [ ] Documentation is updated.
- [ ] Changelog is updated.

---

# 24. Explicit Non-Goals

The following are not required for this UI transformation:

1. Replacing unkernel.
2. Rewriting the AI agent.
3. Replacing the LLM provider abstraction.
4. Replacing the existing filesystem bridge.
5. Replacing the terminal execution engine.
6. Rewriting the build manager.
7. Rewriting the preview server.
8. Introducing a mandatory application backend.
9. Implementing multi-user collaboration.
10. Implementing billing.
11. Implementing a complete VS Code replacement.
12. Implementing a full browser DevTools replacement.

These may be considered independently in future product development.

---

# 25. Implementation Instructions to the AI Coding Agent

You are responsible for implementing this PRD in the existing `jymchng/larpable` repository.

This is an enhancement of an existing application, not a greenfield implementation.

Before modifying anything:

1. Inspect the complete repository.
2. Read the existing README.
3. Read `prds/01-whole-prd.md`.
4. Read the UI architecture and existing components.
5. Inspect existing hooks and state ownership.
6. Inspect the preview architecture.
7. Inspect the terminal architecture.
8. Inspect existing tests.
9. Inspect `docs/definition-of-done.md`.
10. Inspect existing mobile and performance acceptance reports.

## 25.1 Repository-First Development

The implementation must be based on the actual codebase.

Do not assume the suggested component names or structures already exist.

Do not duplicate existing functionality.

Do not remove existing functionality simply because it is inconvenient to integrate with the new design.

## 25.2 Design Exploration

Before implementation:

- Examine Lovable's current public interface.
- Examine Bolt.new's current public interface.
- Examine Replit's relevant workspace patterns.
- Identify the UX patterns worth adopting.
- Produce a short internal design assessment.
- Map the proposed design to the existing application architecture.

The objective is a cohesive product, not a collection of copied components.

## 25.3 Implementation Discipline

Implement the phases incrementally.

For each phase:

1. Define the scope.
2. Inspect affected components.
3. Implement the changes.
4. Write or update tests.
5. Run relevant tests.
6. Verify the visual result.
7. Fix regressions.
8. Update documentation.

Do not proceed while leaving known regressions in the completed phase.

## 25.4 Design Quality

Do not settle for a minimally functional interface.

Pay particular attention to:

- Spacing.
- Alignment.
- Typography.
- Visual hierarchy.
- Responsive behaviour.
- Empty states.
- Loading states.
- Micro-interactions.
- Consistency.
- Accessibility.

The resulting application should look like a professionally designed commercial AI product.

Avoid generic AI-generated dashboard aesthetics.

Do not indiscriminately fill the interface with cards, borders, gradients and badges.

Use whitespace intentionally.

## 25.5 Technical Quality

- Preserve strict TypeScript.
- Follow existing repository conventions.
- Use existing dependencies where possible.
- Avoid unnecessary abstractions.
- Avoid duplicate state management.
- Keep components appropriately scoped.
- Keep business logic outside presentational components.
- Add appropriate public documentation.
- Preserve existing security guarantees.
- Maintain backward compatibility with existing project data.

## 25.6 Final Verification

Before declaring completion, run:

```bash
bun run typecheck
bun run test
bun run build
```

Also run the applicable acceptance commands:

```bash
bun run acceptance:ui
bun run acceptance:preview
bun run acceptance:mobile
```

Run guest tests where the environment permits:

```bash
LARPABLE_GUEST_TESTS=1 bun run test:guest
```

Record any unavailable or failed acceptance tests honestly.

Do not claim that an acceptance criterion has passed without evidence.

## 25.7 Documentation

Update:

- README.md.
- CHANGELOG.md.
- Relevant architecture documentation.
- UI documentation.
- Mobile documentation.
- Definition of Done.

Document new components, state ownership, workspace layouts and important UX decisions.

---

# 26. Final Product Vision

The finished Larpable should provide an experience where a user can open the application, describe a website and immediately understand how to bring that idea to life.

The user should not feel that they are operating a complicated Linux development environment.

Instead, they should feel that they are working with an intelligent website-building assistant that happens to provide powerful developer tools when needed.

The ideal experience is:

**Dashboard → Describe → Generate → Preview → Iterate → Build → Export.**

The AI agent should be the primary interaction mechanism.

The preview should be the primary visual artifact.

The development environment should be powerful but unobtrusive.

The terminal, filesystem and build system should remain genuine and accessible.

Most importantly, Larpable must retain its defining technical advantage:

**The browser is the development machine.**

The UI should make this architecture feel effortless rather than exposing its complexity to every user.