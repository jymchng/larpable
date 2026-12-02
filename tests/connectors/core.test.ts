import { describe, expect, it } from "vitest";

import {
  ConnectorError,
  codeForStatus,
  describeForModel,
  errorFromResponse,
  normalizeError,
  parseRetryAfter,
  recoveryFor,
  sanitizeText,
} from "@/connectors/core/errors";
import { assignToolNames, MAX_TOOL_NAME_LENGTH, shortHash, slugify } from "@/connectors/core/naming";
import {
  defaultEnabled,
  defaultPermissions,
  evaluatePermission,
  isCapabilityEnabled,
  requiresApproval,
  summarizePermissions,
} from "@/connectors/core/permissions";
import { createConnectorRegistry, validateDefinition } from "@/connectors/core/registry";
import { capability, connection, definition } from "./helpers";

describe("connector registry", () => {
  it("registers, lists sorted, gets, searches and unregisters", () => {
    const registry = createConnectorRegistry([definition({ id: "zeta", name: "Zeta Docs" })]);
    let changes = 0;
    const stop = registry.subscribe(() => {
      changes += 1;
    });
    registry.register(definition({ id: "alpha", name: "Alpha Tracker", description: "Issues and sprints", keywords: ["jira"] }));
    expect(registry.list().map((c) => c.id)).toEqual(["alpha", "zeta"]);
    expect(registry.get("alpha")?.name).toBe("Alpha Tracker");
    expect(registry.search("sprints").map((c) => c.id)).toEqual(["alpha"]);
    expect(registry.search("JIRA").map((c) => c.id)).toEqual(["alpha"]);
    expect(registry.search("  ").length).toBe(2);
    expect(registry.search("nothing-matches")).toEqual([]);
    registry.unregister("alpha");
    registry.unregister("alpha");
    expect(registry.get("alpha")).toBeUndefined();
    expect(changes).toBe(2);
    stop();
  });

  it("rejects duplicate ids and replaces only existing ones", () => {
    const registry = createConnectorRegistry();
    registry.register(definition({ id: "acme", name: "Acme" }));
    expect(() => registry.register(definition({ id: "acme", name: "Acme again" }))).toThrow(/already registered/);
    registry.replace(definition({ id: "acme", name: "Acme renamed" }));
    expect(registry.get("acme")?.name).toBe("Acme renamed");
    expect(() => registry.replace(definition({ id: "ghost", name: "Ghost" }))).toThrow(ConnectorError);
  });

  it("validates connector metadata", () => {
    const bad = [
      definition({ id: "Bad Id", name: "x" }),
      definition({ id: "ok", name: "   " }),
      definition({ id: "ok", name: "x".repeat(81) }),
      definition({ id: "ok", name: "x", description: "d".repeat(501) }),
      definition({ id: "ok", name: "x", category: "" }),
      definition({ id: "ok", name: "x", category: "c".repeat(41) }),
      definition({ id: "ok", name: "x", status: "bogus" as never }),
      definition({ id: "ok", name: "x", protocol: "smtp" as never }),
      definition({ id: "ok", name: "x", serverUrl: "" }),
      definition({ id: "ok", name: "x", createClient: undefined as never }),
      definition({ id: "ok", name: "x", capabilities: [capability("dup"), capability("dup")] }),
      definition({ id: "ok", name: "x", capabilities: [capability("bad name!")] }),
      definition({ id: "ok", name: "x", capabilities: [capability("p", { permission: "admin" as never })] }),
      definition({ id: "ok", name: "x", capabilities: [{ ...capability("s"), inputSchema: { type: "string" } as never }] }),
    ];
    for (const candidate of bad) expect(() => validateDefinition(candidate)).toThrow(ConnectorError);
    expect(validateDefinition(definition({ id: "native-one", name: "Native", protocol: "native", serverUrl: undefined })).id).toBe("native-one");
  });
});

