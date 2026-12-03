# Plugin System PRD

**Status:** Proposed  
**Scope:** Core platform capability  
**Repository:** Larpable  
**Branch:** `feat/plugin-system-prd`

## 1. Mission

Larpable MUST support an extensible plugin system.

Plugins are first-class extensions that allow users and third-party developers to add capabilities to Larpable without modifying its core source code.

The plugin architecture must cover the application, AI agent, workspace, and development environment. It must not be designed as a tool-only extension mechanism.

The core application must remain useful without any third-party plugins installed.

## 2. Product Principles

- **Extensible by default:** New capabilities should be implementable as plugins when they do not belong in the core.
- **Explicit contracts:** Plugins interact with documented, versioned APIs rather than internal application modules.
- **Capability-based security:** A plugin receives only the permissions and host capabilities it has been granted.
- **Browser-native:** Plugin support must preserve Larpable's browser-native execution model. A mandatory plugin backend is not acceptable.
- **Discoverable:** Users can browse, install, configure, disable, update, and uninstall plugins through Settings.
- **Composable:** Plugins can contribute multiple extension types and depend on other plugins.
- **Reliable:** A failing plugin must not crash the application or interrupt an unrelated agent run.
- **Reversible:** Plugin installation, updates, and removal must not silently damage projects or user data.

## 3. Plugin Extension Points

The plugin API must support the following extension points. The architecture must allow additional extension points to be introduced through future API versions.

### 3.1 Agent Tools

Plugins can register tools for the AI agent.

Requirements:
- Define tools using a validated, provider-independent schema.
- Register tools dynamically when a plugin is enabled.
- Validate arguments before invoking plugin code.
- Return structured results and bounded text output.
- Support read-only and mutating tool classifications.
- Support cancellation, timeouts, and execution limits.
- Namespace tool names to prevent collisions.
- Expose only tools available in the current project/session context.
- Allow a plugin to withdraw tools when disabled or unavailable.

### 3.2 Skills and Instructions

Plugins can contribute reusable agent instructions and skills.

Requirements:
- Support named skills with descriptions and instruction content.
- Allow the agent to discover applicable skills.
- Support explicit invocation and context-based availability.
- Support project-level and global skills.
- Define deterministic precedence when skills conflict.
- Keep skill content separate from system-level security rules.
- Never allow a plugin to override platform safety boundaries or hidden system instructions.

### 3.3 Agents

Plugins can register specialized agents.

Requirements:
- Define agent identity, description, model/provider requirements, instructions, and available tools.
- Support agent-specific configuration.
- Support controlled delegation and handoff.
- Respect the host conversation and execution lifecycle.
- Prevent unauthorized privilege escalation during handoff.
- Clearly identify plugin-provided agents in the UI.

### 3.4 Workflows

Plugins can contribute reusable workflows.

Requirements:
- Support ordered steps and conditional execution.
- Allow steps to invoke approved tools and agents.
- Support user input and approval checkpoints.
- Expose execution progress and failures.
- Support cancellation and resumability where practical.
- Validate workflow definitions before execution.
- Prevent workflows from bypassing tool permissions.

### 3.5 LLM Providers and Model Adapters

Plugins can add compatible model providers or specialized model adapters.

Requirements:
- Integrate through the existing LLM provider abstraction.
- Support streaming, tool calls, errors, and cancellation.
- Declare supported model capabilities.
- Keep credentials in host-managed secret storage.
- Never expose provider credentials to the guest filesystem, generated projects, or untrusted plugin code by default.
- Allow users to configure provider-specific settings.

### 3.6 MCP Integrations

Plugins may expose or configure Model Context Protocol integrations.

Requirements:
- Support MCP tools and resources through a dedicated adapter.
- Make transport support explicit and capability-detected.
- Do not assume that arbitrary local stdio processes can be launched directly by a browser.
- Support browser-compatible remote transports only where the browser's networking and security constraints permit them.
- Require explicit endpoint and permission configuration.
- Treat remote MCP servers as untrusted external systems.
- Apply the same tool validation, timeout, cancellation, and permission rules as native plugin tools.

### 3.7 Workspace and UI Contributions

Plugins can contribute UI capabilities through documented extension slots.

Potential contribution points include:
- Settings sections.
- Workspace panels.
- Inspector tabs.
- Bottom-panel tabs.
- Toolbar actions.
- Command-palette commands.
- Project creation templates.
- File viewers and preview handlers.
- Context-menu actions.
- Status indicators and notifications.

