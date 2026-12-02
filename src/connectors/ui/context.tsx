/**
 * The React side of the connector service: one provider, three hooks.
 *
 * App creates exactly one `ConnectorService` and hands it to `ConnectorServiceProvider`; every
 * component below reads the same immutable snapshot through `useSyncExternalStore`, so a
 * connection made on the Connectors page is the same fact the composer's switch and the chat's
 * approval card render. Components never hold their own copy of service state.
 *
 * The provider also carries two pieces of *app* context the connector UI needs but should not
 * have to be prop-drilled through the shell: the current conversation's session id (for the
 * composer's per-session switches and the chat's approval cards) and the "open Connectors"
 * navigation verb (for "Manage connectors" and the agent's connect requests).
 */

import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

import type { ConnectorService, ConnectorsSnapshot } from "@/connectors/core/service";

/** Where "Open Connectors" should land: optionally a connector's details, optionally connecting. */
export interface OpenConnectorsTarget {
  connectorId?: string;
  /** Open the connection flow for `connectorId` straight away. */
  connect?: boolean;
}

interface ConnectorUiContextValue {
  service: ConnectorService;
  sessionId: string | null;
  openConnectors: ((target?: OpenConnectorsTarget) => void) | null;
}

const ConnectorUiContext = createContext<ConnectorUiContextValue | null>(null);

export interface ConnectorServiceProviderProps {
  service: ConnectorService;
  /** The conversation the composer and the chat are showing. */
  sessionId?: string | null;
  /** Navigate to the Connectors surface. */
  onOpenConnectors?: ((target?: OpenConnectorsTarget) => void) | null;
  children: ReactNode;
}

export function ConnectorServiceProvider({
  service,
  sessionId = null,
  onOpenConnectors = null,
  children,
}: ConnectorServiceProviderProps): ReactNode {
  const value = useMemo(
    () => ({ service, sessionId, openConnectors: onOpenConnectors }),
    [service, sessionId, onOpenConnectors],
  );
  return <ConnectorUiContext.Provider value={value}>{children}</ConnectorUiContext.Provider>;
}

/** The service, or null outside a provider (the landing composer in a test, a static render). */
export function useOptionalConnectorService(): ConnectorService | null {
  return useContext(ConnectorUiContext)?.service ?? null;
}

/** The service. Throws outside a provider: a connector screen without one is a wiring bug. */
export function useConnectorService(): ConnectorService {
  const service = useOptionalConnectorService();
  if (service === null) {
    throw new Error("useConnectorService must be used inside <ConnectorServiceProvider>.");
  }
  return service;
}

/** The session id and the navigation verb the provider was given. */
export function useConnectorUi(): {
  sessionId: string | null;
  openConnectors: ((target?: OpenConnectorsTarget) => void) | null;
} {
  const value = useContext(ConnectorUiContext);
  return { sessionId: value?.sessionId ?? null, openConnectors: value?.openConnectors ?? null };
}

const noopSubscribe = (): (() => void) => () => {};
const nullSnapshot = (): null => null;

/** The snapshot, or null outside a provider. Hooks must not be conditional, hence this shape. */
export function useOptionalConnectorsSnapshot(): ConnectorsSnapshot | null {
  const service = useOptionalConnectorService();
  const store = useMemo(
    () =>
      service === null
        ? { subscribe: noopSubscribe, get: nullSnapshot as () => ConnectorsSnapshot | null }
        : {
            subscribe: (listener: () => void) => service.subscribe(listener),
            get: (): ConnectorsSnapshot | null => service.getSnapshot(),
          },
    [service],
  );
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** The current snapshot. Re-renders whenever the service publishes a new one. */
export function useConnectorsSnapshot(): ConnectorsSnapshot {
  const service = useConnectorService();
  const store = useMemo(
    () => ({
      subscribe: (listener: () => void) => service.subscribe(listener),
      get: () => service.getSnapshot(),
    }),
    [service],
  );
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
