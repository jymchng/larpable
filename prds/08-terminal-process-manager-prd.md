# Larpable — First-Class Terminal & Process Manager

**Project:** Larpable  
**Component:** Terminal & Process Manager  
**Runtime:** Unkernel  
**Language:** TypeScript  
**Architecture:** Browser-native, event-driven, workspace-centric  
**Status:** Implementation specification

# 1. Vision

Build a first-class terminal and process management experience for Larpable, backed directly by the Unkernel Linux environment.

The terminal must provide an interactive shell experience, while the process manager provides visibility and control over commands and long-running processes.

Users must be able to run commands, interact with shells, inspect output, manage background processes, and monitor development servers without leaving Larpable.

The agent and user must share the same Unkernel execution environment.

**Unkernel owns execution. Larpable provides the interface.**

# 2. Product Goals

- Interactive terminal sessions.
- Multiple terminal tabs.
- Persistent long-running processes.
- Process discovery and management.
- Streaming stdout and stderr.
- Interactive stdin.
- Command cancellation.
- Working-directory management.
- Environment variable support.
- Shell integration.
- Agent-initiated command visibility.
- Development-server management.
- Terminal-to-Explorer integration.
- Terminal-to-agent integration.
- Reliable lifecycle management.

# 3. Architecture

```text
                  LARPABLE
                      |
          +-----------+-----------+
          |                       |
       TERMINAL              PROCESS MANAGER
          |                       |
          +-----------+-----------+
                      |
               EXECUTION SERVICE
                      |
              ExecutionEnvironment
                      |
                   UNKERNEL
                      |
                Linux Processes
                      |
             Filesystem / Network
```

Reuse the existing `ExecutionEnvironment` and Unkernel integration.

Do not introduce a second execution backend.

# 4. Execution Service

Establish or consolidate a typed execution interface.

Conceptual contract:

```typescript
interface ExecutionService {
  createSession(options?: SessionOptions): Promise<TerminalSession>;

  execute(
    command: string,
    options?: ExecuteOptions,
  ): Promise<ExecutionResult>;

  spawn(
    command: string,
    options?: SpawnOptions,
  ): Promise<ProcessHandle>;

  getProcess(id: string): Promise<ProcessInfo>;

  listProcesses(): Promise<ProcessInfo[]>;

  terminate(id: string): Promise<void>;

  subscribe(
    listener: ExecutionEventListener,
  ): () => void;
}
```

This is a conceptual interface. Adapt it to the actual Unkernel SDK capabilities.

Do not assume that a process can survive workspace suspension or runtime restarts. Verify actual lifecycle guarantees.

# 5. Terminal

## 5.1 Terminal UI

Build a polished terminal using an established terminal emulator such as xterm.js, provided it integrates cleanly with the existing architecture.

Requirements:

- ANSI escape sequences.
- Colour support.
- Interactive input.
- Cursor movement.
- Terminal resizing.
- Scrollback.
- Copy and paste.
- Search within output.
- Clear terminal.
- Font-size controls.
- Keyboard shortcuts.
- Multiple terminal tabs.

The terminal must behave like a real Linux terminal, not a command-output text area.

## 5.2 Terminal Sessions

Support multiple independent terminal sessions.

Each session should maintain:

- Session ID.
- Shell.
- Working directory.
- Environment.
- Creation time.
- Lifecycle status.
- Associated process.
- Terminal dimensions.

Users must be able to:

- Create a terminal.
- Rename a terminal tab.
- Switch terminals.
- Close terminals.
- Restart a terminal.
- Interrupt the active command.

Closing a terminal must clearly communicate whether its associated processes will also terminate.

## 5.3 Working Directory

The default working directory must be `/workspace`.

Support:

- `cd`.
- Directory changes through shell commands.
- New terminal sessions.
- Working-directory display.
- Open current directory in Explorer.

The application must not maintain a fake working directory disconnected from the actual shell.

## 5.4 Interactive Input

Support interactive programs where the Unkernel execution backend permits:

- Shell prompts.
- Python REPL.
- Node.js REPL.
- Interactive CLI tools.
- Password and confirmation prompts.

Never log sensitive terminal input unnecessarily.

Do not display secrets typed into hidden terminal prompts.

# 6. Process Manager

## 6.1 Product Definition

Provide a dedicated process manager showing processes launched by Larpable, including those started by the agent and terminal.

It must distinguish:

- Foreground commands.
- Background processes.
- Development servers.
- Build processes.
- Package installations.
- Agent-initiated commands.

## 6.2 Process Information

Each process should expose:

```typescript
interface ProcessInfo {
  id: string;
  command: string;
  cwd: string;
  status:
    | "starting"
    | "running"
    | "completed"
    | "failed"
    | "terminated";
  startedAt: number;
  finishedAt?: number;
  exitCode?: number;
  source: "terminal" | "agent" | "application";
}
```

Include PID, resource usage, and ports only when the backend can reliably provide them.

## 6.3 Process Actions

Support:

- View output.
- Send input where supported.
- Terminate.
- Restart where supported.
- Open associated terminal.
- Open working directory in Explorer.
- Copy command.
- Inspect exit status.

Destructive actions require confirmation where appropriate.

Do not claim that a process has terminated until the backend confirms its state.

## 6.4 Long-Running Processes

Support development processes such as:

```bash
npm run dev
uv run fastapi dev
cargo watch
python -m http.server
```

Requirements:

