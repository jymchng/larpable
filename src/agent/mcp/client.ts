import type { McpWorkerRequest, McpWorkerResponse } from "./protocol";
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup?: () => void };

/** Main-thread facade; network requests are exclusively performed by the dedicated worker.
 * Endpoint CORS/auth policy is controlled by the remote server/browser. */
export class McpClient {
  private worker?: Worker;
  private connected = false;
  private sequence = 0;
  private pending = new Map<string, Pending>();
  private connectPromise?: Promise<void>;
  private connectUrl?: string;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private rejectConnect?: (error: Error) => void;
  private generation = 0;
  constructor(private readonly createWorker: () => Worker = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })) {}

  connect(url: string, headers?: Record<string, string>): Promise<void> {
    if (this.connected) return this.connectUrl === url ? Promise.resolve() : Promise.reject(new Error("MCP client is already connected to a different URL"));
    if (this.connectPromise) return this.connectUrl === url ? this.connectPromise : Promise.reject(new Error("MCP connection to a different URL is already in progress"));
    const worker = this.createWorker(); this.worker = worker; this.connectUrl = url;
    const generation = ++this.generation;
    this.connectPromise = new Promise((resolve, reject) => {
      const fail = (error: Error) => {
        if (this.generation !== generation) return;
        ++this.generation;
        clearTimeout(this.connectTimer);
        this.connectTimer = undefined;
        this.connectPromise = undefined;
        this.connected = false;
        this.connectUrl = undefined;
        const rejectConnect = this.rejectConnect;
        this.rejectConnect = undefined;
        worker.terminate();
        if (this.worker === worker) this.worker = undefined;
        if (rejectConnect) rejectConnect(error);
        for (const id of [...this.pending.keys()]) this.finish(id, undefined, error);
      };
      this.rejectConnect = reject;
      this.connectTimer = setTimeout(() => fail(new Error("MCP connection timed out")), 15000);
      worker.onmessage = (event: MessageEvent<McpWorkerResponse>) => {
        if (this.generation !== generation) return;
        const message = event.data;
        if (message.type === "connected") { clearTimeout(this.connectTimer); this.connectTimer = undefined; this.connected = true; this.connectPromise = undefined; this.rejectConnect = undefined; resolve(); }
        else if (message.type === "error" && !this.connected) fail(new Error(message.message));
        else this.onMessage(message);
      };
      worker.onerror = () => fail(new Error("MCP worker failed"));
      worker.postMessage({ type: "connect", url, headers } satisfies McpWorkerRequest);
    });
    return this.connectPromise;
  }

  list(signal?: AbortSignal): Promise<unknown> { return this.request({ type: "list" }, signal); }
  call(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> { return this.request({ type: "call", name, arguments: args }, signal); }
  private request(command: { type: "list" } | { type: "call"; name: string; arguments: Record<string, unknown> }, signal?: AbortSignal): Promise<unknown> {
    if (!this.connected || !this.worker) return Promise.reject(new Error("MCP client is not connected"));
    if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    const requestId = String(++this.sequence); const worker = this.worker;
    return new Promise((resolve, reject) => {
      const cancel = () => { worker.postMessage({ type: "cancel", requestId } satisfies McpWorkerRequest); this.finish(requestId, undefined, new DOMException("Aborted", "AbortError")); };
      this.pending.set(requestId, { resolve, reject, cleanup: () => signal?.removeEventListener("abort", cancel) });
      signal?.addEventListener("abort", cancel, { once: true });
      worker.postMessage({ ...command, requestId } as McpWorkerRequest);
    });
  }
  private finish(id: string, value?: unknown, error?: Error): void {
    const pending = this.pending.get(id); if (!pending) return;
    this.pending.delete(id); pending.cleanup?.(); error ? pending.reject(error) : pending.resolve(value);
  }
  private onMessage(message: McpWorkerResponse): void {
    if (message.type === "result") this.finish(message.requestId, message.result);
    else if (message.type === "error" && message.requestId) this.finish(message.requestId, undefined, new Error(message.message));
  }
  cancel(requestId: string): void {
    const worker = this.worker; if (!worker || !this.pending.has(requestId)) return;
    worker.postMessage({ type: "cancel", requestId } satisfies McpWorkerRequest);
    this.finish(requestId, undefined, new DOMException("Aborted", "AbortError"));
  }
  disconnect(): void {
    ++this.generation; clearTimeout(this.connectTimer); this.connectTimer = undefined;
    const rejectConnect = this.rejectConnect; this.rejectConnect = undefined;
    const worker = this.worker; this.worker = undefined; this.connected = false; this.connectUrl = undefined; this.connectPromise = undefined;
    rejectConnect?.(new Error("MCP client disconnected"));
    worker?.postMessage({ type: "disconnect" }); worker?.terminate();
    for (const id of [...this.pending.keys()]) this.finish(id, undefined, new Error("MCP client disconnected"));
  }
}
