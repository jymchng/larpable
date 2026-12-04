// @vitest-environment jsdom
/**
 * Device uploads in the Composer are saved into the workspace's `uploads/` (sanitized, never
 * overwriting) and the message references that path; workspace attachments are never copied;
 * without a machine the file stays in memory as before. Also: Send / Queue keep the textarea
 * focused (no blur, so a phone's keyboard does not close and swallow the first tap).
 */

import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { describeLimitations, resolveSubmission } from "../../src/composer/context";
import { EMPTY_DRAFT, type ComposerDraft, type ComposerSubmission } from "../../src/composer/types";
import { UPLOAD_NAME_MAX, numberedName, sanitizeUploadName, saveUpload } from "../../src/composer/uploads";
import { Composer, type ComposerProps } from "../../src/ui/composer/composer";
import { WorkspaceIntentsContext, createWorkspaceIntents } from "../../src/workspace/intents";
import { createMemoryWorkspace } from "../workspace/memory-service";
import { all, byTestId, click, dragEvent, mount, press, settle, typeInto, unmount, waitFor } from "./helpers";

let latest: ComposerDraft = EMPTY_DRAFT;

function Harness({ initial = EMPTY_DRAFT, ...props }: Partial<ComposerProps> & { initial?: ComposerDraft }) {
  const [draft, setDraft] = useState(initial);
  latest = draft;
  return (
    <Composer
      projectKey="p1"
      onSubmit={() => undefined}
      {...props}
      draft={draft}
      onDraftChange={(next) => {
        latest = next;
        setDraft(next);
      }}
    />
  );
}

const input = () => byTestId<HTMLTextAreaElement>("composer-input");
const send = () => byTestId<HTMLButtonElement>("composer-send");
const drop = (files: File[]) => act(() => void byTestId("composer-dropzone").dispatchEvent(dragEvent("drop", { types: ["Files"], files })));
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

beforeEach(() => {
  localStorage.clear();
  latest = EMPTY_DRAFT;
});
afterEach(() => unmount());

describe("upload names", () => {
  it("sanitizes names: no separators, no leading dots, no control characters, bounded length", () => {
    expect(sanitizeUploadName("notes.txt")).toBe("notes.txt");
    expect(sanitizeUploadName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeUploadName("C:\\Users\\me\\report.pdf")).toBe("report.pdf");
    expect(sanitizeUploadName("..")).toBe("upload");
    expect(sanitizeUploadName("...")).toBe("upload");
    expect(sanitizeUploadName("")).toBe("upload");
    expect(sanitizeUploadName(".env")).toBe("env");
    expect(sanitizeUploadName("a\u0000b\nc?.txt")).toBe("a_b_c_.txt");
    const long = sanitizeUploadName(`${"x".repeat(400)}.png`);
    expect(long.length).toBeLessThanOrEqual(UPLOAD_NAME_MAX);
    expect(long.endsWith(".png")).toBe(true);
    const wide = sanitizeUploadName(`${"文".repeat(150)}.md`);
    expect(new TextEncoder().encode(wide).byteLength).toBeLessThanOrEqual(200);
    expect(wide.endsWith(".md")).toBe(true);
  });

  it("numbers clashes as name (n).ext", () => {
    expect(numberedName("a.txt", 0)).toBe("a.txt");
    expect(numberedName("a.txt", 1)).toBe("a (1).txt");
    expect(numberedName("archive.tar.gz", 2)).toBe("archive.tar (2).gz");
    expect(numberedName("Makefile", 3)).toBe("Makefile (3)");
  });

  it("saves into uploads/, creating it, and never overwrites", async () => {
    const service = createMemoryWorkspace({ "uploads/a.txt": "old" });
    const bytes = new TextEncoder().encode("new");
    expect(await saveUpload(service, "a.txt", bytes)).toBe("uploads/a (1).txt");
    expect(await saveUpload(service, "a.txt", bytes)).toBe("uploads/a (2).txt");
    expect(decode(service.files.get("uploads/a.txt"))).toBe("old");
    expect(await saveUpload(createMemoryWorkspace({}), "../x.md", bytes)).toBe("uploads/x.md");
  });
});

