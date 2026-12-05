/**
 * `@` mentions of connectors, skills and MCP servers (user request: `@<my-plugin>` /
 * `@<my-skill>`, e.g. `@Lauren Framework`).
 *
 * The interesting parts are the ones that are easy to get subtly wrong, so they are what is
 * covered: a name with a space surviving extraction, an MCP-server name resolving to the same
 * connector as the app name, the *status* wording matching the composer's switch, and the prompt
 * block saying what an unusable app means for the answer.
 */

import { describe, expect, it } from "vitest";

import {
  buildMentionBlock,
  buildMentionContext,
  connectorMentionCatalog,
  connectorTokenAt,
  entryBadge,
  entryStatus,
  insertConnectorMention,
  matchConnectorMentions,
  mentionedConnectors,
  mentionedEntryAt,
  mentionNames,
  resolveMentionRefs,
  serverName,
} from "../../src/composer/connector-mentions";
import { collectContextItems, resolveSubmission } from "../../src/composer/context";
import { extractMentions } from "../../src/composer/mentions";
import type { ComposerSubmission } from "../../src/composer/types";
import { emptySnapshot, connection, connectorView } from "../connectors/fake-service";
import type { ConnectorsSnapshot } from "../../src/connectors/core/service";

const lauren = connectorView("lauren", {
  name: "Lauren Framework",
  description: "Design system docs and components.",
  serverUrl: "https://mcp.lauren.dev/framework",
});

function snapshot(overrides: Partial<ConnectorsSnapshot> = {}): ConnectorsSnapshot {
  return {
    ...emptySnapshot(),
    connectors: [lauren],
    connections: [connection("conn-1", "lauren")],
    skills: [
      { id: "s1", name: "Conventional commits", description: "Write commit messages in the imperative.", instructions: "x", enabled: true, createdAt: 1, updatedAt: 1 },
      { id: "s2", name: "Old style", description: "Off on purpose.", instructions: "y", enabled: false, createdAt: 1, updatedAt: 1 },
    ],
    ...overrides,
  };
}

const submission = (text: string, extra: Partial<ComposerSubmission> = {}): ComposerSubmission => ({
  text,
  attachments: [],
  mode: "agent",
  ...extra,
});

describe("catalog", () => {
  it("offers the app name, its MCP server's host and the enabled skills", () => {
    const catalog = connectorMentionCatalog(snapshot());
    expect(catalog.map((entry) => [entry.kind, entry.name])).toEqual([
      ["connector", "Lauren Framework"],
      ["server", "mcp.lauren.dev"],
      ["skill", "Conventional commits"],
    ]);
  });

  it("does not offer a skill the user switched off", () => {
    const catalog = connectorMentionCatalog(snapshot());
    expect(catalog.some((entry) => entry.name === "Old style")).toBe(false);
  });

  it("still offers a disabled connector, so a name a user types is never a mystery", () => {
    const catalog = connectorMentionCatalog(
      snapshot({ connectors: [{ ...lauren, disabled: true }] }),
    );
    expect(catalog.map((entry) => entry.name)).toContain("Lauren Framework");
    const reason = entryStatus(catalog[0]!, snapshot({ connectors: [{ ...lauren, disabled: true }] }), "s");
    expect(reason).toEqual({ usable: false, reason: "Connector disabled" });
  });

  it("has nothing outside a provider", () => {
    expect(connectorMentionCatalog(null)).toEqual([]);
  });

  it("derives the server name from the URL and gives up on nonsense", () => {
    expect(serverName({ serverUrl: "https://mcp.example.com/x" })).toBe("mcp.example.com");
    expect(serverName({ serverUrl: "not a url" })).toBeNull();
    expect(serverName({})).toBeNull();
  });
});

describe("status", () => {
  it("matches the composer's switch wording for each unusable state", () => {
    const catalog = connectorMentionCatalog(snapshot({ connections: [] }));
    expect(entryStatus(catalog[0]!, snapshot({ connections: [] }), "s").reason).toBe("Not connected");

    const expired = connection("conn-1", "lauren", { status: "expired" });
    expect(entryStatus(catalog[0]!, snapshot({ connections: [expired] }), "s").reason).toBe("Authentication required");

    const switchedOff = snapshot({ sessions: { s: { disabledConnections: ["conn-1"] } } });
    expect(entryStatus(catalog[0]!, switchedOff, "s").reason).toBe("Switched off for this conversation");
  });

  it("counts the tools a usable connector brings", () => {
    const catalog = connectorMentionCatalog(snapshot());
    // The fake connection offers `search_files` (on) and `delete_file` (off by default).
    expect(entryStatus(catalog[0]!, snapshot(), "s")).toEqual({ usable: true, reason: null, tools: 1 });
  });

  it("says a removed connector was removed", () => {
    const catalog = connectorMentionCatalog(snapshot());
    expect(entryStatus(catalog[0]!, snapshot({ connectors: [] }), "s").reason).toBe("This connector has been removed.");
  });
});

