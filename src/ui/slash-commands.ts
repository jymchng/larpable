/** Standalone slash-command catalog and matching helpers (no UI or side effects). */

export type SlashCommandId =
  | "clear" | "stop" | "help" | "new" | "model" | "tools" | "status" | "settings"
  | "preview" | "agent" | "files" | "changes" | "build" | "terminal" | "theme"
  | "export" | "retry" | "undo" | "compact" | "explain";

export interface SlashCommand {
  readonly id: SlashCommandId;
  /** User-facing command text, including the leading slash. */
  readonly label: `/${string}`;
  readonly description: string;
  /** Model-backed commands must be clearly disclosed to callers. */
  readonly requiresModel?: true;
  readonly aliases?: readonly string[];
  readonly keywords?: readonly string[];
}

/** Definitions only: callers own availability checks, interaction, and action dispatch. */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "clear", label: "/clear", description: "Clear the current conversation", keywords: ["reset", "chat"] },
  { id: "stop", label: "/stop", description: "Stop the current response or operation", keywords: ["cancel"] },
  { id: "help", label: "/help", description: "Show available slash commands", keywords: ["commands"] },
  { id: "new", label: "/new", description: "Clear the current conversation and start over", keywords: ["chat", "conversation"] },
  { id: "model", label: "/model", description: "Choose or inspect the current model", keywords: ["provider", "llm"] },
  { id: "tools", label: "/tools", description: "Show available tools", keywords: ["capabilities"] },
  { id: "status", label: "/status", description: "Show current project and agent status" },
  { id: "settings", label: "/settings", description: "Open application settings", keywords: ["preferences"] },
  { id: "preview", label: "/preview", description: "Open or refresh the project preview" },
  { id: "agent", label: "/agent", description: "Ask the model to explain its current capabilities", requiresModel: true },
  { id: "files", label: "/files", description: "Open the project file explorer" },
  { id: "changes", label: "/changes", description: "Review project changes", keywords: ["diff"] },
  { id: "build", label: "/build", description: "Build the current project" },
  { id: "terminal", label: "/terminal", description: "Show the workspace terminal pane" },
  { id: "theme", label: "/theme", description: "Choose the application appearance theme" },
  { id: "export", label: "/export", description: "Open the Projects page" },
  { id: "retry", label: "/retry", description: "Ask the agent to retry the previous request", requiresModel: true },
  { id: "undo", label: "/undo", description: "Ask the agent to attempt to undo its last change", requiresModel: true },
  { id: "compact", label: "/compact", description: "Ask the model to compact the conversation", requiresModel: true, keywords: ["summarize", "context"] },
  { id: "explain", label: "/explain", description: "Ask the model to explain the current context", requiresModel: true, keywords: ["summarize", "understand"] },
] as const;

function normalize(value: string): string {
  return value.trim().replace(/^\//, "").toLocaleLowerCase();
}

/** Returns commands whose ID, label, description, alias, or keyword matches query. */
export function filterSlashCommands(query: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand[] {
  const needle = normalize(query);
  if (!needle) return [...commands];
  return commands.filter((command) =>
    [command.id, command.label, command.description, ...(command.aliases ?? []), ...(command.keywords ?? [])]
      .some((field) => field.toLocaleLowerCase().includes(needle)),
  );
}

/** Exact command/alias lookup; accepts an optional leading slash and ignores case/space. */
export function matchSlashCommand(input: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand | undefined {
  const name = normalize(input);
  if (!name || /\s/.test(name)) return undefined;
  return commands.find((command) => command.id.toLocaleLowerCase() === name ||
    command.label.slice(1).toLocaleLowerCase() === name ||
    command.aliases?.some((alias) => alias.toLocaleLowerCase() === name));
}