Requirements:
- UI contributions must use documented host components and extension APIs.
- Plugins must not modify or replace arbitrary core UI internals.
- Extension slots must have stable identifiers and documented lifecycle behaviour.
- Contributions must be removable immediately when a plugin is disabled.
- Plugin UI must respect themes, accessibility, responsive layouts, and existing design tokens.

## 4. Plugin Manifest

Every plugin must provide a manifest that can be validated without executing plugin code.

The manifest must declare:

- Unique plugin identifier.
- Display name.
- Version.
- Description.
- Author or publisher.
- Plugin API compatibility range.
- Entry point or declarative contribution files.
- Extension points used.
- Required and optional capabilities.
- Permissions requested.
- Plugin dependencies and version constraints.
- Configuration schema.
- Optional homepage, documentation, and support links.

Use a stable reverse-domain or similarly collision-resistant identifier. Plugin identifiers must not be derived solely from display names.

Reject malformed manifests, incompatible API versions, duplicate identifiers, unresolved dependencies, and invalid contribution definitions before activation.

## 5. Plugin Package and Distribution

Define a portable, versioned plugin package format.

Requirements:
- A plugin package contains its manifest and declared assets/code.
- Package metadata must be inspectable before installation.
- Pin installed versions and retain integrity metadata.
- Support local plugin packages for development and private distribution.
- Design for a public or private plugin registry without making a registry mandatory.
- Registry metadata and package downloads must be treated as untrusted input.
- Support dependency resolution and conflict reporting.
- Do not silently install transitive dependencies without showing the dependency relationship.
- Avoid requiring plugins to be published to a single vendor-controlled marketplace.

The exact archive format and registry protocol should be selected after evaluating browser storage, package size, caching, and integrity-verification constraints.

## 6. Plugin Runtime and Isolation

Plugin code is untrusted by default.

Requirements:
- Do not execute downloaded plugin code in the application's privileged JavaScript context.
- Define a sandboxed runtime with a narrow message-based host bridge.
- Prefer Web Workers for non-DOM plugin execution where compatible.
- Isolate plugin UI contributions from privileged host state.
- Do not expose unrestricted `window`, IndexedDB, localStorage, filesystem, network, or environment objects.
- Provide explicit host APIs for approved operations.
- Validate every message crossing the plugin boundary.
- Enforce execution timeouts, cancellation, and bounded payload sizes.
- Handle plugin crashes and malformed responses without crashing the host.
- Document any browser limitation that prevents a permission or isolation guarantee.

If a required isolation property cannot be guaranteed by the chosen browser primitive, the capability must be restricted or require an explicit trust decision. Do not describe a normal Web Worker as a complete security boundary.

## 7. Permissions and Trust

Use explicit, capability-based permissions.

Potential permissions include:
- Read project files.
- Write project files.
- Execute shell commands.
- Access project metadata.
- Register agent tools.
- Invoke other plugins.
- Access network endpoints.
- Access configured provider credentials through a host-mediated operation.
- Contribute workspace UI.
- Read or modify plugin-owned storage.

Requirements:
- Display requested permissions before installation.
- Explain permissions in understandable language.
- Require explicit approval for sensitive permissions.
- Grant only the permissions selected by the user.
- Allow permissions to be reviewed and revoked in Settings.
- Re-check permissions at invocation time.
- Deny by default.
- Do not treat installation as blanket consent to every future permission.
- Permission revocation must take effect without requiring an application reload where practical.

Plugins must never receive raw provider secrets by default. Use host-mediated credential operations with narrowly scoped requests.

## 8. Plugin Lifecycle

Define and document a deterministic lifecycle:

1. Discover.
2. Validate package and manifest.
3. Resolve dependencies.
4. Present permissions and trust information.
5. Install.
6. Configure.
7. Activate.
8. Register contributions.
9. Run.
10. Deactivate.
11. Uninstall.

Requirements:
- Activation must be idempotent.
- Failed activation must roll back partial registrations.
- Deactivation must unregister tools, commands, panels, listeners, and other contributions.
- Disabling a plugin must not delete its configuration or data.
- Uninstalling must explain what plugin-owned data will be removed or retained.
- Plugin updates must not activate an incompatible version.
- Support recovery from failed updates.
- Prevent duplicate event listeners and duplicate registrations after reactivation.

