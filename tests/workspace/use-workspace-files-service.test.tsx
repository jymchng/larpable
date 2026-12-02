// @vitest-environment jsdom
/**
 * `useWorkspaceFiles` mutations go through the workspace service: typed errors, events, the
 * version-checked save, and a re-list after each operation (or after an event from a shared
 * service used elsewhere).
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { FakeEnvironment } from "@/env/fake-environment";
import { useWorkspaceFiles, type WorkspaceFilesControl } from "@/ui/use-workspace-files";
import { createWorkspaceService } from "@/workspace/service";
import type { WorkspaceEvent, WorkspaceService } from "@/workspace/types";

import { readyEnvironment } from "./guest-emulator";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let control: WorkspaceFilesControl | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  control = null;
});

function Probe({ environment, service }: { environment: FakeEnvironment | null; service?: WorkspaceService | null }): null {
  control = useWorkspaceFiles({ environment, pollMs: 0, now: () => 1, ...(service === undefined ? {} : { service }) });
  return null;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(environment: FakeEnvironment | null, service?: WorkspaceService | null): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Probe environment={environment} {...(service === undefined ? {} : { service })} />);
    await flush();
  });
}

async function run<T>(action: () => Promise<T>): Promise<T> {
  let result: T;
  await act(async () => {
    result = await action();
    await flush();
  });
  return result!;
}

const paths = () => control!.entries.map((entry) => entry.path).sort();

describe("useWorkspaceFiles over the workspace service", () => {
  it("runs every mutation through the service and re-lists", async () => {
    const environment = await readyEnvironment({ tree: { "src/App.tsx": "app" } });
    await mount(environment);
    expect(control!.service).not.toBeNull();

    await run(() => control!.createFile("src/new.ts", "x"));
    await run(() => control!.createFile("src/empty.ts"));
    await run(() => control!.createDirectory("docs"));
    expect(await run(() => control!.renamePath("src/new.ts", "renamed.ts"))).toBe("src/renamed.ts");
    expect(await run(() => control!.duplicatePath("src/App.tsx"))).toBe("src/App copy.tsx");
    await run(() => control!.copyPath("src/App.tsx", "docs/App.tsx"));
    await run(() => control!.movePath("docs/App.tsx", "App.tsx"));
    await run(() => control!.uploadFiles("docs", [{ path: "a/b.txt", bytes: new Uint8Array([104]) }]));
    await run(() => control!.deletePath("src/empty.ts"));
    expect(paths()).toEqual(["App.tsx", "docs", "docs/a", "docs/a/b.txt", "src", "src/App copy.tsx", "src/App.tsx", "src/renamed.ts"]);
    expect((await control!.readDirectory("docs")).map((file) => file.path)).toEqual(["a/b.txt"]);
    expect(await control!.readText("docs/a/b.txt")).toBe("h");
  });

  it("saves against the loaded text and refuses after an external change", async () => {
    const environment = await readyEnvironment({ tree: { "a.ts": "one" } });
    await mount(environment);
    await run(() => control!.saveText("a.ts", "one", "two"));
    expect(await control!.readText("a.ts")).toBe("two");
    environment.workspace().writeFile("/a.ts", "agent");
    await act(async () => {
      await expect(control!.saveText("a.ts", "two", "mine")).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("changed outside the editor") });
    });
    expect(await control!.readText("a.ts")).toBe("agent");
  });

  it("rejects typed errors, and refuses everything without a machine", async () => {
    const environment = await readyEnvironment({ tree: { "a.ts": "one" } });
    await mount(environment);
    await act(async () => {
      await expect(control!.createFile("../escape.ts")).rejects.toMatchObject({ code: "INVALID_PATH" });
      await expect(control!.read("../escape.ts")).rejects.toMatchObject({ code: "INVALID_PATH" });
    });
    act(() => root!.unmount());
    await mount(null);
    expect(control!.service).toBeNull();
    await act(async () => {
      await expect(control!.createFile("a.ts")).rejects.toMatchObject({ code: "UNAVAILABLE" });
      await expect(control!.readDirectory("")).rejects.toMatchObject({ code: "UNAVAILABLE" });
      await expect(control!.read("a.ts")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    });
  });

  it("uses a shared service and re-lists on its ui/agent events, not observed ones", async () => {
    const environment = await readyEnvironment({ tree: { "a.ts": "one" } });
    const service = createWorkspaceService(environment);
    const events: WorkspaceEvent[] = [];
    service.subscribe((event) => events.push(event));
    await mount(environment, service);
    expect(control!.service).toBe(service);

    await run(() => service.createFile("b.ts"));
    expect(paths()).toEqual(["a.ts", "b.ts"]);

    environment.workspace().writeFile("/c.ts", "agent");
    await run(async () => service.noteAgentChange({ type: "file.created", path: "c.ts" }));
    expect(paths()).toEqual(["a.ts", "b.ts", "c.ts"]);

    environment.workspace().writeFile("/d.ts", "terminal");
    await run(() => service.reconcile());
    expect(paths()).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(events.at(-1)).toEqual({ type: "workspace.refreshed", origin: "observed" });
  });
});