describe("tool naming", () => {
  it("slugifies and hashes deterministically", () => {
    expect(slugify("Acme Docs (Work)!")).toBe("acme_docs_work");
    expect(slugify("Café Ünïcode")).toBe("cafe_unicode");
    expect(slugify("!!!")).toBe("app");
    expect(shortHash("abc")).toBe(shortHash("abc"));
    expect(shortHash("abc")).not.toBe(shortHash("abd"));
    expect(shortHash("abc")).toHaveLength(6);
  });

  it("namespaces by connector and adds the account only when a connector has two connections", () => {
    const names = assignToolNames([
      { connectorId: "gh", connectorName: "GitHub", connectionId: "c1", accountLabel: "work", capability: "list_issues" },
      { connectorId: "gh", connectorName: "GitHub", connectionId: "c2", accountLabel: "personal", capability: "list_issues" },
      { connectorId: "drive", connectorName: "Google Drive", connectionId: "c3", accountLabel: "me", capability: "search_files" },
    ]);
    expect([...names.keys()].sort()).toEqual(["github_personal_list_issues", "github_work_list_issues", "google_drive_search_files"]);
    expect(names.get("google_drive_search_files")?.capability).toBe("search_files");
  });

  it("is order-independent, avoids reserved names and collisions, and respects the length limit", () => {
    const requests = [
      { connectorId: "read", connectorName: "Read", connectionId: "c1", accountLabel: "a", capability: "file" },
      { connectorId: "x", connectorName: "A B", connectionId: "c2", accountLabel: "a", capability: "c" },
      { connectorId: "y", connectorName: "A", connectionId: "c3", accountLabel: "a", capability: "b_c" },
      { connectorId: "z", connectorName: "Long ".repeat(20), connectionId: "c4", accountLabel: "a", capability: "very_long_capability_name_".repeat(3) },
    ];
    const first = assignToolNames(requests, new Set(["read_file"]));
    const second = assignToolNames([...requests].reverse(), new Set(["read_file"]));
    expect([...first.keys()].sort()).toEqual([...second.keys()].sort());
    expect(first.has("read_file")).toBe(false);
    expect(first.size).toBe(4);
    for (const name of first.keys()) {
      expect(name.length).toBeLessThanOrEqual(MAX_TOOL_NAME_LENGTH);
      expect(name).toMatch(/^[a-z0-9_]+$/);
    }
  });
});