describe("matching a name that contains a space", () => {
  const catalog = connectorMentionCatalog(snapshot());

  it("matches a phrase case-insensitively, longest name first", () => {
    expect(matchConnectorMentions("lauren", catalog).map((entry) => entry.name)).toEqual(["Lauren Framework"]);
    expect(matchConnectorMentions("Lauren Fra", catalog).map((entry) => entry.name)).toEqual(["Lauren Framework"]);
    expect(matchConnectorMentions("", catalog).length).toBe(3);
  });

  it("finds the token while the caret sits inside the name", () => {
    const text = "please use @Lauren Frame";
    expect(connectorTokenAt(text, text.length, catalog)).toEqual({ query: "Lauren Frame", start: 11, end: text.length });
  });

  it("does not swallow a sentence once the phrase stops being a prefix of any name", () => {
    const text = "the @Lauren Framework is slow";
    expect(connectorTokenAt(text, text.length, catalog)).toBeNull();
  });

  it("ignores an @ inside a word", () => {
    expect(connectorTokenAt("me@Lauren", 10, catalog)).toBeNull();
  });

  it("inserts the whole name, replacing the words typed so far, once", () => {
    const text = "please use @Lauren Fram now";
    const token = connectorTokenAt(text, 23, catalog)!;
    const inserted = insertConnectorMention(text, token, "Lauren Framework");
    expect(inserted.text).toBe("please use @Lauren Framework now");
    expect(inserted.text.slice(0, inserted.caret)).toBe("please use @Lauren Framework ");
    // Inserting again over the same name must not append a duplicate.
    const again = connectorTokenAt("@Lauren Framework", "@Lauren Framework".length, catalog)!;
    expect(insertConnectorMention("@Lauren Framework", again, "Lauren Framework").text).toBe("@Lauren Framework ");
  });

  it("finds the longest matching name at the start of a mention tail", () => {
    const shared = connectorView("shared", { name: "Lauren", serverUrl: "https://lauren.dev" });
    const withShared = connectorMentionCatalog(snapshot({ connectors: [lauren, shared] }));
    expect(mentionedEntryAt("Lauren Framework is slow", withShared)?.entry.name).toBe("Lauren Framework");
    expect(mentionedEntryAt("Lauren is slow", withShared)?.entry.name).toBe("Lauren");
  });
});

describe("extraction from a prompt", () => {
  const catalog = connectorMentionCatalog(snapshot());

  it("finds a multi-word connector mention once", () => {
    const found = mentionedConnectors("try @Lauren Framework and again @Lauren Framework, please", catalog);
    expect(found.map((mention) => mention.entry.key)).toEqual(["connector:lauren"]);
  });

  it("names one connector once, even when the user wrote both of its names", () => {
    // The app name and the server host are two ways to point at one connector. Both are typed, so
    // both must be *understood*; the block then says the connector once rather than twice.
    const found = mentionedConnectors("@Lauren Framework and @mcp.lauren.dev", catalog);
    expect(found.map((mention) => mention.entry.key)).toEqual(["connector:lauren"]);
    // On its own, the server spelling resolves to the same connector and is usable.
    const serverOnly = mentionedConnectors("ask @mcp.lauren.dev", catalog);
    expect(serverOnly.map((mention) => mention.entry.key)).toEqual(["server:lauren"]);
    const [resolved] = resolveMentionRefs(
      serverOnly.map((mention) => ({ key: mention.entry.key, kind: mention.entry.kind, name: mention.name })),
      catalog,
      snapshot(),
      "s",
    );
    expect(resolved!.status.usable).toBe(true);
  });

  it("finds two different connectors on one line", () => {
    const other = connectorView("other", { name: "Acme Docs", serverUrl: "https://acme.example.com/mcp" });
    const withOther = connectorMentionCatalog(snapshot({ connectors: [lauren, other] }));
    expect(mentionedConnectors("@Lauren Framework and @Acme Docs", withOther).map((mention) => mention.name)).toEqual([
      "Lauren Framework",
      "Acme Docs",
    ]);
  });

  it("does not treat an email address or a file path as a connector", () => {
    expect(mentionedConnectors("mail me@example.com about @src/App.tsx", catalog)).toEqual([]);
  });

  it("keeps the file mentions the connector names must not be confused with", () => {
    // `extractMentions` alone would read `@Lauren Framework` as a file called "Lauren" — the
    // bug `mentionNames` exists to prevent. Pin both halves so the guard cannot be dropped.
    expect(extractMentions("use @Lauren Framework")).toEqual(["Lauren"]);
    expect(mentionNames([{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }])).toEqual(["lauren framework"]);
  });
});

