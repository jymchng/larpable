/**
 * LEGACY. The old slash-command catalog, kept only so App's `onSlashCommand(command: SlashCommand)`
 * keeps compiling until it is rewired to the Composer's host capabilities. The Composer no longer
 * reads this list: its menu comes from the registry in `src/composer/commands.ts` (PRD 06 §5.7),
 * which advertises only commands with a working implementation. ChatPanel's text-only path maps
 * registry actions onto these ids (`legacyHost`). Delete this file and its test once App no longer
 * imports `SlashCommand`.
 */

export type SlashCommandId =
  | "clear" | "stop" | "help" | "new" | "model" | "tools" | "status" | "settings"
  | "preview" | "agent" | "files" | "changes" | "build" | "terminal" | "theme"
  | "export" | "retry" | "undo" | "compact" | "explain";

export interface SlashCommand {
  readonly id: SlashCommandId;
  readonly label: `/${string}`;
  readonly description: string;
  readonly requiresModel?: true;
  readonly aliases?: readonly string[];
  readonly keywords?: readonly string[];
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "clear", label: "/clear", description: "Clear the current conversation", keywords: ["reset", "chat"] },
  { id: "stop", label: "/stop", description: "Stop the current response or operation", keywords: ["cancel"] },
  { id: "help", label: "/help", description: "Show available slash commands", keywords: ["commands"] },
  { id: "new", label: "/new", description: "Start a fresh conversation in this project", keywords: ["chat", "conversation"] },
  { id: "model", label: "/model", description: "Open AI settings to choose a model", keywords: ["provider", "llm"] },
  { id: "tools", label: "/tools", description: "Open AI settings to choose available tools", keywords: ["capabilities"] },
  { id: "status", label: "/status", description: "Show current project and agent status" },
  { id: "settings", label: "/settings", description: "Open application settings", keywords: ["preferences"] },
  { id: "preview", label: "/preview", description: "Open or refresh the project preview" },
  { id: "agent", label: "/agent", description: "Ask the model to explain its current capabilities", requiresModel: true },
  { id: "files", label: "/files", description: "Open the project file explorer" },
  { id: "changes", label: "/changes", description: "Review project changes", keywords: ["diff"] },
  { id: "build", label: "/build", description: "Build the current project" },
  { id: "terminal", label: "/terminal", description: "Show the workspace terminal pane" },
  { id: "theme", label: "/theme", description: "Choose the application appearance theme" },
  { id: "export", label: "/export", description: "Download the current project as a ZIP archive", keywords: ["download", "zip", "archive"] },
  { id: "retry", label: "/retry", description: "Ask the agent to retry the previous request", requiresModel: true },
  { id: "undo", label: "/undo", description: "Ask the agent to attempt to undo its last change", requiresModel: true },
  { id: "compact", label: "/compact", description: "Ask the model to compact the conversation", requiresModel: true, keywords: ["summarize", "context"] },
  { id: "explain", label: "/explain", description: "Ask the model to explain the current context", requiresModel: true, keywords: ["summarize", "understand"] },
] as const;

export interface SlashCommandActions {
  clear(): void;
  stop(): void;
  help(): void;
  "new"(): void;
  model(): void;
  tools(): void;
  status(): void;
  settings(): void;
  preview(): void;
  agent(): void;
  files(): void;
  changes(): void;
  build(): void;
  terminal(): void;
  theme(): void;
  export(): void;
  retry(): void;
  undo(): void;
  compact(): void;
  explain(): void;
}

/** Dispatches one command to its injected action, making the mapping independently testable. */
export function dispatchSlashCommand(command: SlashCommand, actions: SlashCommandActions): void {
  actions[command.id]();
}

function normalize(value: string): string {
  return value.trim().replace(/^\//, "").toLocaleLowerCase();
}

export function filterSlashCommands(query: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand[] {
  const needle = normalize(query);
  if (!needle) return [...commands];
  return commands.filter((command) =>
    [command.id, command.label, command.description, ...(command.aliases ?? []), ...(command.keywords ?? [])]
      .some((field) => field.toLocaleLowerCase().includes(needle)),
  );
}

export function matchSlashCommand(input: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand | undefined {
  const name = normalize(input);
  if (!name || /\s/.test(name)) return undefined;
  return commands.find((command) => command.id.toLocaleLowerCase() === name ||
    command.label.slice(1).toLocaleLowerCase() === name ||
    command.aliases?.some((alias) => alias.toLocaleLowerCase() === name));
}
