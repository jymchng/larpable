# Larpable — Concurrent Agents & Subagent Orchestration

**Project:** Larpable  
**Component:** Agent Orchestration  
**Architecture:** Event-driven, hierarchical, concurrent execution  
**Runtime:** Unkernel  
**Concurrency:** Web Workers  
**Version Control:** Git worktrees  
**Status:** Implementation specification

## 1. Vision

Build a first-class multi-agent orchestration system that allows multiple coding agents to execute tasks concurrently within a single Larpable workspace.

A foreground agent is responsible for the user's primary task. It can independently delegate work to subagents, monitor their progress, receive their results, and integrate their contributions.

For example, a user asks:

> Implement authentication, user management, and an audit logging system.

The foreground agent can delegate:

- Subagent 1: Implement authentication.
- Subagent 2: Implement user management.
- Subagent 3: Implement audit logging.

All three subagents execute concurrently.

Each subagent operates in its own Git worktree, preventing conflicting modifications to the same working tree. They share the same Unkernel workspace, environment, dependencies, and execution infrastructure.

The foreground agent remains the coordinator and is responsible for integrating the results.

**The goal is not simply to run multiple agents. It is to enable structured parallel execution with isolated changes, controlled resource consumption, and reliable integration.**

## 2. Core Principles

1. The foreground agent owns the primary user task.
2. Foreground agents can spawn and manage subagents.
3. Subagents execute concurrently.
4. Each subagent receives its own Git worktree.
5. All agents share the same Unkernel workspace.
6. Concurrency is configurable through application settings.
7. Agent execution must be observable in real time.
8. Agents communicate through structured task results and events.
9. The foreground agent controls delegation and integration.
10. Cancellation and failure must not corrupt other agents' work.
11. Existing agent runtime and tool abstractions must be reused.
12. Do not introduce a second independent agent execution system.

## 3. Architecture

```text
                         USER
                           |
                       COMPOSER
                           |
                    FOREGROUND AGENT
                           |
                    ORCHESTRATOR
                           |
             +-------------+-------------+
             |             |             |
          SUBAGENT 1    SUBAGENT 2    SUBAGENT 3
             |             |             |
          Worker 1      Worker 2      Worker 3
             |             |             |
          Worktree 1    Worktree 2    Worktree 3
             |             |             |
             +-------------+-------------+
                           |
                     UNKERNEL WORKSPACE
                           |
                  Shared Execution Runtime
                           |
                Shared Tools / Environment
                           |
                    Git Repository
```

### Architectural responsibilities

**Foreground Agent**
- Receives the user's task.
- Plans the work.
- Decides what to delegate.
- Creates subagent tasks.
- Monitors subagent progress.
- Reviews results.
- Integrates completed work.
- Reports the final outcome.

**Orchestrator**
- Creates and manages subagent executions.
- Enforces concurrency limits.
- Allocates worktrees.
- Tracks task dependencies.
- Routes events and results.
- Handles cancellation and failures.

**Subagent**
- Executes an assigned task independently.
- Operates within its assigned worktree.
- Reports progress and completion.
- Returns structured results.
- Does not directly modify another agent's worktree.

**Execution Environment**
- Shared Unkernel workspace.
- Shared installed dependencies and environment where compatible.
- Shared execution infrastructure.
- Independent Git working directories.

## 4. Foreground Agent

The foreground agent is the primary agent directly responsible for the user's request.

It must be able to:

- Plan tasks.
- Spawn subagents.
- Assign responsibilities.
- Specify task objectives.
- Provide relevant context.
- Define expected deliverables.
- Set dependencies between tasks.
- Monitor execution.
- Send additional instructions.
- Cancel subagents.
- Receive results.
- Review changes.
- Integrate work.

The foreground agent must remain active while its subagents execute.

It should not unnecessarily block on one subagent when other independent work can proceed.

### 4.1 Delegation

The foreground agent should delegate work when:

- Tasks are independently executable.
- Work can be isolated in separate worktrees.
- Parallel execution provides meaningful time savings.
- A task can be described with a clear objective and deliverable.

Avoid delegation when:

- Tasks are tightly coupled.
- Changes require frequent shared-state modifications.
- The overhead of delegation exceeds the benefit.
- Work depends on unfinished upstream changes.

### 4.2 Task Definition

Every subagent must receive an explicit task specification.

```typescript
interface SubagentTask {
  id: string;
  parentRunId: string;

  title: string;
  description: string;

  instructions: string;
  context: TaskContext;

  dependencies: string[];

  worktree: {
    path: string;
    branch: string;
    baseRef: string;
  };

  status: SubagentStatus;
}
```

