/**
 * A tiny typed event hub for workspace events (PRD 06 §4.3).
 *
 * Listeners run synchronously, in subscription order, on a snapshot of the listener set — so a
 * listener that unsubscribes itself (or another) mid-dispatch does not skip anyone. A listener
 * that throws is isolated: the others still hear the event, and the error is reported instead
 * of being swallowed or breaking the mutation that already succeeded.
 */

export interface EventHub<E> {
  emit(event: E): void;
  subscribe(listener: (event: E) => void): () => void;
  /** Number of current listeners (tests, diagnostics). */
  size(): number;
}

export function createEventHub<E>(onListenerError: (error: unknown) => void = defaultReport): EventHub<E> {
  const listeners = new Set<(event: E) => void>();
  return {
    emit(event) {
      for (const listener of [...listeners]) {
        if (!listeners.has(listener)) continue;
        try {
          listener(event);
        } catch (error) {
          onListenerError(error);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    size: () => listeners.size,
  };
}

function defaultReport(error: unknown): void {
  const report = (globalThis as { reportError?: (error: unknown) => void }).reportError;
  if (typeof report === "function") report(error);
  else console.error(error);
}
