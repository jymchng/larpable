/**
 * The connector registry (PRD 05 §7.3): the single source of truth for which connector
 * definitions exist.
 *
 * Definitions are validated when registered, because a user-added connector's metadata is
 * untrusted input that ends up in the UI and, via tool descriptions, in front of the model.
 */

import { ConnectorError } from "./errors";
import type { CapabilityDefinition, ConnectorDefinition, ImplementationStatus } from "./types";
import { PERMISSION_CATEGORIES } from "./types";

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const STATUSES: readonly ImplementationStatus[] = ["available", "beta", "planned", "unavailable"];
export const MAX_NAME_LENGTH = 80;
export const MAX_DESCRIPTION_LENGTH = 500;
export const MAX_CATEGORY_LENGTH = 40;

export interface ConnectorRegistry {
  register(connector: ConnectorDefinition): void;
  /** Replace an existing definition (rename, re-categorize). Throws if it does not exist. */
  replace(connector: ConnectorDefinition): void;
  unregister(id: string): void;
  get(id: string): ConnectorDefinition | undefined;
  list(): ConnectorDefinition[];
  search(query: string): ConnectorDefinition[];
  /** Called after every change. */
  subscribe(listener: () => void): () => void;
}

/** Throw a ConnectorError describing the first problem with a definition, or return it. */
export function validateDefinition(connector: ConnectorDefinition): ConnectorDefinition {
  const fail = (reason: string): never => {
    throw new ConnectorError("INVALID_ARGUMENTS", `Invalid connector definition: ${reason}`);
  };
  if (!ID_PATTERN.test(connector.id)) fail(`id ${JSON.stringify(connector.id)} must match ${ID_PATTERN.source}`);
  if (typeof connector.name !== "string" || connector.name.trim().length === 0) fail("name is required");
  if (connector.name.length > MAX_NAME_LENGTH) fail(`name is longer than ${String(MAX_NAME_LENGTH)} characters`);
  if (typeof connector.description !== "string" || connector.description.length > MAX_DESCRIPTION_LENGTH) {
    fail(`description must be at most ${String(MAX_DESCRIPTION_LENGTH)} characters`);
  }
  if (typeof connector.category !== "string" || connector.category.trim().length === 0) fail("category is required");
  if (connector.category.length > MAX_CATEGORY_LENGTH) fail("category is too long");
  if (!STATUSES.includes(connector.status)) fail(`unknown status ${JSON.stringify(connector.status)}`);
  if (connector.protocol !== "mcp" && connector.protocol !== "native") fail("protocol must be mcp or native");
  if (connector.protocol === "mcp" && (connector.serverUrl === undefined || connector.serverUrl.length === 0)) {
    fail("an MCP connector needs a server URL");
  }
  if (typeof connector.createClient !== "function") fail("createClient is missing");
  const names = new Set<string>();
  for (const capability of connector.capabilities) {
    validateCapability(capability, fail);
    if (names.has(capability.name)) fail(`capability ${capability.name} is declared twice`);
    names.add(capability.name);
  }
  return connector;
}

function validateCapability(capability: CapabilityDefinition, fail: (reason: string) => never): void {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(capability.name)) fail(`capability name ${JSON.stringify(capability.name)} is invalid`);
  if (!PERMISSION_CATEGORIES.includes(capability.permission)) fail(`capability ${capability.name} has an unknown permission`);
  if (capability.inputSchema?.type !== "object") fail(`capability ${capability.name} input schema must be an object`);
}

export function createConnectorRegistry(initial: readonly ConnectorDefinition[] = []): ConnectorRegistry {
  const connectors = new Map<string, ConnectorDefinition>();
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const registry: ConnectorRegistry = {
    register(connector) {
      validateDefinition(connector);
      if (connectors.has(connector.id)) {
        throw new ConnectorError("INVALID_ARGUMENTS", `A connector with id ${JSON.stringify(connector.id)} is already registered.`);
      }
      connectors.set(connector.id, connector);
      notify();
    },
    replace(connector) {
      validateDefinition(connector);
      if (!connectors.has(connector.id)) {
        throw new ConnectorError("CAPABILITY_NOT_FOUND", `No connector with id ${JSON.stringify(connector.id)} is registered.`);
      }
      connectors.set(connector.id, connector);
      notify();
    },
    unregister(id) {
      if (connectors.delete(id)) notify();
    },
    get(id) {
      return connectors.get(id);
    },
    list() {
      return [...connectors.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
    search(query) {
      const terms = query.toLowerCase().split(/\s+/).filter((term) => term.length > 0);
      if (terms.length === 0) return registry.list();
      return registry.list().filter((connector) => {
        const haystack = [
          connector.name,
          connector.description,
          connector.category,
          connector.publisher,
          ...(connector.keywords ?? []),
          ...connector.capabilities.map((capability) => `${capability.name} ${capability.title}`),
        ]
          .join(" ")
          .toLowerCase();
        return terms.every((term) => haystack.includes(term));
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  for (const connector of initial) registry.register(connector);
  return registry;
}
