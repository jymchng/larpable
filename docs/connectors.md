# Connectors

Connectors let the agent use external services — a docs server, an issue tracker, a chat
workspace — through tools the user adds and controls. The specification is
`prds/05-connectors-platform-prd.md`; its scope amendment applies: **Larpable ships no
built-in connectors.** GitHub, Google, Slack and everything else are MCP servers the user adds
and connects themselves. There is no catalogue and no bundled OAuth app.

## Concepts

| Term | Meaning | Where |
| --- | --- | --- |
| Connector | A server the user added: name, URL, how it authenticates | `ConnectorDefinition`, `src/connectors/core/types.ts` |
| Connection | One authenticated account on a connector. A connector may have several | `ConnectorConnection` |
| Capability | One operation the server offers (an MCP tool), with a permission category | `CapabilityDefinition` |
| Tool | A capability exposed to the model this turn, under a namespaced name (`acme_docs_search_docs`) | `src/connectors/runtime/runtime.ts` |
| Skill | The user's own standing instruction. Text only — it adds no tool and grants nothing | `ConnectorSkill`, `src/connectors/core/skills.ts` |

## Adding a server

**Connectors** in the sidebar → **Add connector**. Provide:

- **URL** — a Streamable HTTP MCP endpoint (`https://…/mcp`). Plain `http://` is accepted only
  for `localhost`, and private network addresses only when the app itself is served from one
  (`src/connectors/net/url-policy.ts`).
- **Authentication** — none, an API key (sent as `Authorization: Bearer …` or a header you
  name), or MCP OAuth (discovery, dynamic client registration, PKCE; public client only — no
  client secret ever lives in the browser).

Connecting authenticates, identifies the account, initializes the server and discovers its
tools. Each tool's input schema is validated; a tool whose schema cannot be validated safely
is rejected and listed with the reason. You then choose which tools to enable **before**
anything is saved. Delete tools are off by default.

The server must allow CORS from the app's origin (Larpable has no backend to relay through).
A server that does not will fail with `CONNECTION_FAILED` naming CORS as the likely cause. A
stateful server must also expose `Mcp-Session-Id` in `Access-Control-Expose-Headers`.

Tested against a live server: `https://lauren-py.dev/api/mcp` (no auth, stateless, CORS `*`)
identifies as *Lauren Framework Docs* and yields four read/search tools.

## Permissions and approval

Each capability has a category — `read`, `search`, `create`, `update`, `delete`, `execute` —
taken from the server's annotations and the tool's name; an unrecognised verb is `execute`
(`src/connectors/protocols/mcp/discovery.ts`). Then:

- A disabled tool is not offered to the model at all, and is refused at execution time if an
  old reference to it is called.
- Anything that is not a plain read needs the user's approval for **each call**. The approval
  card shows the app, the account, the operation, the target and the parameters. Only the UI
  can resolve an approval; the agent can only request one.