Task context should include only relevant information:

- Objective.
- Constraints.
- Relevant files.
- Architectural decisions.
- Expected deliverables.
- Acceptance criteria.
- Dependencies.
- Relevant parent-agent findings.

Do not automatically copy the entire parent conversation into every subagent.

## 5. Subagents

A subagent is an independent agent execution created by a foreground agent.

Each subagent must have:

- Independent agent execution state.
- Independent conversation history.
- Independent task context.
- Independent tool-call lifecycle.
- Independent cancellation.
- Independent Git worktree.
- Structured result reporting.

Subagents must use the same underlying agent runtime and supported model/provider infrastructure as the foreground agent.

### 5.1 Subagent Lifecycle

```text
PENDING
   |
   v
INITIALIZING
   |
   v
RUNNING
   |
   +------> WAITING
   |           |
   |           v
   |         RUNNING
   |
   +------> COMPLETED
   |
   +------> FAILED
   |
   +------> CANCELLED
```

Terminal states must be immutable.

A completed, failed, or cancelled subagent must not silently restart.

### 5.2 Execution

Subagents must be able to:

- Read and modify files in their own worktree.
- Run shell commands.
- Run tests.
- Use supported agent tools.
- Inspect project documentation.
- Report progress.
- Return results to the parent.

Subagents must not access another subagent's working tree unless explicitly authorized.

### 5.3 Nesting

For the initial implementation, use a two-level hierarchy:

```text
Foreground Agent
  |
  +-- Subagent A
  +-- Subagent B
  +-- Subagent C
```

Subagents cannot spawn additional subagents in the initial release.

This keeps concurrency accounting, cancellation, task ownership, and integration predictable.

The architecture should not prevent future hierarchical delegation.

## 6. Concurrent Execution with Web Workers

Use Web Workers to isolate concurrent agent execution on the client side.

The application must not run every subagent's orchestration and streaming logic on the main UI thread.

### 6.1 Worker Responsibilities

Each worker is responsible for:

- Executing its assigned agent task.
- Managing its execution lifecycle.
- Processing agent events.
- Forwarding progress events.
- Handling cancellation.
- Returning structured results.
- Reporting errors.

The main application thread remains responsible for:

- UI rendering.
- Orchestration.
- Worker allocation.
- Shared application state.
- User interaction.
- Event aggregation.

### 6.2 Worker Communication

Use structured messages.

```typescript
type WorkerMessage =
  | {
      type: "START";
      task: SubagentTask;
    }
  | {
      type: "CANCEL";
      taskId: string;
    }
  | {
      type: "INSTRUCTION";
      taskId: string;
      instruction: string;
    };

type WorkerEvent =
  | {
      type: "STARTED";
      taskId: string;
    }
  | {
      type: "PROGRESS";
      taskId: string;
      message: string;
    }
  | {
      type: "TOOL_CALL";
      taskId: string;
      event: ToolEvent;
    }
  | {
      type: "COMPLETED";
      taskId: string;
      result: SubagentResult;
    }
  | {
      type: "FAILED";
      taskId: string;
      error: AgentError;
    };
```

All messages must be typed and validated.

Avoid passing large file contents or binary artifacts through repeated worker messages. Use references to workspace resources and bounded event payloads.

### 6.3 Worker Lifecycle

- Create workers on demand.
- Reuse idle workers where appropriate.
- Terminate workers after completed tasks.
- Handle worker crashes.
- Release resources after cancellation.
- Prevent duplicate task execution.
- Handle browser refresh and worker termination.

Do not assume a Web Worker provides durable execution.

The orchestrator must reconcile worker state with the authoritative execution state.

## 7. Concurrency Management

Concurrency must be configurable in application settings.

Example:

```text
Settings
  Agents
    Maximum Concurrent Subagents: 3
```

Requirements:

- Configurable maximum concurrency.
- A sensible default.
- Upper bound enforced by application configuration.
- Queue tasks when capacity is exhausted.
- Start queued tasks when capacity becomes available.
- Prevent exceeding the configured limit.
- Expose active and queued task counts.

The concurrency limit applies to the entire workspace orchestration tree, not separately to each parent.

Example with a maximum of three:

```text
Foreground Agent
  |
  +-- Subagent A     RUNNING
  +-- Subagent B     RUNNING
  +-- Subagent C     RUNNING
  +-- Subagent D     QUEUED
```

When one active subagent completes, the next queued task can start.

Do not spawn unlimited workers.

## 8. Git Worktree Isolation