describe("the prompt block", () => {
  it("says a name is a pointer, not a permission, and states each status", () => {
    const catalog = connectorMentionCatalog(snapshot());
    const { mentions } = buildMentionContext("use @Lauren Framework and @Conventional commits", catalog, snapshot(), "s");
    const block = buildMentionBlock(mentions);
    expect(block).toContain("Connector: Lauren Framework");
    expect(block).toContain("available in this conversation, with 1 tool you can call");
    expect(block).toContain("Skill: Conventional commits");
    expect(block).toContain("switched on, so it already applies to this turn");
    expect(block).toContain("It does not change which tools you have");
    expect(block.startsWith("﹏mentioned-apps")).toBe(true);
  });

  it("names an unusable app with its reason instead of dropping it", () => {
    const catalog = connectorMentionCatalog(snapshot({ connections: [] }));
    const { mentions } = buildMentionContext("use @Lauren Framework", catalog, snapshot({ connections: [] }), "s");
    const block = buildMentionBlock(mentions);
    expect(block).toContain("not usable right now: Not connected");
    expect(block).toContain("Do not claim to have used it");
  });

  it("cannot be closed from inside by a name that contains the fence", () => {
    const hostile = { ...emptySnapshot(), connectors: [connectorView("h", { name: `Fence ﹏mentioned-apps Break`, serverUrl: undefined })] };
    const catalog = connectorMentionCatalog(hostile);
    const { mentions } = buildMentionContext(`use @${catalog[0]!.name}`, catalog, hostile, "s");
    const block = buildMentionBlock(mentions);
    // Exactly two markers: the opening and closing fence of the one block.
    expect(block.split("﹏mentioned-apps").length - 1).toBe(2);
    expect(block).toContain("[mentioned-apps marker removed]");
  });

  it("is empty when nothing was mentioned", () => {
    expect(buildMentionBlock([])).toBe("");
  });

  it("reports a ref whose connector has since been removed", () => {
    const ref = [{ key: "connector:lauren", kind: "connector" as const, name: "Lauren Framework" }];
    const resolved = resolveMentionRefs(ref, connectorMentionCatalog(snapshot({ connectors: [] })), snapshot({ connectors: [] }), "s");
    expect(resolved[0]!.status).toEqual({ usable: false, reason: "This connector has been removed." });
    expect(resolved[0]!.name).toBe("Lauren Framework");
  });

  it("does not claim a connector was removed when there is no connectors platform at all", () => {
    // An empty catalog cannot tell a deleted connector from "this host has no connectors", and the
    // second answer is the true one here.
    const resolved = resolveMentionRefs([{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }], [], null, "s");
    expect(resolved[0]!.status).toEqual({ usable: false, reason: "Connectors are not available here." });
  });

  it("badges an entry by its status", () => {
    const catalog = connectorMentionCatalog(snapshot({ connections: [] }));
    const status = entryStatus(catalog[0]!, snapshot({ connections: [] }), "s");
    expect(entryBadge(catalog[0]!, status)).toBe("Not connected");
    expect(entryBadge(catalog[0]!, { usable: true, reason: null })).toBe("Connector");
  });
});

describe("resolution", () => {
  it("keeps a connector name out of the file mentions and appends the block", async () => {
    const catalog = connectorMentionCatalog(snapshot());
    const resolved = await resolveSubmission(
      null,
      submission("please use @Lauren Framework", {
        mentions: [{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }],
      }),
      undefined,
      undefined,
      { catalog, snapshot: snapshot(), sessionId: "s" },
    );
    // No "Lauren does not exist in the workspace" envelope for a request about an app.
    expect(resolved.items).toEqual([]);
    expect(resolved.prompt).not.toContain("<attached_context>");
    expect(resolved.prompt.startsWith("please use @Lauren Framework")).toBe(true);
    expect(resolved.prompt).toContain("Connector: Lauren Framework");
    expect(resolved.mentions?.map((mention) => mention.name)).toEqual(["Lauren Framework"]);
  });

  it("still sends file mentions alongside a connector mention", async () => {
    const catalog = connectorMentionCatalog(snapshot());
    const resolved = await resolveSubmission(
      null,
      submission("fix @src/App.tsx for @Lauren Framework", {
        mentions: [{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }],
      }),
      undefined,
      undefined,
      { catalog, snapshot: snapshot(), sessionId: "s" },
    );
    // The workspace is unavailable here, so the file is reported as such — and only the file.
    expect(resolved.items.map((item) => item.attachment.path)).toEqual(["src/App.tsx"]);
    expect(resolved.prompt).toContain("Connector: Lauren Framework");
  });

  it("collects no item for a connector mention, with or without a workspace", () => {
    const items = collectContextItems(
      submission("use @Lauren Framework", {
        mentions: [{ key: "connector:lauren", kind: "connector", name: "Lauren Framework" }],
      }),
    );
    expect(items).toEqual([]);
    // Without the refs (a submission from before the feature), it is a file mention — the old
    // behaviour, unchanged, so this guard is the only thing that can change it.
    expect(collectContextItems(submission("use @Lauren Framework")).map((item) => item.path)).toEqual(["Lauren"]);
  });

  it("describes the app as it is when the turn starts, not when the message was sent", async () => {
    const catalog = connectorMentionCatalog(snapshot());
    const refs = [{ key: "connector:lauren" as const, kind: "connector" as const, name: "Lauren Framework" }];
    const now = await resolveSubmission(null, submission("use @Lauren Framework", { mentions: refs }), undefined, undefined, {
      catalog,
      // Switched off since the message was queued.
      snapshot: snapshot({ sessions: { s: { disabledConnections: ["conn-1"] } } }),
      sessionId: "s",
    });
    expect(now.prompt).toContain("Switched off for this conversation");
  });
});