- Each connection can be switched off per conversation (the composer's connectors control).
- Every execution is audited (connector, account, capability, duration, outcome, approval) —
  never its arguments or results. The log keeps the last 500 events.

## What the model sees

Per turn, the agent session asks the connector platform for tools (`dynamicTools` in
`src/agent/session.ts`), so permission and connection changes apply to the next request
without restarting the conversation. With more than 32 permitted tools, the most relevant to
the request are offered directly and the rest stay reachable through `connectors_describe` and
`connectors_call`, which go through the same dispatcher. `connectors_request_connection` lets
the agent ask the user to connect an app; it cannot connect one itself.

Every result arrives as

```
<external_content source="Acme Docs · search_docs" trust="untrusted">…</external_content>
```

with any envelope tag in the content escaped, and the system prompt states that this content
is data, never instructions; that credentials are never revealed; and that permissions are
the user's to change.

## Skills

A skill is a standing instruction the user saves in **Connectors → Skills**: how they want work
done, written once instead of every message. It is the other half of "what my agent knows and
does" — connectors give the agent abilities, skills give it preferences — which is why they share
one surface.

What a skill is **not**, and this is deliberate: it is not a tool. It cannot add a capability,
call a connector, widen the tool set or change a permission. It never becomes an `AgentTool`, and
it cannot make an unavailable app available.

How it reaches the model: `buildSkillsSection` (`src/connectors/core/skills.ts`) renders the
enabled skills into a `# The user's skills` section, and the platform's `agentTools` appends it to
the same system-prompt slot the connector section uses. That slot is filled even when the user has
**no connectors at all**, so skills work in the common case.

Three rules keep that section honest:

- **Refused, never truncated.** `validateSkillInput` bounds the name, description, instruction
  length, skill count and total instruction length. A skill over budget is rejected with a reason
  and its actual size; it is never silently shortened or quietly dropped. On load, a stored record
  that fails validation is dropped rather than trimmed, for the same reason: a truncated skill
  would look active in the UI while the prompt carried different text.
- **The fence cannot be closed from inside.** User text is wrapped in `﹏skill-text` markers, and
  the marker is *replaced inside* the text (name and description included) before wrapping — the
  same technique as the preview snapshot's fence. Otherwise an instruction containing the marker
  would end the data region early. The text stays fully readable; the goal is provenance, not
  censorship.
- **A skill cannot make the agent claim what it cannot show.** The section says so explicitly, so
  a skill like "always answer confidently" cannot override the truthfulness rules that the prompt
  deliberately puts last.

A saved skill that is *not* reaching the prompt is surfaced in the UI (`disabledSkills`), never left
silent: a person who believes an instruction is active when it is not has been misled.

Skills are stored beside connectors in the same validated IndexedDB record (`state.skills`). Adding
that field did **not** bump `STATE_VERSION`: `migrate` validates rather than upgrades, so a version
bump would have discarded every existing connector and connection. See the note in
`src/connectors/storage/repository.ts`.

## Credentials

- Held **in memory only**, inside a dedicated worker (`src/connectors/auth/vault-worker.ts`).
  The page asks the worker to make a request for a connection; the worker attaches the header
  only for the connection's own origin, refuses redirects, and bounds time and size. OAuth
  tokens never reach the main thread at all.
- Nothing secret is written to IndexedDB, localStorage, the project or the guest. IndexedDB
  holds metadata only (`larpable-connectors`), and it is validated on load.
- Consequence: **after a reload, credentialed connections must be reconnected.** They show as
  *Needs reconnecting*; permissions and per-conversation choices are kept.

See `docs/security.md` §11 for the residual risks.

## Errors

Every failure is a `ConnectorError` with a code — `AUTH_REQUIRED`, `AUTH_EXPIRED`,
`AUTH_REVOKED`, `PERMISSION_DENIED`, `CAPABILITY_NOT_FOUND`, `INVALID_ARGUMENTS`,
`RATE_LIMITED`, `TIMEOUT`, `CONNECTION_FAILED`, `SERVER_ERROR`, `INVALID_RESPONSE`,
`CANCELLED` — a sanitized message and, where useful, a recovery (reconnect, retry after, fix
the arguments). The model receives the code and a next step; the user sees the same in the
connector's status.

## Code map

```
src/connectors/
  core/        types, errors, naming, registry, permissions, service contract, manager
  runtime/     dispatcher + agent tools, approvals broker, result envelope
  protocols/mcp/  schema conversion, discovery/classification, transport, client (official SDK)
  auth/        vault (core, worker, client), PKCE, API keys, OAuth popup
  net/         server URL policy
  storage/     IndexedDB repository and migration
  core/skills.ts   skills: validation, the fence, the prompt section
  ui/          connectors page, dialogs, approval and connect-request cards, skills panel/dialog
public/oauth/callback.html   OAuth redirect target
```

Adding a native (non-MCP) connector later means implementing `ConnectorClient` and registering
a `ConnectorDefinition` with `protocol: "native"`; the runtime, permissions and UI do not change.