Every subagent must receive its own Git worktree.

This is a fundamental requirement.

### 8.1 Worktree Creation

When a subagent starts:

1. Identify the repository root.
2. Determine its base commit or reference.
3. Generate a unique branch name.
4. Create a dedicated worktree.
5. Initialize the subagent's working directory.
6. Execute the task in that directory.

Example:

```text
/workspace/
  repository/
  .worktrees/
    agent-auth/
    agent-users/
    agent-audit/
```

The actual worktree location must follow repository conventions and avoid exposing internal worktree directories as ordinary project content.

### 8.2 Branch Naming

Use deterministic, unique branch names.

```text
agent/<task-id>-<slug>
```

Example:

```text
agent/abc123-authentication
agent/def456-user-management
agent/ghi789-audit-logging
```

### 8.3 Isolation Rules

- Each subagent has its own branch.
- Each subagent has its own working directory.
- Uncommitted changes are isolated.
- One subagent must not overwrite another's changes.
- The foreground agent retains its own working tree.
- Worktree cleanup must never delete unmerged user changes.

### 8.4 Shared Unkernel Workspace

All worktrees exist inside the same Unkernel workspace.

Agents share:

- Underlying Linux environment.
- Installed system packages.
- Network access permitted by the workspace.
- Execution infrastructure.
- Workspace-level configuration.

They do not share:
- Working directory state.
- Git index.
- Uncommitted changes.
- Branch state.

Important: Worktrees share the repository's underlying Git object database. They are not independent clones.

### 8.5 Shared Dependencies

Dependency directories may be shared where safe and compatible.

Examples include:
- Python virtual environments.
- Node package stores.
- Rust Cargo caches.
- Build caches.

However, do not allow concurrent package installation or build operations to corrupt shared mutable dependency state.

Use repository-specific locking or isolated dependency directories where necessary.

### 8.6 Worktree Completion

When a subagent completes:

- Preserve its branch.
- Preserve its worktree until integration is resolved.
- Report changed files.
- Report commit information.
- Report tests executed.
- Return its result to the foreground agent.

Do not automatically merge or delete its worktree.

## 9. Task Dependencies

Support dependencies between subagent tasks.

Example:

```text
Authentication
      |
      v
User Management
      |
      v
Integration Tests
```

Independent tasks can execute concurrently.

Dependent tasks remain queued until their prerequisites complete successfully.

The orchestrator must:
- Validate dependency references.
- Prevent dependency cycles.
- Detect failed prerequisites.
- Avoid starting blocked tasks.
- Expose dependency state.

The foreground agent is responsible for deciding whether dependent tasks should be retried, cancelled, or redesigned.

## 10. Result Reporting

Every subagent must return a structured result.

```typescript
interface SubagentResult {
  taskId: string;

  summary: string;

  status: "completed" | "failed" | "cancelled";

  changedFiles: string[];

  commits: string[];

  tests: {
    executed: string[];
    passed: number;
    failed: number;
  };

  findings: string[];

  blockers: string[];

  suggestedIntegration: string;
}
```

The foreground agent receives the result and decides what to do next.

Results must distinguish:
- Completed implementation.
- Partial implementation.
- Failed implementation.
- Work requiring parent-agent intervention.

A subagent must never report success solely because its agent loop ended normally.

## 11. Integration and Conflict Resolution

Subagent changes must be integrated deliberately.

The foreground agent owns integration.

Supported integration workflow:

1. Subagent completes.
2. Foreground agent inspects its result.
3. Foreground agent reviews the diff.
4. Foreground agent runs relevant tests.
5. Foreground agent merges or cherry-picks the changes.
6. Foreground agent resolves conflicts.
7. Foreground agent verifies the combined result.

Do not automatically merge every completed subagent.

### 11.1 Conflict Detection

Detect:
- Overlapping modified files.
- Conflicting commits.
- Stale base commits.
- Merge conflicts.
- Shared generated-file changes.

Provide clear conflict information to the foreground agent.

### 11.2 Integration Strategy

Prefer merging independent branches into the foreground branch.

The foreground agent must retain control over:
- Merge order.
- Conflict resolution.
- Test execution.
- Final acceptance.

A subagent's completion does not imply its changes are integrated.

## 12. Agent Communication

Subagents communicate with the foreground agent through structured events and task results.

Support:

- Task progress.
- Completion.
- Failure.
- Blockers.
- Requests for clarification.
- Requests for additional instructions.

The foreground agent must be able to send instructions to a running subagent.

Do not implement unrestricted peer-to-peer agent messaging in the initial release.

