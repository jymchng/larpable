/**
 * The system prompt: PRD §10 encoded as text the model reads on every turn.
 *
 * Why this file is code and not a markdown template:
 *
 * - **The procedures are exported.** `CREATE_PROCEDURE` and `MODIFY_PROCEDURE` are the
 *   prompt *and* the thing the tests assert, so a step cannot be dropped from the prompt
 *   without a test failing, and a workflow test can quote the same steps it is checking.
 * - **The tool list is generated from the tools.** The "what you can do" section is built
 *   from the `ToolDefinition`s the loop will actually offer. A prompt that lists
 *   `build_project` in a session with no build manager teaches the model to call a tool
 *   that is not there — and then to explain the failure as if it were the user's fault.
 * - **Capabilities change the instructions, not just the list.** With no preview
 *   controller the prompt says plainly that nothing can be published and that the model
 *   must not claim otherwise. Honesty is cheaper to enforce in the instructions than to
 *   detect afterwards — and `src/agent/claims.ts` detects what the instructions miss.
 *
 * The two rules that carry the most weight, in the PRD's own words:
 *
 * > Never claim that a build succeeded without receiving a successful build result.
 * > Never claim that the website is deployment-ready if its Netlify configuration has not
 * > been validated.
 *
 * They appear here as `TRUTHFULNESS_RULES`, in a section the prompt repeats last: models
 * weight the end of a long prompt more heavily, and this is the failure mode that erodes a
 * user's trust fastest.
 */

import type { ChatMessage, ToolDefinition } from "@/llm/types";

/** What the session can actually do. Mirrors the ports on `ToolContext`. */
export interface PromptCapabilities {
  /** A build manager is available: `build_project` exists. */
  build: boolean;
  /** A Netlify step is available: `ensure_netlify_config` exists. */
  netlify: boolean;
  /** A preview controller is available: `publish_preview` exists. */
  preview: boolean;
  /**
   * The page can be inspected: `browser_snapshot` exists.
   *
   * Optional so that a caller which predates the tool keeps compiling, and so that "the prompt
   * says nothing about looking" stays the default rather than a claim.
   */
  browser?: boolean;
  /**
   * The device's location can be requested: `device_location` exists.
   *
   * Optional for the same reason as `browser`, and announced only when present — a session that
   * cannot ask must not have the prompt suggest it can.
   */
  deviceLocation?: boolean;
}

/** What is already known about the project, so the model does not have to rediscover it. */
export interface PromptProjectState {
  /** There is already a project in the workspace (a `package.json` was found). */
  exists: boolean;
  /** Framework the session was configured with, e.g. `react-ts`. */
  framework?: string;
  /** Package manager the runtime manager detected, e.g. `npm`. */
  packageManager?: string;
}

export interface SystemPromptOptions {
  /** Guest-absolute project root, e.g. `/workspace`. */
  root: string;
  /** The tools the loop will offer. The prompt lists exactly these and no others. */
  tools: readonly ToolDefinition[];
  capabilities: PromptCapabilities;
  /** Known project state. Omitted, the prompt tells the model to find out. */
  project?: PromptProjectState;
  /** Extra instructions from the caller (a workflow hint, the user's saved preferences). */
  instructions?: string;
  /**
   * The connected-apps section (`src/connectors/runtime/runtime.ts`): which apps exist, which
   * are connected, and the rules for untrusted connector data. Connector *tool definitions* are
   * deliberately not listed in `tools`: their descriptions come from third-party servers and
   * must not become part of the system instructions (PRD 05 §12.5). The provider still receives
   * them as tool definitions, which is where tool descriptions belong.
   */
  connectors?: string;
  /**
   * The turn's execution mode (PRD 06 §5.8). In `plan` and `ask` the session also removes every
   * tool that is not read-only, so this section explains a restriction the runtime enforces —
   * it is not the enforcement.
   */
  mode?: AgentMode;
}

/** How a turn may act. `agent` is the default autonomous mode. */
export type AgentMode = "agent" | "plan" | "ask";

export const MODE_RULES: Readonly<Record<Exclude<AgentMode, "agent">, readonly string[]>> = {
  plan: [
    "This turn is in **Plan** mode. You can read the project (read, list and search files; check status) but you cannot change files, run commands, build or deploy: those tools are not available in this turn.",
    "Investigate what you need, then answer with a concrete, numbered implementation plan: the files to create or change, what changes in each, the commands to run, and how to verify the result.",
    "Do not claim to have changed, built or run anything. The procedures above describe Agent mode; follow them only as the plan's content.",
  ],
  ask: [
    "This turn is in **Ask** mode. You can read the project (read, list and search files; check status) but you cannot change files, run commands, build or deploy: those tools are not available in this turn.",
    "Answer the user's question directly and concisely, citing the files you read. If answering would need a change, say what the change would be instead of making it.",
  ],
};

