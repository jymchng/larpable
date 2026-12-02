/**
 * Install the port gateway on the page that owns the kernel: register the preview worker and
 * answer its `port-<n>` requests through `connect`.
 *
 * This is the one call the browser UI needs for "type `localhost:3000`": after it resolves,
 * pointing an iframe at `portRouteUrl(3000, "/")` renders the guest's server. It is separate from
 * `attachGuestServer` (`src/preview/attach.ts`), which serves *one* configured `app-*` session;
 * the gateway serves every approved port at once and needs no per-port setup.
 */

import type { GuestConnect } from "../env/guest-connect";
import {
  browserWorkerContainer,
  registerPreviewWorker,
  type PreviewWorkerContainer,
} from "../preview/client";
import type { CookieJar } from "./cookies";
import type { GuestHttpLimits } from "./http";
import { attachPortGateway, portRouteUrl, type GatewayMessageContainer, type PortGateway } from "./port-route";

export interface InstallPortGatewayOptions {
  /** `environment.guestConnect.bind(environment)` in the app. */
  connect: GuestConnect;
  /** Default: `navigator.serviceWorker`. Null means "no service worker in this browser". */
  container?: PreviewWorkerContainer | null;
  isPortAllowed?: (port: number) => boolean | Promise<boolean>;
  limits?: Partial<GuestHttpLimits>;
  jars?: Map<number, CookieJar>;
  onError?: (message: string, port: number) => void;
}

export type InstallPortGatewayResult =
  | { ok: true; gateway: PortGateway; urlFor(port: number, path?: string): string }
  | { ok: false; message: string };

export async function installPortGateway(options: InstallPortGatewayOptions): Promise<InstallPortGatewayResult> {
  const container = options.container === undefined ? browserWorkerContainer() : options.container;
  if (container === null) {
    return {
      ok: false,
      message:
        "This browser has no service worker, so workspace ports cannot be previewed: the frame's " +
        "requests would reach this app instead of the workspace.",
    };
  }
  // Listen before the worker can forward anything, so no request is broadcast to nobody.
  const gateway = attachPortGateway({
    // The same object as the registration's container: `Client.postMessage` fires there.
    container: container as unknown as GatewayMessageContainer,
    connect: options.connect,
    ...(options.isPortAllowed === undefined ? {} : { isPortAllowed: options.isPortAllowed }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.jars === undefined ? {} : { jars: options.jars }),
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  try {
    await registerPreviewWorker({ container });
  } catch (error) {
    gateway.dispose();
    return {
      ok: false,
      message: `The preview worker could not be registered, so workspace ports cannot be previewed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  return { ok: true, gateway, urlFor: (port, path = "/") => portRouteUrl(port, path) };
}
