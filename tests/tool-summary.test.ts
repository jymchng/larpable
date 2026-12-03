/** Grouping consecutive tool calls and the one line a group reads as. */

import { describe, expect, it } from "vitest";

import type { ConnectorToolInfo } from "../src/connectors/core/service";
import type { ChatEntry, ChatToolEntry, ChatToolStatus } from "../src/ui/chat";
import { groupChatEntries, summarizeToolGroup } from "../src/ui/tool-summary";

let next = 0;
function tool(name: string, status: ChatToolStatus = "ok"): ChatToolEntry {
  next += 1;
  return {
    kind: "tool",
    id: `call-${String(next)}`,
    name,
    label: name,
    summary: "",
    parallel: false,
    status,
    error: status === "failed" ? "boom" : null,
    durationMs: status === "running" ? null : 5,
    output: "",
    result: status === "running" ? null : "done",
    truncated: false,
  };
}

const text = (id: string): ChatEntry => ({ kind: "assistant", id, iteration: 0, text: "hi", streaming: false });
const summary = (...entries: ChatToolEntry[]): string => summarizeToolGroup(entries).text;

describe("groupChatEntries", () => {
  it("folds consecutive tool calls into one group keyed by the first call", () => {
    const a = tool("read_file");
    const b = tool("read_file");
    const c = tool("write_file");
    const items = groupChatEntries([text("t1"), a, b, c, text("t2")]);
    expect(items.map((item) => item.kind)).toEqual(["entry", "tool-group", "entry"]);
    const group = items[1];
    expect(group?.kind === "tool-group" ? group.entries : []).toEqual([a, b, c]);
    expect(group?.id).toBe(a.id);
  });

  it("leaves a lone tool call as an ordinary entry and splits runs at any non-tool entry", () => {
    const a = tool("read_file");
    const b = tool("execute_command");
    const c = tool("write_file");
    const items = groupChatEntries([a, text("t1"), b, c]);
    expect(items.map((item) => [item.kind, item.id])).toEqual([
      ["entry", a.id],
      ["entry", "t1"],
      ["tool-group", b.id],
    ]);
  });

  it("keeps the group's id stable as the run grows while streaming", () => {
    const a = tool("read_file");
    const b = tool("read_file");
    const first = groupChatEntries([a, b]);
    const later = groupChatEntries([a, b, tool("edit_file")]);
    expect(first[0]?.id).toBe(a.id);
    expect(later[0]?.id).toBe(a.id);
  });

  it("returns nothing for an empty transcript", () => {
    expect(groupChatEntries([])).toEqual([]);
  });
});

describe("summarizeToolGroup", () => {
  it("counts by kind in first-use order, with singular and plural", () => {
    expect(summary(tool("read_file"), tool("read_file"), tool("read_file"), tool("write_file"), tool("execute_command"))).toBe(
      "Read 3 files, wrote 1 file, ran 1 command",
    );
    expect(summary(tool("execute_command"), tool("execute_command"), tool("edit_file"))).toBe("Ran 2 commands, edited 1 file");
  });

  it("words listing, searching, folders and the project tools", () => {
    expect(summary(tool("list_files"), tool("search_files"), tool("search_files"))).toBe("Listed 1 folder, searched 2 times");
    expect(summary(tool("search_files"), tool("create_directory"))).toBe("Searched, created 1 folder");
    expect(summary(tool("install_dependencies"), tool("build_project"))).toBe("Installed dependencies, built the project");
  });

  it("falls back to a command for shell-like names and to tools for unknown names", () => {
    expect(summary(tool("bash"), tool("run_shell"))).toBe("Ran 2 commands");
    expect(summary(tool("mystery"), tool("other_thing"))).toBe("Used 2 tools");
  });

  it("reads in the present tense, with an ellipsis, while a call runs", () => {
    const result = summarizeToolGroup([tool("read_file"), tool("read_file", "running"), tool("write_file")]);
    expect(result.text).toBe("Reading 2 files, wrote 1 file…");
    expect(result.running).toBe(true);
  });

  it("counts failures", () => {
    const result = summarizeToolGroup([tool("read_file"), tool("execute_command", "failed")]);
    expect(result.text).toBe("Read 1 file, ran 1 command, 1 failed");
    expect(result.failed).toBe(1);
    expect(result.running).toBe(false);
  });

  it("names connector tools by their connector", () => {
    const info = (toolName: string): ConnectorToolInfo | null =>
      toolName.startsWith("linear__")
        ? {
            toolName,
            connectorId: "linear",
            connectorName: "Linear",
            connectionId: "c1",
            accountLabel: "me",
            capability: toolName.slice(8),
            title: "Issue",
            permission: "read",
          }
        : null;
    expect(summarizeToolGroup([tool("linear__get"), tool("linear__list"), tool("read_file")], info).text).toBe(
      "Used Linear 2 times, read 1 file",
    );
    expect(summarizeToolGroup([tool("linear__get"), tool("read_file")], info).text).toBe("Used Linear, read 1 file");
  });
});