describe("Composer uploads", () => {
  it("saves a dropped device file to uploads/ and sends its path, not its bytes", async () => {
    const service = createMemoryWorkspace({ "uploads/notes.txt": "already here" });
    const sent: ComposerSubmission[] = [];
    mount(<Harness service={service} onSubmit={(submission) => void sent.push(submission)} />);
    drop([new File(["hello upload"], "notes.txt", { type: "text/plain" }), new File([new Uint8Array([0, 1, 2])], "../../evil.bin")]);
    // Wait for the upload rather than sleeping 20 ms: reading a File is asynchronous, so a fixed
    // sleep made this fail about one run in five (see `waitFor`'s comment in ./helpers).
    await waitFor(() => service.files.has("uploads/notes (1).txt"), { what: "the first upload" });
    await waitFor(() => service.files.has("uploads/evil.bin"), { what: "the second upload" });
    expect(decode(service.files.get("uploads/notes (1).txt"))).toBe("hello upload");
    expect(decode(service.files.get("uploads/notes.txt"))).toBe("already here");
    expect(service.files.has("uploads/evil.bin")).toBe(true);
    expect([...service.files.keys()].some((path) => !path.startsWith("uploads/"))).toBe(false);
    expect(latest.attachments.map((item) => [item.kind, item.path, item.source])).toEqual([
      ["workspace-file", "uploads/notes (1).txt", "upload"],
      ["workspace-file", "uploads/evil.bin", "upload"],
    ]);
    expect(all("composer-attachment")[0]!.dataset.kind).toBe("workspace-file");

    typeInto(input(), "read these");
    press(input(), "Enter", { ctrlKey: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.localFiles).toBeUndefined();
    const resolved = await resolveSubmission(service, sent[0]!);
    expect(resolved.prompt).toContain('path="uploads/notes (1).txt"');
    expect(resolved.prompt).toContain('source="upload"');
    expect(resolved.prompt).toContain("hello upload");
    expect(resolved.prompt).toContain("relative to /workspace");
    // A binary upload is a path the agent can open with its tools.
    const binary = resolved.items.find((item) => item.attachment.path === "uploads/evil.bin")!;
    expect(binary.status).toBe("binary");
    expect(binary.detail).toContain("the agent can open it with its tools");
  });

  it("saves pasted files the same way, and leaves pasted text alone", async () => {
    const service = createMemoryWorkspace({});
    mount(<Harness service={service} />);
    const paste = (files: File[], text = "") => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files, getData: (type: string) => (type === "text/plain" ? text : "") } });
      act(() => void input().dispatchEvent(event));
      return event;
    };
    expect(paste([], "just text").defaultPrevented).toBe(false);
    expect(paste([new File(["img"], "image.png", { type: "image/png" })], "caption").defaultPrevented).toBe(false);
    expect(latest.attachments).toEqual([]);
    expect(paste([new File(["img"], "image.png", { type: "image/png" })]).defaultPrevented).toBe(true);
    await waitFor(() => service.files.has("uploads/image.png"), { what: "the pasted image upload" });
    expect(service.files.has("uploads/image.png")).toBe(true);
    expect(latest.attachments[0]).toMatchObject({ kind: "workspace-file", path: "uploads/image.png", source: "upload" });
  });

  it("never copies workspace attachments into uploads/", async () => {
    const service = createMemoryWorkspace({ "src/App.tsx": "app" });
    const intents = createWorkspaceIntents();
    mount(
      <WorkspaceIntentsContext.Provider value={intents}>
        <Harness service={service} />
      </WorkspaceIntentsContext.Provider>,
    );
    act(() => intents.dispatch({ type: "attach", items: [{ path: "src/App.tsx", kind: "file" }] }));
    typeInto(input(), "look at @src/App.tsx");
    await waitFor(
      () => latest.attachments.some((each) => each.kind === "workspace-file" && each.path === "src/App.tsx"),
      { what: "the explorer attachment" },
    );
    expect(latest.attachments).toEqual([expect.objectContaining({ kind: "workspace-file", path: "src/App.tsx", source: "explorer" })]);
    expect([...service.files.keys()]).toEqual(["src/App.tsx"]);
    expect(service.directories.has("uploads")).toBe(false);
  });

  it("keeps the file in memory when the machine is down, and the limitation is stated as before", async () => {
    const service = createMemoryWorkspace({});
    service.setAvailable(false);
    const sent: ComposerSubmission[] = [];
    mount(<Harness service={service} onSubmit={(submission) => void sent.push(submission)} />);
    drop([new File([new Uint8Array([0, 159, 146, 150])], "photo.png", { type: "image/png" })]);
    await waitFor(() => latest.attachments.length > 0, { what: "the local-file attachment" });
    expect(latest.attachments[0]).toMatchObject({ kind: "local-file", name: "photo.png", source: "local" });
    expect(service.files.size).toBe(0);
    typeInto(input(), "what is this?");
    press(input(), "Enter", { ctrlKey: true });
    expect(sent[0]!.localFiles?.size).toBe(1);
    const resolved = await resolveSubmission(service, sent[0]!);
    expect(describeLimitations(resolved)).toBe("Not all attached context was included in full: photo.png (not text).");
  });

  it("falls back to memory with a note when the save fails", async () => {
    const service = createMemoryWorkspace({});
    vi.spyOn(service, "upload").mockRejectedValue(new Error("disk full"));
    mount(<Harness service={service} />);
    drop([new File(["x"], "a.txt")]);
    await waitFor(() => latest.attachments.length > 0, { what: "the fallback attachment" });
    await waitFor(() => byTestId("composer-error") !== null, { what: "the upload error" });
    expect(latest.attachments[0]).toMatchObject({ kind: "local-file", name: "a.txt" });
    expect(byTestId("composer-error").textContent).toContain("Not saved to uploads/: a.txt (disk full)");
  });
});