## 9. Plugin Storage and Configuration

Support separate storage scopes:

- Global plugin configuration.
- Per-project plugin configuration.
- Plugin-owned persistent data.
- Temporary session state.

Requirements:
- Namespace all plugin-owned data by plugin identifier.
- Validate configuration against the manifest schema.
- Provide typed host APIs for storage.
- Enforce storage quotas and report quota failures.
- Do not expose another plugin's private storage.
- Preserve configuration when a plugin is disabled.
- Make data migration explicit and versioned.
- Ensure project export/import behaviour for project-scoped plugin configuration is documented.

## 10. Dependency and Compatibility Management

Requirements:
- Support declared plugin dependencies with version ranges.
- Detect dependency cycles.
- Detect incompatible versions before activation.
- Explain missing, disabled, and conflicting dependencies.
- Define whether dependencies can be optional.
- Prevent dependency activation from silently expanding permissions.
- Show the dependency graph in plugin details.
- Define compatibility between plugins and the Plugin API version.
- Provide a clear error when a plugin requires a newer Larpable version.

## 11. Settings: Plugin Management

Add a first-class **Plugins** section to Settings.

It must provide:

- Installed plugins.
- Available/discoverable plugins.
- Plugin details.
- Install and uninstall actions.
- Enable and disable controls.
- Update notifications and update actions.
- Permission review and revocation.
- Plugin configuration.
- Dependency and compatibility status.
- Plugin logs and recent errors.
- Local package installation.
- Developer mode controls.

Each plugin entry should show its name, icon, publisher, version, short description, enabled state, and warning state where applicable.

The interface must work on mobile and desktop and follow Larpable's existing theme and component system.

## 12. Plugin Discovery and Registry UX

Provide a registry-independent discovery interface.

Requirements:
- Search by name, description, publisher, and category.
- Filter by extension point and compatibility.
- Show publisher and package provenance.
- Show requested permissions before installation.
- Display version, changelog, and dependencies.
- Distinguish installed, update-available, incompatible, and untrusted plugins.
- Support adding or removing registry sources.
- Do not imply that a plugin is verified merely because it appears in a registry.

A built-in public marketplace is a later delivery phase; the plugin runtime and local installation path must not depend on it.

## 13. Developer Experience

Provide a documented plugin development kit.

Requirements:
- TypeScript types for manifests, extension APIs, contexts, and contributions.
- A minimal plugin template.
- Local development loading and hot reload where safe.
- Manifest validation tooling.
- Package/build tooling.
- Plugin API reference and examples.
- A compatibility test harness.
- A sample plugin demonstrating at least one agent tool, one Settings contribution, and plugin configuration.
- Clear error messages for invalid manifests and failed lifecycle hooks.

Plugin authors must not need to fork Larpable or import private application modules.

## 14. Observability and Diagnostics

Provide per-plugin diagnostics:

- Installation and activation status.
- Current version and API compatibility.
- Granted permissions.
- Dependency status.
- Recent lifecycle events.
- Tool invocation failures.
- Runtime errors.
- Timeout and cancellation events.

Logs must be bounded, scoped to the plugin, and redact secrets. A plugin must not be able to read another plugin's logs unless explicitly granted a suitable capability.

## 15. Backward Compatibility

- Existing built-in tools and providers must continue to work.
- Existing built-in functionality should migrate behind the same extension contracts where practical.
- Do not force core functionality to be packaged as downloadable plugins.
- Built-in extensions may use trusted internal registration paths, but must conform to the public contribution contracts.
- Existing projects must continue to open without plugin installation.
- Missing or incompatible plugins must not prevent a project from loading.
- The plugin system must not change the existing execution-environment abstraction or make unkernel a plugin dependency.

## 16. Architecture Boundaries

Keep the plugin subsystem modular. At minimum, define separate responsibilities for:

- Manifest parsing and validation.
- Package loading and integrity verification.
- Registry/discovery adapters.
- Dependency resolution.
- Permission and trust management.
- Plugin lifecycle management.
- Sandboxed runtime.
- Host capability bridge.
- Extension-point registries.
- Plugin storage and configuration.
- Diagnostics and logging.
- Settings UI.

The agent tool registry should consume registered plugin tools through a stable adapter. It must not become the plugin manager itself.

