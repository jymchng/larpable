/**
 * Shared fixtures for the connector tests: a capability factory, a scripted client and an
 * in-memory vault that behaves like the real one from the outside (it never returns a secret).
 */

import type {
  CapabilityDefinition,
  ClientCallResult,
  ConnectionFetch,
  ConnectorClient,
  ConnectorConnection,
  ConnectorCredential,
  ConnectorDefinition,
  ConnectorVault,
  CredentialStatus,
} from "@/connectors/core/types";

export function capability(name: string, overrides: Partial<CapabilityDefinition> = {}): CapabilityDefinition {
  return {
    name,
    title: overrides.title ?? name.replace(/_/g, " "),
    description: overrides.description ?? `Does ${name}.`,
    permission: overrides.permission ?? "read",
    sensitive: overrides.sensitive ?? !["read", "search"].includes(overrides.permission ?? "read"),
    inputSchema: overrides.inputSchema ?? {
      type: "object",
      description: `${name} arguments`,
      properties: { query: { type: "string", description: "What to look for" } },
      required: [],
    },
    ...(overrides.defaultEnabled === undefined ? {} : { defaultEnabled: overrides.defaultEnabled }),
    ...(overrides.annotations === undefined ? {} : { annotations: overrides.annotations }),
  };
}

export interface ScriptedClient extends ConnectorClient {
  calls: { capability: string; args: Record<string, unknown> }[];
  closed: number;
}

export function scriptedClient(options: {
  capabilities?: CapabilityDefinition[];
  identify?: () => Promise<{ id: string; name: string }>;
  execute?: (capability: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<ClientCallResult>;
  fetch?: ConnectionFetch;
} = {}): ScriptedClient {
  const client: ScriptedClient = {
    calls: [],
    closed: 0,
    async identify() {
      return options.identify === undefined ? { id: "acct-1", name: "Test Account" } : await options.identify();
    },
    async discover() {
      return options.capabilities ?? [capability("search_files", { permission: "search" }), capability("send_message", { permission: "execute" })];
    },
    async execute(name, args, signal) {
      client.calls.push({ capability: name, args });
      if (options.execute !== undefined) return await options.execute(name, args, signal);
      if (options.fetch !== undefined) {
        const response = await options.fetch("https://mcp.example.test/mcp", { method: "POST", body: JSON.stringify({ name, args }) });
        return { content: await response.text() };
      }
      return { content: `ran ${name}` };
    },
    async close() {
      client.closed += 1;
    },
  };
  return client;
}

export interface FakeVault extends ConnectorVault {
  readonly secrets: Map<string, ConnectorCredential>;
  readonly revoked: string[];
  oauthGrants: number;
}

/** A vault whose `fetchFor` attaches the credential to the request, like the real one. */
export function fakeVault(fetchImpl: (url: string, init: RequestInit) => Promise<Response> = async () => new Response("ok")): FakeVault {
  const secrets = new Map<string, ConnectorCredential>();
  const revoked: string[] = [];
  const status = (id: string): CredentialStatus => {
    const credential = secrets.get(id);
    return credential === undefined
      ? { present: false, refreshable: false }
      : { present: true, kind: credential.kind, refreshable: credential.kind === "oauth" && credential.refreshToken !== undefined };
  };
  const vault: FakeVault = {
    secrets,
    revoked,
    oauthGrants: 0,
    async store(id, credential) {
      secrets.set(id, credential);
    },
    async status(id) {
      return status(id);
    },
    fetchFor(id) {
      return async (url, init = {}) => {
        const credential = secrets.get(id);
        const headers = new Headers(init.headers);
        if (credential?.kind === "api_key") headers.set(credential.header.name, `${credential.header.scheme ?? ""} ${credential.secret}`.trim());
        if (credential?.kind === "oauth") headers.set("Authorization", `Bearer ${credential.accessToken}`);
        return await fetchImpl(url, { ...init, headers });
      };
    },
    async refresh(id) {
      return status(id);
    },
    async revoke(id) {
      revoked.push(id);
      secrets.delete(id);
    },
    async delete(id) {
      secrets.delete(id);
    },
    async rename(from, to) {
      const credential = secrets.get(from);
      if (credential !== undefined) secrets.set(to, credential);
      secrets.delete(from);
    },
    async beginOAuth(input) {
      return { authorizationUrl: `https://auth.example.test/authorize?state=s-${input.connectionId}`, state: `s-${input.connectionId}` };
    },
    async completeOAuth(input) {
      const connectionId = input.state.replace(/^s-/, "");
      vault.oauthGrants += 1;
      secrets.set(connectionId, {
        kind: "oauth",
        accessToken: `oauth-access-token-${connectionId}`,
        tokenType: "Bearer",
        allowedOrigins: ["https://mcp.example.test"],
        clientId: "client",
      });
      return { connectionId };
    },
    abandonOAuth() {},
  };
  return vault;
}

export function connection(overrides: Partial<ConnectorConnection> & { id: string; connectorId: string }): ConnectorConnection {
  return {
    account: { id: "acct", name: "Account" },
    authentication: { type: "none" },
    status: "connected",
    connectedAt: 1,
    capabilities: [],
    ...overrides,
  };
}

export function definition(overrides: Partial<ConnectorDefinition> & { id: string; name: string }, client?: ConnectorClient): ConnectorDefinition {
  return {
    description: "",
    publisher: "Added by you",
    category: "Development",
    status: "available",
    authentication: { type: "none" },
    capabilities: [],
    protocol: "mcp",
    serverUrl: "https://mcp.example.test/mcp",
    addedAt: 1,
    custom: true,
    createClient: async () => client ?? scriptedClient(),
    ...overrides,
  };
}