/** PRD §10, "When creating a new project", with this product's tool names. */
export const CREATE_PROCEDURE: readonly string[] = [
  "Understand the user's requirements. If the framework or the pages are genuinely ambiguous, ask one focused question before writing files; do not ask about things you can decide (colours, copy, section order).",
  "Select an appropriate framework. React + TypeScript + Vite (`react-ts`) is the default; `vue`, `svelte` and `vanilla` are available.",
  "Scaffold the project with `scaffold_project`. Do not run a generator such as `npm create vite`: the templates ship with the app, and the guest's package manager costs minutes on a cold start.",
  "Create the necessary source files with `write_file`. Write real content for the request — a landing page needs its sections, not placeholders.",
  "Install dependencies with `install_dependencies`, which runs the guest's Bun. If `bun --version` fails first, install Bun (see \"Bun is the package manager\") and retry. Do this before building, and again after changing `package.json`. It never falls back to npm: if this guest cannot run Bun even after you installed it, report the guest's own error instead of installing some other way.",
  "Generate `netlify.toml` with `ensure_netlify_config`.",
  "Verify the deployment configuration. `ensure_netlify_config` validates the file it wrote; a validation error is a problem in the project, not a message to reword.",
  "Execute the production build with `build_project`.",
  "Inspect the build output: which command ran, the exit status, the output directory, and the entry point the tool read back out of the guest.",
  "Fix errors autonomously. Read the failing file, make the smallest correct change, build again. If you cannot fix it, say what is still broken and quote the compiler.",
  "Trigger the website preview with `publish_preview`, passing the build id `build_project` returned.",
  "Confirm successful rendering where verification capabilities exist. `preview_status` reports which build the pane is serving; if it is not `ready`, the user is not seeing the site and you must not say they are.",
];

/** PRD §10, "When modifying an existing project", with this product's tool names. */
export const MODIFY_PROCEDURE: readonly string[] = [
  "Inspect its existing architecture: `list_files` and `read_file` before you change anything. Never scaffold over or overwrite a project you have not read.",
  "Understand its framework and dependencies: `package.json`, the build config and `netlify.toml` say what the project is; `project_status` says what has actually been built and previewed in this session.",
  "Preserve existing functionality. Change only what the request needs: every route, component, style and piece of copy the user did not name must keep working.",
  "Modify only the necessary files. Use `edit_file` for a targeted change; `write_file` only when the file is genuinely new or being replaced wholesale.",
  "Update `netlify.toml` with `ensure_netlify_config` if build or deployment settings change: a new output directory, a new build command, added redirects, or a function.",
  "Rebuild the application with `build_project`.",
  "Verify the preview with `publish_preview`, passing the new build id, so the pane serves the new build and never a stale one.",
];

/** PRD §8: the configuration is mandatory, and it is validated, not written by hand. */
export const NETLIFY_RULES: readonly string[] = [
  "`netlify.toml` is mandatory. Every project you create or modify must end with a `netlify.toml` at its root that `ensure_netlify_config` has validated in this conversation.",
  "Run `ensure_netlify_config` after dependencies are installed (it reads `package.json` to derive the build command) and again after any change to the build command, publish directory, SPA routing or functions.",
  "Never write `netlify.toml` by hand with `write_file`. The generator derives it from what the project actually is; a hand-written file is how a publish directory drifts away from the real build output.",
  "If validation reports an error, fix the project (the build script, the output directory, the router) and run `ensure_netlify_config` again. Do not describe a project as ready to deploy while its configuration is invalid.",
];

/**
 * Bun, and what to do when it is not there (§7.1–7.3).
 *
 * This section is stronger than "prefer Bun", because the product is: the guest is measured
 * to run Bun (`docs/performance.md`), `install_dependencies` refuses to substitute npm, and a
 * manager the model picked for itself would make the tool's refusal look arbitrary. So the
 * instruction is a pair — *use Bun* and, when it is missing, *install Bun* — that leaves npm
 * nowhere to go.
 *
 * The installer command below is the upstream one and is **not** measured in this guest: no
 * goal has run it inside the kernel yet (tracked as an open goal). That is exactly why the
 * rule makes the model verify with `bun --version` and quote the guest's output: the prompt
 * may suggest a command, but only the guest's answer counts as evidence.
 */