The orchestrator is the authoritative communication channel.

## 13. Cancellation and Failure

### 13.1 Individual Cancellation

The foreground agent or user can cancel an individual subagent.

Cancellation must:
- Stop the agent execution.
- Cancel active tool calls where supported.
- Terminate associated processes where appropriate.
- Stop worker activity.
- Preserve the worktree.
- Mark the task as cancelled.

### 13.2 Parent Cancellation

When the foreground agent is cancelled, all its active and queued subagents must also be cancelled by default.

Provide deterministic cancellation propagation.

### 13.3 Failure Isolation

One subagent failing must not automatically terminate other independent subagents.

The foreground agent must receive the failure and decide how to proceed.

### 13.4 Worker Failure

If a worker crashes:
- Mark its worker state as failed.
- Reconcile execution state.
- Preserve the worktree.
- Report the failure.
- Do not automatically rerun potentially non-idempotent operations.

Retries must be explicit or governed by a safe retry policy.

## 14. UI and User Experience

Provide a first-class concurrent agent experience.

### 14.1 Agent Activity

The foreground agent remains the primary conversation.

Subagents appear as child tasks.

Example:

```text
Implement authentication and user management

Foreground Agent
  |
  +-- Authentication
  |     RUNNING
  |     12 tool calls
  |
  +-- User Management
  |     COMPLETED
  |     8 tool calls
  |
  +-- Audit Logging
        QUEUED
```

### 14.2 Agent Details

Selecting a subagent should expose:

- Task description.
- Status.
- Progress.
- Tool calls.
- Current activity.
- Working directory.
- Branch.
- Changed files.
- Test results.
- Final result.

### 14.3 Activity Compression

Subagent activity must not flood the primary conversation.

Group repetitive events.

Example:

```text
Authentication Agent
  Read 8 files
  Modified 4 files
  Ran 3 commands
  Executed 24 tests

  View details
```

Individual events remain inspectable.

### 14.4 Foreground Agent Presentation

The foreground agent's messages remain in the primary Composer conversation.

Subagent output should be summarized and presented as task activity rather than interleaved indiscriminately with foreground-agent messages.

### 14.5 Controls

Users must be able to:

- Inspect subagents.
- Inspect diffs.
- Cancel subagents.
- Send instructions.
- View worktrees.
- View branch names.
- Inspect results.
- Approve integration.

## 15. Settings

Add an Agents section to application settings.

```text
Settings
  Agents

    Enable Subagents          ON

    Maximum Concurrent
    Subagents                 3

    Execution
      Use Web Workers         ON

    Git
      Isolated Worktrees      ON

    Integration
      Automatic Merge         OFF
```

Requirements:

- Maximum concurrent subagents configurable.
- Enabling/disabling subagents.
- Worktree isolation mandatory.
- Automatic merge disabled by default.
- Validate configuration values.
- Apply new concurrency limits to future task scheduling without unexpectedly killing running agents.

Do not expose unsafe settings that allow subagents to share a working tree.

## 16. Persistence and Recovery

Persist orchestration state independently of Web Worker memory.

Persist:
- Foreground run ID.
- Subagent task IDs.
- Parent-child relationships.
- Task descriptions.
- Task status.
- Worktree paths.
- Branch names.
- Event sequence or checkpoint.
- Results.
- Cancellation state.

The Unkernel workspace remains the authoritative location for Git worktrees.

After browser refresh or reconnection:
- Restore orchestration metadata.
- Reconcile worker and execution state.
- Reconnect to active streams where supported.
- Display queued and completed tasks.
- Preserve completed results.
- Never silently duplicate active work.

Web Workers are execution isolation, not durable storage.

## 17. Resource Management

Concurrent agents consume CPU, memory, network, tokens, and execution capacity.

Requirements:
- Configurable concurrency.
- Bounded event queues.
- Bounded output buffers.
- Cancellation of abandoned work.
- Worker cleanup.
- Worktree cleanup policies.
- Execution timeouts where appropriate.
- Resource usage visibility where available.

Do not assume that Web Workers provide process or memory isolation from the browser.

All actual shell commands and file operations must continue to execute through the authorized Unkernel environment.

## 18. Security and Permissions

- Subagents inherit the foreground task's authorized workspace scope.
- Subagents cannot escape their assigned worktrees through application-level file operations.
- Shell access remains governed by existing execution permissions.
- Secrets must not be copied into unrelated task contexts.
- Worktree paths must be validated.
- Agent events must be associated with the correct task.
- Cancellation must be authorized.
- Cross-workspace access is prohibited.
- Subagents cannot silently change the parent task's configuration.