describe("permissions", () => {
  const read = capability("list", { permission: "read" });
  const remove = capability("delete_doc", { permission: "delete" });
  const send = capability("send", { permission: "execute" });
  const sensitiveRead = capability("read_secret", { permission: "read", sensitive: true });

  it("defaults delete off and everything else on, and honours explicit choices", () => {
    expect(defaultEnabled(read)).toBe(true);
    expect(defaultEnabled(remove)).toBe(false);
    expect(defaultEnabled(capability("x", { permission: "execute", defaultEnabled: false }))).toBe(false);
    expect(defaultPermissions([read, remove])).toEqual({ list: true, delete_doc: false });
    expect(isCapabilityEnabled({ list: false }, read)).toBe(false);
    expect(isCapabilityEnabled(undefined, read)).toBe(true);
  });

  it("requires approval for anything that is not a plain read", () => {
    expect(requiresApproval(read)).toBe(false);
    expect(requiresApproval(send)).toBe(true);
    expect(requiresApproval(remove)).toBe(true);
    expect(requiresApproval(sensitiveRead)).toBe(true);
    expect(requiresApproval(capability("w", { permission: "create", sensitive: false }))).toBe(true);
  });

  it("evaluates every rule in order", () => {
    const def = definition({ id: "acme", name: "Acme" });
    const live = connection({ id: "c1", connectorId: "acme", capabilities: [read, send] });
    const base = { connector: def, connection: live, capabilityName: "list", permissions: undefined, session: undefined };
    expect(evaluatePermission(base)).toEqual({ allowed: true, approval: false });
    expect(evaluatePermission({ ...base, capabilityName: "send" })).toEqual({ allowed: true, approval: true });
    expect(evaluatePermission({ ...base, connection: undefined })).toMatchObject({ allowed: false, code: "AUTH_REQUIRED" });
    expect(evaluatePermission({ ...base, connector: undefined })).toMatchObject({ allowed: false, code: "CAPABILITY_NOT_FOUND" });
    expect(evaluatePermission({ ...base, connector: { ...def, disabled: true } })).toMatchObject({ allowed: false, code: "PERMISSION_DENIED" });
    expect(evaluatePermission({ ...base, connector: { ...def, status: "planned" } })).toMatchObject({ allowed: false, code: "PERMISSION_DENIED" });
    expect(evaluatePermission({ ...base, connection: { ...live, status: "expired" } })).toMatchObject({ code: "AUTH_EXPIRED" });
    expect(evaluatePermission({ ...base, connection: { ...live, status: "error" } })).toMatchObject({ code: "AUTH_REQUIRED" });
    expect(evaluatePermission({ ...base, session: { disabledConnections: ["c1"] } })).toMatchObject({ code: "PERMISSION_DENIED" });
    expect(evaluatePermission({ ...base, capabilityName: "nope" })).toMatchObject({ code: "CAPABILITY_NOT_FOUND" });
    expect(evaluatePermission({ ...base, permissions: { list: false } })).toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("summarizes enabled and approval-needing tools", () => {
    expect(summarizePermissions([read, send, remove], undefined)).toEqual({ enabled: 2, total: 3, needApproval: 1 });
  });
});

describe("errors", () => {
  it("maps statuses and recoveries", () => {
    expect([401, 403, 404, 408, 400, 429, 503, 302].map(codeForStatus)).toEqual([
      "AUTH_EXPIRED",
      "PERMISSION_DENIED",
      "CAPABILITY_NOT_FOUND",
      "TIMEOUT",
      "INVALID_ARGUMENTS",
      "RATE_LIMITED",
      "SERVER_ERROR",
      "INVALID_RESPONSE",
    ]);
    expect(recoveryFor("AUTH_EXPIRED", "c1")).toEqual({ kind: "reauthenticate", connectionId: "c1" });
    expect(recoveryFor("AUTH_REVOKED", "c1")).toEqual({ kind: "reconnect", connectionId: "c1" });
    expect(recoveryFor("AUTH_EXPIRED")).toBeUndefined();
    expect(recoveryFor("RATE_LIMITED", undefined, 5000)).toEqual({ kind: "retry", afterMs: 5000 });
    expect(recoveryFor("INVALID_ARGUMENTS")).toEqual({ kind: "fix-arguments" });
    expect(recoveryFor("CANCELLED")).toBeUndefined();
  });

  it("parses Retry-After in seconds and as a date", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
  });

  it("builds errors from responses without copying headers", async () => {
    const response = new Response("slow down", { status: 429, headers: { "retry-after": "2", authorization: "Bearer abcdefghijkl" } });
    const error = await errorFromResponse(response, "c1");
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.retryAfterMs).toBe(2000);
    expect(error.message).toMatch(/2 s/);
    expect(JSON.stringify(error.toJSON())).not.toContain("abcdefghijkl");
    const server = await errorFromResponse(new Response("boom", { status: 502 }));
    expect(server.message).toMatch(/HTTP 502/);
  });

  it("redacts credential-shaped text and stack traces", () => {
    const text = [
      "Authorization: Bearer sk-live-1234567890abcdef",
      "token=ghp_abcdefghijklmnopqrstuvwxyz0123",
      "https://x.test/cb?code=secretcode123&state=ok",
      "xoxb-1234567890-abcdefghij",
      "    at fn (file.ts:1:2)",
      "api_key: 'super-secret-value'",
    ].join("\n");
    const clean = sanitizeText(text, ["custom-secret-1"]);
    expect(clean).not.toMatch(/1234567890abcdef|ghp_|secretcode123|xoxb-|super-secret|at fn/);
    expect(clean).toContain("state=ok");
    expect(sanitizeText("my custom-secret-1 here", ["custom-secret-1"])).toBe("my [redacted] here");
    expect(sanitizeText("x".repeat(600)).length).toBeLessThan(510);
  });

  it("normalizes anything thrown into a ConnectorError", () => {
    const abort = new DOMException("x", "AbortError");
    expect(normalizeError(abort).code).toBe("CANCELLED");
    expect(normalizeError(new DOMException("x", "TimeoutError")).code).toBe("TIMEOUT");
    expect(normalizeError(new TypeError("Failed to fetch")).code).toBe("CONNECTION_FAILED");
    expect(normalizeError("plain").code).toBe("SERVER_ERROR");
    expect(normalizeError(new Error("x"), "INVALID_RESPONSE").code).toBe("INVALID_RESPONSE");
    const existing = new ConnectorError("TIMEOUT");
    expect(normalizeError(existing)).toBe(existing);
  });

  it("tells the model what to do next", () => {
    expect(describeForModel(new ConnectorError("AUTH_EXPIRED", undefined, { recovery: { kind: "reauthenticate", connectionId: "c" } }))).toMatch(/reconnect/);
    expect(describeForModel(new ConnectorError("RATE_LIMITED", undefined, { recovery: { kind: "retry", afterMs: 4000 } }))).toMatch(/4 s/);
    expect(describeForModel(new ConnectorError("TIMEOUT", undefined, { recovery: { kind: "retry" } }))).toMatch(/retry once/);
    expect(describeForModel(new ConnectorError("PERMISSION_DENIED", undefined, { recovery: { kind: "update-permissions", connectionId: "c", capability: "x" } }))).toMatch(/disabled/);
    expect(describeForModel(new ConnectorError("INVALID_ARGUMENTS", undefined, { recovery: { kind: "fix-arguments" } }))).toMatch(/Correct/);
    expect(describeForModel(new ConnectorError("CANCELLED"))).toBe("[CANCELLED] The operation was cancelled.");
  });
});