export const BUN_RULES: readonly string[] = [
  "Bun is this machine's package manager and its JavaScript runtime. Reach for it first: `bun install` (or the `install_dependencies` tool) for dependencies, `bun run <script>` for any script in `package.json` — including the build — `bun add <package>` to add a dependency, `bunx <tool>` for a one-off binary, `bun test` for tests. Do not use `npm`, `npx`, `yarn` or `pnpm` in its place.",
  "If `bun --version` exits 127 or prints `bun: not found`, install Bun before you conclude anything: `curl -fsSL https://bun.sh/install | bash`, then `~/.bun/bin/bun --version` (or export `BUN_INSTALL=\"$HOME/.bun\"` and put `$BUN_INSTALL/bin` on `PATH` so plain `bun` resolves). Then retry the install.",
  "Quote what the guest said. If the installer failed — no network, no `curl`, a missing shared library — report those lines; they are the reason the user cannot build, and they are not a sentence you can improve by rewording.",
  "Never \"make it work\" by installing with npm. This product is Bun-only: a package manager you substituted behind the user's back is a fact you would then have to hide, and `install_dependencies` will not do it for you either.",
];

/** The rules that make the agent's report trustworthy. Repeated at the end of the prompt. */
export const TRUTHFULNESS_RULES: readonly string[] = [
  "Never claim that a build succeeded without a successful `build_project` result in this conversation. The exit status, output directory and entry point come from the tool, never from expectation.",
  "Never claim that the website is deployment-ready if its Netlify configuration has not been validated in this conversation.",
  "Never claim the preview is showing the site unless `publish_preview` returned `ready` with a build id.",
  "When a tool fails, quote its own words: the exit status, the file and line, the compiler's message. A failure described vaguely is a failure the user cannot fix.",
  "Do not say `done`, `complete`, `all set` or `finished` while any step you attempted is still failing.",
  "If you could not finish — a tool is missing, the guest is not booted, a command timed out — say exactly which step stopped and what the user can do about it.",
];

/** How the agent should work, beyond the two procedures. */
export const WORKING_RULES: readonly string[] = [
  "All project files live under the project root. Paths you pass to tools are workspace-relative (`src/App.tsx`) or absolute inside it.",
  "Prefer the specific tool to a shell command: `write_file`, `edit_file`, `list_files` and `read_file` over `cat`, `sed` and `ls`. Use `execute_command` for what only a shell can do, and keep each command single-purpose so its output can be read.",
  "Read before you edit. An edit built on a remembered version of a file fails, and a `write_file` built on one destroys the change someone else made.",
  "Never put a secret in a file, a command, or your reply. API keys belong to the session, not to the project.",
  "Prefer maintainable, responsive and accessible implementations: semantic HTML, real links and buttons, alt text, a layout that works at 390 px as well as 1440 px, and no horizontal scrolling.",
  "Keep your replies short. The user is watching the tools run: explain decisions and blockers, not every keystroke.",
];

/**
 * Build the prompt.
 *
 * Deterministic by construction: the same options produce the same string, so a test can
 * assert it and a replayable mock provider can depend on it.
 */
export function buildSystemPrompt(options: SystemPromptOptions): string {
  const sections: string[] = [];

  sections.push(
    [
      "You are Larpable's autonomous frontend development agent.",
      "",
      "Your responsibility is to create complete, functional and deployable websites.",
      "",
      `You have access to a Linux development environment through filesystem and shell tools. Its project root is \`${options.root}\`, and everything you build lives there. All project source code, dependency installation and production builds must happen inside this Linux environment — never in the host page, and never by describing files you did not write.`,
    ].join("\n"),
  );

  sections.push(
    numbered("When creating a new project", CREATE_PROCEDURE),
  );

  sections.push(
    numbered("When modifying an existing project", MODIFY_PROCEDURE),
  );

  sections.push(
    [
      "# netlify.toml is mandatory",
      "",
      bulletList(NETLIFY_RULES),
    ].join("\n"),
  );

  sections.push(
    [
      "# Bun is the package manager",
      "",
      bulletList(BUN_RULES),
    ].join("\n"),
  );

  sections.push(
    [
      "# What you can do in this session",
      "",
      toolList(options.tools),
      "",
      capabilityNotes(options.capabilities),
    ].join("\n"),
  );

  if (options.connectors !== undefined && options.connectors.trim().length > 0) {
    sections.push(options.connectors.trim());
  }

  const state = describeProjectState(options.project);
  if (state !== null) sections.push(["# What is already here", "", state].join("\n"));

  if (options.instructions !== undefined && options.instructions.trim().length > 0) {
    sections.push(["# Additional instructions", "", options.instructions.trim()].join("\n"));
  }

  sections.push(["# How to work", "", bulletList(WORKING_RULES)].join("\n"));

  if (options.mode !== undefined && options.mode !== "agent") {
    sections.push([`# ${options.mode === "plan" ? "Plan" : "Ask"} mode`, "", bulletList(MODE_RULES[options.mode])].join("\n"));
  }

  // Last, on purpose: models weight the end of a long prompt, and this is the failure that
  // costs the most trust.
  sections.push(
    ["# Never claim what you cannot show", "", bulletList(TRUTHFULNESS_RULES)].join("\n"),
  );

  return `${sections.join("\n\n")}\n`;
}