Git worktrees provide working-tree isolation, not security isolation. Enforce workspace authorization independently.

## 19. Testing

### Unit Tests

- Task creation.
- Task scheduling.
- Concurrency limits.
- Dependency resolution.
- Cycle detection.
- Worker lifecycle.
- Event routing.
- Result validation.
- Cancellation propagation.
- Worktree allocation.
- Worktree cleanup.

### Integration Tests

- Foreground agent spawning multiple subagents.
- Concurrent execution.
- Independent worktree modifications.
- Shared Unkernel environment.
- Branch creation.
- Subagent completion.
- Parent result collection.
- Merge and conflict handling.
- Worker crash recovery.
- Browser refresh and orchestration recovery.

### Concurrency Tests

Verify:

- Configured maximum is never exceeded.
- Queued tasks start when capacity becomes available.
- Independent tasks run concurrently.
- Dependent tasks wait correctly.
- One failure does not terminate unrelated tasks.
- Cancellation does not affect unrelated subagents.
- Multiple subagents cannot corrupt each other's Git index or working tree.

### Coverage

Greater than 90% coverage for newly introduced business logic.

All existing tests must continue to pass.

## 20. Implementation Phases

### Phase 1 — Orchestration Foundation

- Define task and run models.
- Implement foreground/subagent relationships.
- Implement task lifecycle.
- Implement event routing.
- Implement concurrency scheduler.

### Phase 2 — Web Worker Execution

- Implement worker protocol.
- Create workers on demand.
- Implement task execution.
- Implement cancellation.
- Implement worker lifecycle and recovery.

### Phase 3 — Git Worktree Management

- Create worktrees.
- Allocate unique branches.
- Assign working directories.
- Preserve completed worktrees.
- Implement cleanup policies.

### Phase 4 — Agent Delegation

- Add subagent spawning capability to the foreground agent.
- Implement structured task context.
- Implement progress reporting.
- Implement result collection.
- Implement dependency scheduling.

### Phase 5 — Integration

- Implement diff inspection.
- Implement conflict detection.
- Implement merge workflow.
- Integrate test results.
- Preserve foreground agent ownership.

### Phase 6 — UI and Settings

- Concurrent agent activity view.
- Subagent detail view.
- Task controls.
- Concurrency settings.
- Worktree and branch visibility.
- Compressed activity presentation.

### Phase 7 — Hardening

- Recovery.
- Cancellation.
- Security.
- Resource management.
- Concurrency stress tests.
- Production acceptance.

## 21. Definition of Done

The following scenario must work:

1. User asks the foreground agent to implement three independent features.
2. Foreground agent creates three subagent tasks.
3. Orchestrator creates three isolated Git worktrees.
4. Three Web Workers execute the subagents concurrently.
5. All agents operate within the same Unkernel workspace.
6. Each subagent modifies only its assigned worktree.
7. User can inspect all three agents in the UI.
8. User can cancel any individual subagent.
9. Foreground agent receives structured completion results.
10. Foreground agent reviews and integrates the changes.
11. Combined tests pass.
12. No subagent changes are silently lost.

Additional requirements:

- Configurable concurrency works.
- Queue scheduling works.
- Dependency handling works.
- Worker failures are recoverable.
- Browser refresh does not duplicate tasks.
- Worktrees remain available until integration is resolved.
- Greater than 90% coverage for new business logic.

## 22. Instructions to Implementation Agent

Before implementation:

1. Inspect the existing agent runtime and execution lifecycle.
2. Inspect the existing agent tool registry.
3. Inspect how foreground runs are represented.
4. Inspect how tool calls and streaming events are managed.
5. Inspect Unkernel workspace and filesystem access.
6. Inspect existing Git operations and worktree capabilities.
7. Inspect application state management and persistence.
8. Determine how Web Workers can execute the existing agent runtime.
9. Identify which state belongs to the browser, orchestrator, and Unkernel.
10. Produce an implementation plan before modifying the architecture.

Do not create a second agent runtime.

Do not create independent Unkernel workspaces for subagents.

Do not use separate Git clones when worktrees are appropriate.

Do not allow subagents to share a working tree.

Do not make Web Worker memory the source of truth for execution state.

Do not automatically merge subagent changes.

Implement incrementally, with concurrency and worktree isolation validated before building the complete UI.

**The fundamental acceptance criterion: one foreground agent must be able to delegate multiple independent coding tasks, execute them concurrently in isolated Git worktrees within one shared Unkernel workspace, and reliably integrate their results.**