- Stream output.
- Maintain process identity.
- Allow process termination.
- Detect process completion.
- Preserve output within defined limits.
- Avoid spawning duplicate servers accidentally.
- Clearly display unavailable or disconnected process states.

# 7. Agent Integration

The existing agent runtime must remain the only agent execution loop.

Agent-issued shell commands must appear in the process manager.

Requirements:

1. Display commands initiated by the agent.
2. Stream command output into the existing tool activity timeline.
3. Allow users to inspect full output in the terminal.
4. Link process records to the originating agent run.
5. Support cancellation through existing tool cancellation.
6. Keep terminal and agent execution in the same Unkernel workspace.
7. Ensure agent commands and user commands share the same filesystem.

Do not create a second shell execution implementation.

# 8. Terminal and Explorer Integration

- Open the terminal at the selected Explorer directory.
- Open a process's working directory in Explorer.
- Detect files created or modified by terminal commands.
- Refresh Explorer state after relevant filesystem changes.
- Allow copying file paths into the terminal.
- Allow selecting terminal output paths to open files in Explorer where reliably identifiable.

The terminal must not maintain an independent project filesystem.

# 9. Development Server Integration

Detect development servers and expose their status.

Where supported, identify:

- Process.
- Command.
- Listening port.
- Local URL.
- Preview availability.

Provide:

- Open Preview.
- Copy URL.
- Stop server.
- Restart server.

Do not infer a server is ready solely because its process exists. Use an actual readiness check.

Integrate with Larpable's existing preview architecture and preserve its security boundaries.

# 10. Lifecycle and Reliability

The implementation must explicitly handle:

- Environment unavailable.
- Session creation failure.
- Process spawn failure.
- Process exit.
- User cancellation.
- Runtime disconnection.
- Output stream interruption.
- Browser refresh.
- Workspace suspension.
- Process termination.

Persist terminal metadata where supported.

Do not promise process persistence across runtime restarts unless Unkernel guarantees it.

On reconnection, reconcile displayed process state with the actual backend.

# 11. Security

- Execute commands only within the authorized Unkernel environment.
- Enforce workspace access boundaries.
- Never expose host-machine shell access.
- Do not leak credentials in logs.
- Do not persist terminal passwords.
- Bound output buffers.
- Sanitize terminal-rendered content according to terminal emulator security requirements.
- Require confirmation for destructive process actions.
- Preserve existing environment and preview isolation.

# 12. Performance

- Stream output incrementally.
- Bound scrollback.
- Avoid rerendering the application for every output chunk.
- Support cancellation of subscriptions.
- Avoid leaking terminal sessions.
- Avoid polling excessively.
- Use backend process events where available.
- Keep the Composer and Explorer responsive during long-running processes.

# 13. Responsive Design

Desktop:

- Dedicated terminal surface.
- Multiple tabs.
- Resizable terminal panel.
- Process manager alongside or separately.

Mobile:

- Full-screen terminal.
- Touch-friendly controls.
- Keyboard visibility handling.
- Dedicated process list.
- Simple switching between terminal sessions.

# 14. Testing

## Unit Tests

- Session lifecycle.
- Process lifecycle.
- Output streaming.
- Input forwarding.
- Cancellation.
- Working directory.
- Environment handling.
- Reconnection.
- Process state reconciliation.

## Integration Tests

- Interactive shell.
- Multiple terminal sessions.
- Long-running process.
- Process termination.
- Agent command visibility.
- Terminal-created files appearing in Explorer.
- Development-server readiness detection.
- Browser refresh and reconnection.

## Security Tests

- Environment boundary enforcement.
- Secret redaction.
- Output buffer limits.
- Terminal escape-sequence handling.
- Unauthorized process access.

## Coverage

Greater than 90% coverage for newly introduced business logic.

All existing tests must continue to pass.

# 15. Implementation Phases

**Phase 1 — Execution Foundation**
- Audit Unkernel process and shell capabilities.
- Establish typed execution contracts.
- Implement process lifecycle and event handling.

**Phase 2 — Terminal**
- Implement interactive terminal.
- Multiple terminal sessions.
- Input/output streaming.
- Working-directory management.

**Phase 3 — Process Manager**
- Process discovery.
- Lifecycle controls.
- Output inspection.
- Agent and terminal attribution.

**Phase 4 — Development Servers**
- Server detection.
- Port discovery.
- Readiness checks.
- Preview integration.

**Phase 5 — Integration and Hardening**
- Explorer integration.
- Agent integration.
- Reconnection.
- Security.
- Performance.
- Browser acceptance.

# 16. Definition of Done

- Users can run interactive Linux shell sessions.
- Multiple terminal sessions work independently.
- Long-running processes can be inspected and terminated.
- Agent commands are visible in the process manager.
- Terminal-created files appear in Explorer.
- Development servers can be detected and opened in Preview.
- Runtime disconnections are handled correctly.
- No second execution backend is introduced.
- Greater than 90% coverage for new business logic.
- Existing functionality and tests remain intact.

# 17. Instructions to Implementation Agent

Before implementation:

1. Read repository instructions.
2. Inspect `ExecutionEnvironment`.
3. Inspect the Unkernel SDK and verify actual shell, process, streaming, and lifecycle APIs.
4. Inspect existing terminal and preview implementations.
5. Inspect agent shell tools and cancellation.
6. Identify reusable abstractions.
7. Produce a concise implementation plan.

Do not invent backend capabilities.

Do not implement fake process persistence.

Do not introduce a second execution runtime.

Implement incrementally and validate against a real Unkernel environment.