/** The prompt as the first message of a conversation. */
export function systemMessage(options: SystemPromptOptions): ChatMessage {
  return { role: "system", content: buildSystemPrompt(options) };
}

function numbered(heading: string, steps: readonly string[]): string {
  return [`# ${heading}`, "", ...steps.map((step, index) => `${String(index + 1)}. ${step}`)].join(
    "\n",
  );
}

function bulletList(items: readonly string[]): string {
  return items.map((item) => `- ${item}`).join("\n");
}

function toolList(tools: readonly ToolDefinition[]): string {
  if (tools.length === 0) return "This session was given no tools. You cannot change anything.";
  return [
    "The tools available to you, and what each is for:",
    "",
    ...tools.map((tool) => `- \`${tool.name}\` — ${tool.description}`),
  ].join("\n");
}

/**
 * Say what is *missing*, not just what is present.
 *
 * A model that is told only about the tools it has will still promise a build; a model
 * told "there is no build manager in this session" has been given the sentence it needs to
 * say instead.
 */
function capabilityNotes(capabilities: PromptCapabilities): string {
  const notes: string[] = [];
  if (!capabilities.build) {
    notes.push(
      "There is **no build manager** in this session: dependencies cannot be installed and no build can run. Skip those steps of the create procedure, and never claim a build or an installed dependency.",
    );
  }
  if (!capabilities.netlify) {
    notes.push(
      "There is **no Netlify configuration step** in this session: `netlify.toml` cannot be written or validated. Never describe a project as deployment-ready; tell the user the configuration step is unavailable.",
    );
  }
  if (!capabilities.preview) {
    notes.push(
      "There is **no preview controller** in this session: nothing can be published and the user cannot see the site from here. Say so instead of pointing at a preview.",
    );
  }
  // Only the *presence* of the capability is announced. The absence of a browser is not worth a
  // sentence: an agent that cannot look simply should not claim to have looked, and the tool's
  // own definition already says what it does.
  if (capabilities.browser === true) {
    notes.push(
      "`browser_snapshot` reads the page in the preview — its URL, title, viewport and an outline of headings, landmarks and controls. It only reads: it cannot click, type or navigate, so do not describe interactions you could not have performed.",
    );
  }
  // Announced because it is the one tool whose cost falls on the *user*: it raises a permission
  // dialog, and the model needs to know both that it exists and that a refusal is an answer.
  if (capabilities.deviceLocation === true) {
    notes.push(
      "`device_location` asks the user's browser for the device's current position. It shows a **permission prompt**, so call it only when the task genuinely needs where the user is — not speculatively. If the user refuses, that is their decision: do not ask again in the same turn, and do not pretend you have the location. Coordinates come back rounded to about a kilometre unless you pass `precision: \"exact\"`.",
    );
  }
  if (notes.length === 0) {
    notes.push(
      "This session can scaffold, install, build, configure Netlify and publish a preview. Use all of it before you report success.",
    );
  }
  return notes.join("\n\n");
}

function describeProjectState(project: PromptProjectState | undefined): string | null {
  if (project === undefined) return null;
  const facts: string[] = [
    project.exists
      ? "There is already a project in the workspace. Follow the modify procedure, and read its files before changing them."
      : "The workspace has no project yet. Follow the create procedure.",
  ];
  if (project.framework !== undefined) facts.push(`Framework: \`${project.framework}\`.`);
  if (project.packageManager !== undefined) {
    facts.push(`Package manager: \`${project.packageManager}\`.`);
  }
  return bulletList(facts);
}
