/**
 * The Composer's slash-command registry (PRD 06 §5.7). Commands are registered capabilities,
 * not string matching on submit:
 *
 * - **prompt** commands change what is submitted. Mode commands (`/plan`, `/ask`, `/agent`,
 *   `/edit`) switch the draft's mode — a real runtime mode, not a prefix — and submit the rest
 *   of the text when there is any. Task commands (`/review`, `/fix`, `/explain`, `/test`) submit
 *   an explicit, documented instruction in the mode that task needs.
 * - **action** commands do something in the app through a host capability and submit nothing.
 *   A command whose capability the host does not provide is not listed at all.
 *
 * Nothing here is advertised without a working implementation.
 */

import type {
  ComposerCommand,
  ComposerCommandContext,
  ComposerHostCapabilities,
  ComposerMode,
} from "@/composer/types";

/** A built-in command, with what the menu needs beyond the contract. */
export interface RegisteredCommand extends ComposerCommand {
  /** Shown after the name in the menu, e.g. `<issue>`; selecting the command then waits for it. */
  argsHint?: string;
  /** The mode a prompt command submits in (shown in the menu). */
  mode?: ComposerMode;
}

/* ------------------------------------------------------------ templates */

/** The exact instructions the task commands submit. Exported so the descriptions stay honest. */
export const TASK_TEMPLATES = {
  review: (args: string) =>
    [
      args.length > 0 ? `Review the current project, focusing on: ${args}.` : "Review the current project.",
      "Read the relevant files and report bugs, risks and concrete improvements, citing file paths.",
      "Do not change any files.",
    ].join(" "),
  fix: (args: string) =>
    [
      `Investigate and fix this issue: ${args}.`,
      "Find the cause first, make the smallest correct change, then build or run the relevant tests to verify the fix.",
    ].join(" "),
  explain: (args: string) =>
    [
      args.length > 0 ? `Explain ${args}.` : "Explain the attached files, or the current project when nothing is attached.",
      "Describe what the code does and how the parts fit together, citing file paths. Do not change any files.",
    ].join(" "),
  test: (args: string) =>
    [
      args.length > 0 ? `Run the tests relevant to: ${args}.` : "Run the project's relevant tests.",
      "Find the test command from the project's configuration, run it, and report the results.",
      "If there are no tests, say so instead of inventing results.",
    ].join(" "),
} as const;

function submitWith(context: ComposerCommandContext, text: string, mode: ComposerMode): void {
  context.submit({ text, attachments: context.draft.attachments, mode });
}

function modeCommand(name: string, mode: ComposerMode, description: string, aliases?: string[]): RegisteredCommand {
  return {
    name,
    kind: "prompt",
    mode,
    description,
    ...(aliases === undefined ? {} : { aliases }),
    execute(context) {
      const text = context.args.trim();
      if (text.length > 0) {
        submitWith(context, text, mode);
        return;
      }
      context.setDraft({ ...context.draft, text: "", mode });
    },
  };
}

function taskCommand(
  name: keyof typeof TASK_TEMPLATES,
  mode: ComposerMode,
  description: string,
  argsHint: string,
  requiresArgs: boolean,
): RegisteredCommand {
  return {
    name,
    kind: "prompt",
    mode,
    argsHint,
    description,
    execute(context) {
      const args = context.args.trim();
      if (requiresArgs && args.length === 0) {
        // Nothing to act on yet: put the command back with a space so the user can say what.
        context.setDraft({ ...context.draft, text: `/${name} ` });
        return;
      }
      submitWith(context, TASK_TEMPLATES[name](args), mode);
    },
  };
}

function actionCommand(
  name: string,
  description: string,
  capability: keyof ComposerHostCapabilities,
  aliases?: string[],
): RegisteredCommand {
  return {
    name,
    kind: "action",
    description,
    ...(aliases === undefined ? {} : { aliases }),
    available: (host) => typeof host[capability] === "function",
    execute(context) {
      context.host[capability]?.();
      context.setDraft({ ...context.draft, text: "" });
    },
  };
}

/* ------------------------------------------------------------- built-ins */