describe("Send and Queue keep the keyboard up", () => {
  const touch = (type: string, element: Element, x = 10, y = 10) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const point = [{ clientX: x, clientY: y, identifier: 0, target: element }];
    Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : point });
    Object.defineProperty(event, "changedTouches", { value: point });
    act(() => void element.dispatchEvent(event));
    return event;
  };

  it("does not take focus from the textarea on press, and one click sends", () => {
    const onSubmit = vi.fn();
    mount(<Harness onSubmit={onSubmit} />);
    typeInto(input(), "ship it");
    act(() => input().focus());
    const pointer = new Event("pointerdown", { bubbles: true, cancelable: true });
    act(() => void send().dispatchEvent(pointer));
    expect(pointer.defaultPrevented).toBe(true);
    const mouse = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => void send().dispatchEvent(mouse));
    expect(mouse.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input());
    click(send());
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledWith({ text: "ship it", attachments: [], mode: "agent" });
    expect(document.activeElement).toBe(input());
  });

  it("sends on a single tap (touchend), with no emulated click to send twice", () => {
    const onSubmit = vi.fn();
    mount(<Harness onSubmit={onSubmit} />);
    typeInto(input(), "one tap");
    act(() => input().focus());
    touch("touchstart", send());
    const end = touch("touchend", send());
    expect(end.defaultPrevented).toBe(true);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input());
    expect(latest.text).toBe("");
  });

  it("queues on a single tap while a run is active", () => {
    const onSubmit = vi.fn();
    mount(<Harness running onSubmit={onSubmit} />);
    typeInto(input(), "then this");
    act(() => input().focus());
    expect(send().getAttribute("aria-label")).toBe("Queue follow-up");
    touch("touchstart", send());
    touch("touchend", send());
    expect(onSubmit).toHaveBeenCalledWith({ text: "then this", attachments: [], mode: "agent" });
    expect(document.activeElement).toBe(input());
  });

  it("ignores a drag that starts on the button, and a tap on a disabled button", () => {
    const onSubmit = vi.fn();
    mount(<Harness onSubmit={onSubmit} />);
    touch("touchstart", send());
    expect(touch("touchend", send()).defaultPrevented).toBe(false);
    typeInto(input(), "scroll");
    touch("touchstart", send(), 10, 10);
    expect(touch("touchend", send(), 10, 80).defaultPrevented).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
