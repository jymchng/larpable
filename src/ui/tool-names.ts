/**
 * What a harness tool is called in front of a person.
 *
 * The agent's tools carry wire names (`read_file`, `execute_command`): stable ids the model
 * and the stored per-session selection use, and the wrong thing to make a user read. This
 * module is presentation only — it never changes an id, and `selectedTools` keeps the raw
 * names. Every built-in tool (`src/agent/tools/*`, plus the connector runtime's three) has an
 * explicit label; anything else is humanised from its shape, so a tool added later reads as
 * words rather than as snake_case until someone gives it a better name here.
 */

/** Explicit labels for every built-in harness tool, keyed by wire name. */
export const TOOL_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  // fs.ts
  read_file: "Read file",
  write_file: "Write file",
  edit_file: "Edit file",
  list_files: "List files",
  search_files: "Search files",
  delete_file: "Delete file",
  create_directory: "Create folder",
  // shell.ts
  execute_command: "Run command",
  run_command: "Run command",
  get_process_output: "Process output",
  terminate_process: "Stop process",
  list_processes: "List processes",
  // build / install / scaffold / netlify / preview / index
  build_project: "Build project",
  install_dependencies: "Install dependencies",
  scaffold_project: "Create project",
  ensure_netlify_config: "Netlify config",
  publish_preview: "Publish preview",
  browser_snapshot: "Read the page",
  browser_click: "Click on the page",
  browser_type: "Type on the page",
  browser_navigate: "Navigate the preview",
  browser_press: "Press a key on the page",
  browser_console: "Read the page console",
  browser_network: "Read the page network",
  preview_status: "Preview status",
  project_status: "Project status",
  // connectors runtime
  connectors_describe: "Describe connectors",
  connectors_call: "Call connector",
  connectors_request_connection: "Request connection",
};

/** Words that read better in a fixed spelling than in sentence case. */
const WORD_SPELLINGS: Readonly<Record<string, string>> = {
  api: "API",
  url: "URL",
  urls: "URLs",
  id: "ID",
  ids: "IDs",
  mcp: "MCP",
  http: "HTTP",
  json: "JSON",
  html: "HTML",
  css: "CSS",
  pr: "PR",
  github: "GitHub",
  npm: "npm",
};

function words(segment: string): string[] {
  return segment
    // camelCase and PascalCase boundaries: "readFile" → "read File", "HTMLPage" → "HTML Page"
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_\-.:/]+/)
    .filter((word) => word.length > 0);
}

/** "read_file" → "Read file", "listAllItems" → "List all items". Sentence case, known acronyms kept. */
export function humanizeToolName(name: string): string {
  const parts = words(name).map((word, index) => {
    const spelled = WORD_SPELLINGS[word.toLowerCase()];
    if (spelled !== undefined) return spelled;
    // An all-caps word the source spelled that way on purpose stays as written.
    if (word.length > 1 && word === word.toUpperCase() && /[A-Z]/.test(word)) return word;
    const lower = word.toLowerCase();
    return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
  });
  return parts.length > 0 ? parts.join(" ") : name;
}

/** Title-ish name for a connector: each word capitalised ("google_drive" → "Google Drive"). */
function connectorLabel(name: string): string {
  return words(name)
    .map((word) => WORD_SPELLINGS[word.toLowerCase()] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * The friendly name for a tool's wire name.
 *
 * - A built-in tool gets its explicit label.
 * - A namespaced connector tool (`mcp__<connector>__<operation>`) reads as
 *   "<Connector>: <Operation>". `resolveConnector` may map the connector id to the name the
 *   user gave it; without one the id is humanised.
 * - Anything else is humanised from snake_case, kebab-case, dotted or camelCase.
 */
export function toolDisplayName(name: string, resolveConnector?: (id: string) => string | undefined): string {
  const known = TOOL_DISPLAY_NAMES[name];
  if (known !== undefined) return known;
  const namespaced = /^mcp__(.+?)__(.+)$/.exec(name);
  if (namespaced !== null) {
    const [, connectorId, operation] = namespaced as unknown as [string, string, string];
    const connector = resolveConnector?.(connectorId)?.trim() || connectorLabel(connectorId);
    return `${connector}: ${humanizeToolName(operation)}`;
  }
  return humanizeToolName(name);
}