export const BUILTIN_COMMANDS: readonly RegisteredCommand[] = [
  modeCommand("plan", "plan", "Plan mode: read the project and propose a plan. Cannot change files or run commands."),
  modeCommand("ask", "ask", "Ask mode: answer questions about the project. Cannot change files or run commands."),
  modeCommand("agent", "agent", "Agent mode: plan, edit files, run commands and build."),
  modeCommand("edit", "agent", "Focus on implementation: switch to Agent mode, which edits files."),
  taskCommand(
    "review",
    "ask",
    "Review the project in Ask mode (no changes): bugs, risks and improvements with file paths.",
    "[focus]",
    false,
  ),
  taskCommand(
    "fix",
    "agent",
    "Fix an issue in Agent mode: find the cause, make the smallest change, then build or test to verify.",
    "<issue>",
    true,
  ),
  taskCommand(
    "explain",
    "ask",
    "Explain the attached files or project in Ask mode (no changes), citing file paths.",
    "[what]",
    false,
  ),
  taskCommand(
    "test",
    "agent",
    "Run the relevant tests in Agent mode and report the results (never invented).",
    "[scope]",
    false,
  ),
  actionCommand("build", "Run the project build", "build"),
  actionCommand("files", "Open the Explorer", "openFiles", ["explorer"]),
  actionCommand("terminal", "Open the terminal", "openTerminal"),
  actionCommand("preview", "Open the preview", "openPreview"),
  actionCommand("settings", "Open settings", "openSettings"),
  actionCommand("connectors", "Manage connectors", "openConnectors"),
  actionCommand("stop", "Stop the current run", "stop", ["cancel"]),
  actionCommand("clear", "Clear the conversation (you will be asked to confirm)", "clearConversation", ["reset"]),
];

/* -------------------------------------------------------------- registry */

export interface CommandRegistry {
  readonly commands: readonly ComposerCommand[];
  /** By name or alias, case-insensitive, with or without the leading `/`. */
  get(name: string): ComposerCommand | undefined;
  /** The commands this host can run. */
  available(host: ComposerHostCapabilities): ComposerCommand[];
  /** Available commands matching a partial name (prefix matches first, then description). */
  filter(query: string, host: ComposerHostCapabilities): ComposerCommand[];
}

const normalizeName = (name: string): string => name.trim().replace(/^\//, "").toLowerCase();

export function isAvailable(command: ComposerCommand, host: ComposerHostCapabilities): boolean {
  return command.available === undefined || command.available(host);
}

export function createCommandRegistry(commands: readonly ComposerCommand[] = BUILTIN_COMMANDS): CommandRegistry {
  const byName = new Map<string, ComposerCommand>();
  for (const command of commands) {
    const names = [command.name, ...(command.aliases ?? [])].map(normalizeName);
    for (const name of names) {
      if (byName.has(name)) throw new Error(`Duplicate composer command name: /${name}`);
      byName.set(name, command);
    }
  }
  return {
    commands,
    get: (name) => byName.get(normalizeName(name)),
    available: (host) => commands.filter((command) => isAvailable(command, host)),
    filter(query, host) {
      const needle = normalizeName(query);
      const usable = commands.filter((command) => isAvailable(command, host));
      if (needle.length === 0) return usable;
      const names = (command: ComposerCommand) => [command.name, ...(command.aliases ?? [])].map((name) => name.toLowerCase());
      const prefix = usable.filter((command) => names(command).some((name) => name.startsWith(needle)));
      const rest = usable.filter(
        (command) => !prefix.includes(command) && (names(command).some((name) => name.includes(needle)) || command.description.toLowerCase().includes(needle)),
      );
      return [...prefix, ...rest];
    },
  };
}

/** `/name args…` at the very start of the text, or null. The name must be a word. */
export function parseCommand(text: string): { name: string; args: string } | null {
  const match = /^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/.exec(text.trimStart());
  if (match === null) return null;
  return { name: (match[1] ?? "").toLowerCase(), args: (match[2] ?? "").trim() };
}

/** The partial command name while the user is still typing it (`/re` → `re`), or null. */
export function commandQuery(text: string): string | null {
  const match = /^\/([\w-]*)$/.exec(text);
  return match === null ? null : (match[1] ?? "");
}

/** Whether selecting a command from the menu should wait for arguments instead of running. */
export function waitsForArguments(command: ComposerCommand): boolean {
  return (command as RegisteredCommand).argsHint !== undefined;
}