The LLM provider abstraction should remain independent of plugin installation and lifecycle management.

The UI must consume extension contributions through stable registries rather than importing plugin implementation modules directly.

## 17. Delivery Phases

### Phase 1 — Contracts and Local Plugins
- Define manifest and API versioning.
- Define extension-point contracts.
- Implement validation and local package loading.
- Implement lifecycle management.
- Implement permission model.
- Add plugin Settings page.
- Support agent tool contributions.
- Add configuration and plugin-scoped storage.
- Add a sample plugin.

### Phase 2 — Agent Ecosystem
- Add skills and instruction contributions.
- Add specialized agents.
- Add workflows.
- Add MCP adapter with browser-compatible transports.
- Add provider/model adapters.

### Phase 3 — Workspace Extensions
- Add workspace panels and inspector tabs.
- Add command-palette and toolbar contributions.
- Add templates, file viewers, and preview handlers.
- Add UI extension sandbox and compatibility tests.

### Phase 4 — Distribution
- Add registry source management.
- Add discovery and search.
- Add package integrity and provenance display.
- Add version updates and rollback.
- Add private registry support.

Do not postpone the manifest, permissions, lifecycle, or isolation design until the marketplace phase. These are foundational.

## 18. Testing Requirements

### Unit Tests
- Manifest validation.
- API compatibility checks.
- Identifier uniqueness.
- Dependency resolution and cycle detection.
- Permission evaluation and revocation.
- Configuration validation.
- Storage isolation.
- Lifecycle transitions and rollback.
- Contribution registration and cleanup.

### Integration Tests
- Install, enable, configure, disable, and uninstall a local plugin.
- Register and invoke a plugin-provided agent tool.
- Reject an invocation without the required permission.
- Fail safely when plugin activation throws.
- Cancel and time out plugin operations.
- Resolve and reject dependency graphs.
- Preserve existing projects when plugins are missing or disabled.
- Ensure plugin removal cleans up all contributions.

### Security Tests
- Malformed manifest and package rejection.
- Path traversal and package extraction attacks.
- Unauthorized host API calls.
- Cross-plugin storage access.
- Permission revocation during a session.
- Oversized messages and output.
- Infinite loops and non-responsive plugins.
- Secret exposure through logs, tool results, or plugin context.
- Attempts to access host globals or privileged application state.

### Browser Acceptance
- Install a local plugin in the browser.
- Enable and disable it without reloading the application.
- Invoke a plugin tool from the agent.
- Configure the plugin in Settings.
- Verify a failing plugin does not interrupt a separate agent run.
- Verify the plugin works after a page reload.
- Verify the application remains usable when all third-party plugins are disabled.

## 19. Acceptance Criteria

The plugin system is not complete until:

1. A third-party plugin can be developed without modifying Larpable core code.
2. A local plugin package can be validated and installed.
3. Users can enable, disable, configure, update, and uninstall plugins.
4. Plugins can contribute agent tools through the public API.
5. Plugin permissions are explicit, reviewable, and enforceable.
6. Plugin execution is isolated from privileged host application state.
7. Plugin failures do not crash the application or unrelated agent runs.
8. Plugin lifecycle cleanup removes all registered contributions.
9. Plugin configuration and data are isolated and persistent.
10. API and dependency incompatibilities are detected before activation.
11. The architecture supports skills, agents, workflows, providers, MCP integrations, and workspace UI contributions.
12. Existing built-in tools, providers, projects, and workflows continue to work.
13. The browser-native architecture remains intact; no mandatory backend is introduced.
14. Unit, integration, security, and browser acceptance tests cover the implemented capabilities.
15. Documentation accurately distinguishes implemented capabilities from planned extension points.

## 20. Implementation Instructions

- Study the current repository and existing PRDs before implementation.
- Do not assume the proposed interfaces already exist.
- Inspect the current agent tool registry, LLM provider abstraction, Settings architecture, persistence layer, and browser runtime constraints.
- Produce an architecture proposal and a dependency-ordered implementation plan before changing code.
- Preserve current behaviour and avoid unrelated refactors.
- Implement incrementally, with tests for every phase.
- Do not claim an extension point is supported until its API, lifecycle, permissions, UI, and tests exist.
- Update the README, changelog, API documentation, and Definition of Done as capabilities ship.
- Record limitations explicitly rather than introducing insecure browser workarounds.
