import { describe, expect, it } from "vitest";

import { TOOL_DISPLAY_NAMES, humanizeToolName, toolDisplayName } from "../src/ui/tool-names";

describe("toolDisplayName", () => {
  it("has an explicit label for every built-in harness tool", () => {
    const builtIns = [
      "read_file", "write_file", "edit_file", "list_files", "search_files", "delete_file", "create_directory",
      "execute_command", "get_process_output", "terminate_process", "list_processes",
      "build_project", "install_dependencies", "scaffold_project", "ensure_netlify_config",
      "publish_preview", "preview_status", "project_status",
      "connectors_describe", "connectors_call", "connectors_request_connection",
    ];
    for (const name of builtIns) expect(TOOL_DISPLAY_NAMES[name], name).toBeTypeOf("string");
    expect(toolDisplayName("read_file")).toBe("Read file");
    expect(toolDisplayName("write_file")).toBe("Write file");
    expect(toolDisplayName("run_command")).toBe("Run command");
    expect(toolDisplayName("execute_command")).toBe("Run command");
  });

  it("humanises unknown snake, kebab, dotted and camel case names", () => {
    expect(toolDisplayName("fetch_page_metadata")).toBe("Fetch page metadata");
    expect(toolDisplayName("open-pull-request")).toBe("Open pull request");
    expect(toolDisplayName("custom.action")).toBe("Custom action");
    expect(toolDisplayName("fetchRemoteURL")).toBe("Fetch remote URL");
    expect(humanizeToolName("get_api_key")).toBe("Get API key");
    expect(humanizeToolName("")).toBe("");
  });

  it("reads namespaced connector tools as Connector: Operation", () => {
    expect(toolDisplayName("mcp__google_drive__list_files")).toBe("Google Drive: List files");
    expect(toolDisplayName("mcp__github__create_issue")).toBe("GitHub: Create issue");
    expect(toolDisplayName("mcp__abc123__search", (id) => (id === "abc123" ? "My Notes" : undefined))).toBe("My Notes: Search");
  });
});
