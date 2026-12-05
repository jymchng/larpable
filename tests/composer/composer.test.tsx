// @vitest-environment jsdom
/**
 * The shared Composer, driven in jsdom: submission and its keyboard, disabled and running
 * states, error recovery, the queue, attachments (picker, intents, drag payloads, OS drops),
 * `@` mentions, `/` commands, history, modes and the context inspector.
 */

import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_DRAFT, type ComposerDraft, type ComposerSubmission, type QueuedMessage } from "../../src/composer/types";
import { Composer, type ComposerProps } from "../../src/ui/composer/composer";
import { WORKSPACE_DRAG_MIME, WorkspaceIntentsContext, createWorkspaceIntents, type WorkspaceIntent } from "../../src/workspace/intents";
import { createMemoryWorkspace } from "../workspace/memory-service";
import { all, byTestId, click, dragEvent, mount, press, q, settle, typeInto, unmount } from "./helpers";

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

beforeEach(() => {
  localStorage.clear();
  latest = EMPTY_DRAFT;
});
afterEach(() => unmount());

describe("submission", () => {
  it("sends on Ctrl+Enter and Cmd+Enter, never on Enter or Shift+Enter, and clears after the handoff", () => {
    const sent: ComposerSubmission[] = [];
    mount(<Harness onSubmit={(submission) => void sent.push(submission)} />);
    typeInto(input(), "  build a blog  ");
    expect(press(input(), "Enter").defaultPrevented).toBe(false);
    expect(press(input(), "Enter", { shiftKey: true }).defaultPrevented).toBe(false);
    expect(sent).toHaveLength(0);
    expect(press(input(), "Enter", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(sent).toEqual([{ text: "build a blog", attachments: [], mode: "agent" }]);
    expect(input().value).toBe("");
    typeInto(input(), "second");
    press(input(), "Enter", { metaKey: true });
    expect(sent.map((item) => item.text)).toEqual(["build a blog", "second"]);
  });

  it("sends from the button and refuses an empty draft", () => {
    const onSubmit = vi.fn();
    mount(<Harness onSubmit={onSubmit} />);
    expect(send().disabled).toBe(true);
    press(input(), "Enter", { ctrlKey: true });
    typeInto(input(), "   ");
    press(input(), "Enter", { ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    typeInto(input(), "go");
    click(send());
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("ignores Enter while an IME is composing", () => {
    const onSubmit = vi.fn();
    mount(<Harness onSubmit={onSubmit} />);
    typeInto(input(), "x");
    press(input(), "Enter", { ctrlKey: true, keyCode: 229 } as KeyboardEventInit);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the box writable but gates sending while disabled, stating the reason", () => {
    const onSubmit = vi.fn();
    mount(<Harness onSubmit={onSubmit} disabledReason="The machine is not ready." />);
    typeInto(input(), "a portfolio");
    expect(input().disabled).toBe(false);
    expect(send().disabled).toBe(true);
    expect(send().title).toBe("The machine is not ready.");
    press(input(), "Enter", { ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(latest.text).toBe("a portfolio");
  });

  it("replaces Send with Stop while running and queues follow-ups through the host", () => {
    const onStop = vi.fn();
    const onSubmit = vi.fn();
    mount(<Harness running onStop={onStop} onSubmit={onSubmit} />);
    click(byTestId("composer-stop"));
    expect(onStop).toHaveBeenCalledOnce();
    typeInto(input(), "then add a footer");
    expect(send().getAttribute("aria-label")).toBe("Queue follow-up");
    expect(send().disabled).toBe(false);
    press(input(), "Enter", { ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledWith({ text: "then add a footer", attachments: [], mode: "agent" });
  });

  it("refuses submissions during a run when the host cannot queue", () => {
    const onSubmit = vi.fn();
    mount(<Harness running canQueue={false} onSubmit={onSubmit} />);
    typeInto(input(), "wait");
    expect(send().disabled).toBe(true);
    press(input(), "Enter", { ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("error recovery", () => {
  it("keeps the draft when the host returns false", () => {
    mount(<Harness onSubmit={() => false} />);
    typeInto(input(), "keep me");
    press(input(), "Enter", { ctrlKey: true });
    expect(input().value).toBe("keep me");
    expect(byTestId("composer-error").textContent).toContain("Your draft is kept");
    click(byTestId("composer-error").querySelector("button")!);
    expect(q('[data-testid="composer-error"]')).toBeNull();
  });

  it("keeps the draft when the host throws, and when its promise rejects or resolves false", async () => {
    let mode: "throw" | "reject" | "false" | "ok" = "throw";
    mount(
      <Harness
        onSubmit={() => {
          if (mode === "throw") throw new Error("no provider");
          if (mode === "reject") return Promise.reject(new Error("network down"));
          if (mode === "false") return Promise.resolve(false);
          return Promise.resolve();
        }}
      />,
    );
    typeInto(input(), "important");
    press(input(), "Enter", { ctrlKey: true });
    expect(byTestId("composer-error").textContent).toContain("no provider");
    mode = "reject";
    press(input(), "Enter", { ctrlKey: true });
    await settle(10);
    expect(byTestId("composer-error").textContent).toContain("network down");
    expect(input().value).toBe("important");
    mode = "false";
    press(input(), "Enter", { ctrlKey: true });
    await settle(10);
    expect(byTestId("composer-error").textContent).toContain("Not sent");
    mode = "ok";
    press(input(), "Enter", { ctrlKey: true });
    await settle(10);
    expect(input().value).toBe("");
    expect(q('[data-testid="composer-error"]')).toBeNull();
  });

  it("does not clear words typed while an async handoff was pending, and blocks double submits", async () => {
    let resolve: () => void = () => undefined;
    const onSubmit = vi.fn(() => new Promise<void>((done) => (resolve = done)));
    mount(<Harness onSubmit={onSubmit} />);
    typeInto(input(), "first");
    press(input(), "Enter", { ctrlKey: true });
    press(input(), "Enter", { ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledOnce();
    typeInto(input(), "first and more");
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    await settle(5);
    expect(input().value).toBe("first and more");
  });
});

describe("the queue", () => {
  const queue: QueuedMessage[] = [
    { id: "a", status: "running", createdAt: 1, submission: { text: "running one", attachments: [], mode: "agent" } },
    { id: "b", status: "queued", createdAt: 2, submission: { text: "second", attachments: [], mode: "plan" } },
    {
      id: "c",
      status: "queued",
      createdAt: 3,
      submission: { text: "third", attachments: [{ id: "ws:x", kind: "workspace-file", name: "x", path: "x" }], mode: "agent" },
    },
  ];

  it("renders statuses and wires reorder, remove and edit", () => {
    const onMove = vi.fn();
    const onRemove = vi.fn();
    const onEdit = vi.fn();
    mount(<Harness running queue={queue} onMoveQueued={onMove} onRemoveQueued={onRemove} onEditQueued={onEdit} />);
    const items = all("composer-queue-item");
    expect(items.map((item) => item.dataset.status)).toEqual(["running", "queued", "queued"]);
    // The "Queue · N waiting" heading was removed on request: the rows show their own state, so the
    // count was a second, redundant rendering of it. Asserted as an absence so it cannot come back
    // without someone editing this line deliberately.
    expect(byTestId("composer-queue").textContent).not.toContain("waiting");
    expect(byTestId("composer-queue").textContent).not.toContain("Queue ·");
    expect(items[0]!.querySelector('[data-testid="composer-queue-remove"]')).toBeNull();
    expect(items[2]!.textContent).toContain("1 attached");
    expect(items[1]!.textContent).toContain("plan");
    click(items[2]!.querySelector('[data-testid="composer-queue-up"]')!);
    expect(onMove).toHaveBeenCalledWith("c", -1);
    expect((items[2]!.querySelector('[data-testid="composer-queue-down"]') as HTMLButtonElement).disabled).toBe(true);
    click(items[1]!.querySelector('[data-testid="composer-queue-down"]')!);
    expect(onMove).toHaveBeenCalledWith("b", 1);
    click(items[1]!.querySelector('[data-testid="composer-queue-remove"]')!);
    expect(onRemove).toHaveBeenCalledWith("b");
    click(items[1]!.querySelector('[data-testid="composer-queue-edit-button"]')!);
    typeInto(byTestId<HTMLTextAreaElement>("composer-queue-edit"), "second, edited");
    click(byTestId("composer-queue-save"));
    expect(onEdit).toHaveBeenCalledWith("b", { text: "second, edited", attachments: [], mode: "plan" });
    expect(byTestId("composer-queue").textContent).not.toContain("Sent one at a time");
  });

  it("shows one trash icon per row and none above the list", () => {
    // User request: there were two trash icons under "Queued messages" — a "Clear queue" button
    // alone above the rows, and the per-row remove next to Edit/Up/Down. The lone one read as a
    // duplicate, so it is gone; what must remain is exactly one trash per removable row, in the row's
    // own control group. Asserted as an absence *and* a count: either alone would pass with the
    // duplicate present.
    mount(<Harness running queue={queue} onRemoveQueued={vi.fn()} onEditQueued={vi.fn()} onMoveQueued={vi.fn()} />);
    expect(q('[data-testid="composer-queue-clear"]')).toBeNull();
    // Every trash in the queue region now sits inside a row that also has Edit/Up/Down.
    const trashes = Array.from(document.querySelectorAll('[data-testid="composer-queue"] svg.lucide-trash-2'));
    expect(trashes).toHaveLength(2);
    for (const trash of trashes) {
      const row = trash.closest('[data-testid="composer-queue-item"]');
      expect(row).not.toBeNull();
      expect(row!.querySelector('[data-testid="composer-queue-edit-button"]')).not.toBeNull();
      expect(row!.querySelector('[data-testid="composer-queue-up"]')).not.toBeNull();
      expect(row!.querySelector('[data-testid="composer-queue-down"]')).not.toBeNull();
    }
  });

  it("cancels an edit with Escape or Cancel and saves with Ctrl+Enter", () => {
    const onEdit = vi.fn();
    mount(<Harness queue={queue} onEditQueued={onEdit} />);
    const edit = () => all("composer-queue-item")[1]!.querySelector('[data-testid="composer-queue-edit-button"]')!;
    click(edit());
    press(byTestId("composer-queue-edit"), "Escape");
    expect(q('[data-testid="composer-queue-edit"]')).toBeNull();
    click(edit());
    click(byTestId("composer-queue-cancel"));
    expect(q('[data-testid="composer-queue-edit"]')).toBeNull();
    click(edit());
    typeInto(byTestId<HTMLTextAreaElement>("composer-queue-edit"), "via keyboard");
    press(byTestId("composer-queue-edit"), "Enter", { ctrlKey: true });
    expect(onEdit).toHaveBeenCalledWith("b", expect.objectContaining({ text: "via keyboard" }));
  });
});

describe("attachments", () => {
  it("adds chips from Explorer intents, opens them in the Explorer, removes them, and focuses on request", () => {
    const intents = createWorkspaceIntents();
    const seen: WorkspaceIntent[] = [];
    intents.subscribe((intent) => void seen.push(intent));
    mount(
      <WorkspaceIntentsContext.Provider value={intents}>
        <Harness />
      </WorkspaceIntentsContext.Provider>,
    );
    act(() =>
      intents.dispatch({ type: "attach", items: [{ path: "src/App.tsx", kind: "file" }, { path: "src/components", kind: "directory" }, { path: "src/App.tsx", kind: "file" }] }),
    );
    const chips = all("composer-attachment");
    expect(chips.map((chip) => chip.dataset.path)).toEqual(["src/App.tsx", "src/components"]);
    expect(chips[0]!.textContent).toContain("TSX");
    expect(chips[1]!.textContent).toContain("Folder");
    expect(latest.attachments[0]).toMatchObject({ kind: "workspace-file", path: "src/App.tsx", source: "explorer" });
    click(chips[0]!.querySelector('[data-testid="composer-attachment-open"]')!);
    click(chips[1]!.querySelector('[data-testid="composer-attachment-open"]')!);
    expect(seen).toContainEqual({ type: "openFile", path: "src/App.tsx" });
    expect(seen).toContainEqual({ type: "revealDirectory", path: "src/components" });
    // The chips show what is attached; the inspector's control is an icon with the counts in its name.
    expect(byTestId("composer-context-summary").textContent).toBe("");
    expect(byTestId("composer-context-summary").getAttribute("aria-label")).toBe("Inspect the attached context (1 file · 1 folder)");
    expect(byTestId("composer").textContent).not.toContain("Context ·");
    click(chips[0]!.querySelector('[data-testid="composer-attachment-remove"]')!);
    expect(latest.attachments.map((item) => item.path)).toEqual(["src/components"]);
    act(() => intents.dispatch({ type: "focusComposer" }));
    expect(document.activeElement).toBe(input());
  });

  it("does not listen to intents when told not to (the landing hero)", () => {
    const intents = createWorkspaceIntents();
    mount(
      <WorkspaceIntentsContext.Provider value={intents}>
        <Harness variant="hero" />
      </WorkspaceIntentsContext.Provider>,
    );
    act(() => intents.dispatch({ type: "attach", items: [{ path: "a.ts", kind: "file" }] }));
    expect(latest.attachments).toEqual([]);
  });

  it("accepts an Explorer drag payload with visible drop styling", () => {
    mount(<Harness />);
    const zone = byTestId("composer-dropzone");
    const over = dragEvent("dragover", { types: [WORKSPACE_DRAG_MIME] });
    act(() => void zone.dispatchEvent(over));
    expect(over.defaultPrevented).toBe(true);
    expect(zone.dataset.dragActive).toBe("true");
    act(() => void zone.dispatchEvent(dragEvent("dragleave", { types: [WORKSPACE_DRAG_MIME] })));
    expect(zone.dataset.dragActive).toBe("false");
    act(() => void zone.dispatchEvent(dragEvent("dragover", { types: ["text/plain"] })));
    expect(zone.dataset.dragActive).toBe("false");
    const payload = JSON.stringify([{ path: "src/lib", kind: "directory" }, { path: "README.md", kind: "file" }, { bogus: true }]);
    act(() => void zone.dispatchEvent(dragEvent("drop", { types: [WORKSPACE_DRAG_MIME], payload: { [WORKSPACE_DRAG_MIME]: payload } })));
    expect(latest.attachments.map((item) => [item.kind, item.path, item.source])).toEqual([
      ["workspace-directory", "src/lib", "drop"],
      ["workspace-file", "README.md", "drop"],
    ]);
    act(() => void zone.dispatchEvent(dragEvent("drop", { types: ["text/plain"] })));
    expect(latest.attachments).toHaveLength(2);
  });

  it("turns an OS file drop into a local attachment whose bytes ride along with the submission", async () => {
    const sent: ComposerSubmission[] = [];
    mount(<Harness onSubmit={(submission) => void sent.push(submission)} />);
    const file = new File(["hello local"], "notes.txt", { type: "text/plain" });
    const big = new File(["x"], "huge.bin");
    Object.defineProperty(big, "size", { value: 6 * 1024 * 1024 });
    act(() => void byTestId("composer-dropzone").dispatchEvent(dragEvent("drop", { types: ["Files"], files: [file, big] })));
    await settle(20);
    expect(latest.attachments).toHaveLength(1);
    expect(latest.attachments[0]).toMatchObject({ kind: "local-file", name: "notes.txt", source: "local", mimeType: "text/plain" });
    expect(byTestId("composer-error").textContent).toContain("huge.bin");
    expect(all("composer-attachment")[0]!.dataset.kind).toBe("local-file");
    expect(q('[data-testid="composer-attachment-open"]')).toBeNull();
    typeInto(input(), "summarize this");
    press(input(), "Enter", { ctrlKey: true });
    const id = sent[0]!.attachments[0]!.id;
    expect(new TextDecoder().decode(sent[0]!.localFiles!.get(id))).toBe("hello local");
    expect(latest.attachments).toEqual([]);
  });

  it("attaches files and folders from the picker, browsing and searching the workspace", async () => {
    const service = createMemoryWorkspace({ "src/App.tsx": "app", "src/lib/util.ts": "u", "README.md": "# hi" });
    mount(<Harness service={service} />);
    click(byTestId("composer-attach"));
    await settle(20);
    const rows = () => all("composer-attach-row").map((row) => row.dataset.path);
    expect(rows()).toEqual(["src", "README.md"]);
    click(all("composer-attach-row")[1]!.querySelector('[data-testid="composer-attach-add"]')!);
    expect(latest.attachments.map((item) => item.path)).toEqual(["README.md"]);
    expect((all("composer-attach-row")[1]!.querySelector("button") as HTMLButtonElement).disabled).toBe(true);
    click(all("composer-attach-row")[0]!.querySelector('[data-testid="composer-attach-open-folder"]')!);
    await settle(20);
    expect(rows()).toEqual(["src/lib", "src/App.tsx"]);
    click(all("composer-attach-row")[0]!.querySelector('[data-testid="composer-attach-add-folder"]')!);
    expect(latest.attachments.map((item) => [item.kind, item.path])).toContainEqual(["workspace-directory", "src/lib"]);
    click(all("composer-attach-crumb")[0]!);
    await settle(20);
    expect(rows()).toEqual(["src", "README.md"]);
    typeInto(byTestId<HTMLInputElement>("composer-attach-search"), "util");
    await settle();
    expect(rows()).toEqual(["src/lib/util.ts"]);
    typeInto(byTestId<HTMLInputElement>("composer-attach-search"), "nothing-here");
    await settle();
    expect(byTestId("composer-attach-picker").textContent).toContain("No matching files.");
  });

  it("says the workspace is unavailable in the picker but still offers local files", async () => {
    mount(<Harness service={null} />);
    click(byTestId("composer-attach"));
    await settle(20);
    expect(byTestId("composer-attach-unavailable").textContent).toContain("not available");
    const fileInput = byTestId<HTMLInputElement>("composer-local-file-input");
    const file = new File(["abc"], "a.txt", { type: "text/plain" });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    act(() => void fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    await settle(20);
    expect(latest.attachments.map((item) => item.name)).toEqual(["a.txt"]);
  });

  it("clears the whole draft explicitly", () => {
    mount(<Harness initial={{ text: "x", attachments: [{ id: "ws:a", kind: "workspace-file", name: "a", path: "a" }], mode: "plan" }} />);
    click(byTestId("composer-clear-draft"));
    expect(latest).toEqual({ text: "", attachments: [], mode: "plan" });
    expect(q('[data-testid="composer-clear-draft"]')).toBeNull();
  });
});

describe("@ mentions", () => {
  const tree = { "src/App.tsx": "app", "src/app.css": "css", "src/components/Header.tsx": "h", "docs/guide.md": "g" };

  it("debounces the search, ranks fuzzily, and inserts the selected path with the keyboard", async () => {
    const service = createMemoryWorkspace(tree);
    const search = vi.spyOn(service, "search");
    mount(<Harness service={service} />);
    typeInto(input(), "fix @H");
    typeInto(input(), "fix @He");
    typeInto(input(), "fix @Head");
    expect(byTestId("composer-mentions").textContent).toContain("Searching files");
    expect(search).not.toHaveBeenCalled();
    await settle();
    expect(search).toHaveBeenCalledOnce();
    expect(search.mock.calls[0]![0]).toBe("Head");
    expect(input().getAttribute("aria-activedescendant")).toMatch(/option-0$/);
    const enter = press(input(), "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(latest.text).toBe("fix @src/components/Header.tsx ");
    expect(q('[data-testid="composer-mentions"]')).toBeNull();
  });

  it("moves with the arrows, dismisses with Escape (keys owned by the popover), and offers recent files", async () => {
    const service = createMemoryWorkspace(tree);
    mount(<Harness service={service} />);
    typeInto(input(), "@app");
    await settle();
    const options = () => Array.from(document.querySelectorAll('[data-testid="composer-mentions"] [role="option"]'));
    expect(options().length).toBe(2);
    press(input(), "ArrowDown");
    expect(options()[1]!.getAttribute("aria-selected")).toBe("true");
    press(input(), "ArrowUp");
    expect(options()[0]!.getAttribute("aria-selected")).toBe("true");
    const escape = press(input(), "Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(q('[data-testid="composer-mentions"]')).toBeNull();
    // Picking by click records a recent file, listed first for a bare "@".
    typeInto(input(), "");
    typeInto(input(), "@guide");
    await settle();
    act(() => (document.querySelector('[data-testid="composer-mentions"] [role="option"] button') as HTMLButtonElement).click());
    expect(latest.text).toBe("@docs/guide.md ");
    typeInto(input(), "@docs/guide.md and @");
    await settle();
    expect(options()[0]!.textContent).toContain("docs/guide.md");
    expect(options()[0]!.textContent).toContain("Recent");
  });

  it("offers the preview as @browser, and does not record it as a recent path", async () => {
    // The preview is not a file, so the workspace search never returns it — without this the user
    // has no way to discover the keyword exists (PRD 07 §9.3).
    const service = createMemoryWorkspace(tree);
    mount(<Harness service={service} />);
    typeInto(input(), "what is wrong with @brow");
    await settle();
    const options = () => Array.from(document.querySelectorAll('[data-testid="composer-mentions"] [role="option"]'));
    expect(options()[0]!.textContent).toContain("browser");
    expect(options()[0]!.textContent).toContain("Preview");
    press(input(), "Enter");
    expect(latest.text).toBe("what is wrong with @browser ");

    // A keyword is not a path: the preview entry must carry no "Recent" badge and must not be
    // listed ahead of real files.
    typeInto(input(), "@");
    await settle();
    // If the keyword had been recorded as a recent path, it would come back from `recent` and be
    // ranked and badged exactly like a real file. It must be the *offered* entry: last, and
    // described as the preview rather than as a recent file.
    const labels = options().map((option) => option.textContent ?? "");
    const previewIndex = labels.findIndex((label) => label.includes("browser"));
    expect(previewIndex).toBeGreaterThan(0);
    expect(labels[previewIndex]).toContain("the page open in the preview");
    expect(labels[previewIndex]).not.toContain("Recent");
    expect(labels.filter((label) => label.includes("browser"))).toHaveLength(1);
  });

  it("does not offer the preview once the query is clearly a file", async () => {
    // `@guide` must stay a file search; a preview entry above it would push the match down for no reason.
    const service = createMemoryWorkspace(tree);
    mount(<Harness service={service} />);
    typeInto(input(), "@guide");
    await settle();
    const labels = Array.from(document.querySelectorAll('[data-testid="composer-mentions"] [role="option"]')).map((option) => option.textContent ?? "");
    expect(labels.some((label) => label.includes("browser"))).toBe(false);
    expect(labels[0]).toContain("guide.md");
  });

  it("navigates into directories with Tab and can mention the folder itself", async () => {
    const service = createMemoryWorkspace(tree);
    mount(<Harness service={service} />);
    typeInto(input(), "@");
    await settle();
    const labels = () => Array.from(document.querySelectorAll('[data-testid="composer-mentions"] [role="option"]')).map((option) => option.textContent ?? "");
    expect(labels()[0]).toContain("docs/");
    press(input(), "ArrowDown");
    press(input(), "Tab");
    expect(latest.text).toBe("@src/");
    await settle();
    expect(labels()[0]).toContain("mention this folder");
    expect(labels().some((label) => label.includes("src/components/"))).toBe(true);
    press(input(), "ArrowDown");
    press(input(), "ArrowRight");
    expect(latest.text).toBe("@src/components/");
    await settle();
    press(input(), "Enter");
    expect(latest.text).toBe("@src/components/ ");
    expect(byTestId("composer-context-summary").getAttribute("aria-label")).toBe("Inspect the attached context (1 folder)");
  });

  it("shows an unavailable state without a workspace and never treats emails as mentions", async () => {
    mount(<Harness service={null} />);
    typeInto(input(), "mail me@example.com");
    expect(q('[data-testid="composer-mentions"]')).toBeNull();
    typeInto(input(), "see @App");
    await settle();
    expect(byTestId("composer-mentions-unavailable").textContent).toContain("not available");
  });
});

describe("/ commands", () => {
  it("lists only commands the host can run, and runs actions without submitting", () => {
    const build = vi.fn();
    const clearConversation = vi.fn();
    const onSubmit = vi.fn();
    mount(<Harness host={{ build, clearConversation }} onSubmit={onSubmit} />);
    typeInto(input(), "/");
    const names = () => Array.from(document.querySelectorAll('[data-testid="composer-commands"] [role="option"]')).map((option) => option.textContent?.split(" ")[0]);
    expect(names()).toContain("/build");
    expect(names()).toContain("/clear");
    expect(names()).not.toContain("/terminal");
    expect(names()).not.toContain("/files");
    typeInto(input(), "/bu");
    expect(names()[0]).toBe("/build");
    press(input(), "Enter");
    expect(build).toHaveBeenCalledOnce();
    expect(latest.text).toBe("");
    typeInto(input(), "/clear");
    press(input(), "Enter", { ctrlKey: true });
    expect(clearConversation).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
    typeInto(input(), "/nothing");
    expect(byTestId("composer-commands").textContent).toContain("No matching commands");
  });

  it("switches the real mode with /plan and submits task commands with their template and mode", () => {
    const sent: ComposerSubmission[] = [];
    mount(<Harness onSubmit={(submission) => void sent.push(submission)} />);
    typeInto(input(), "/pla");
    press(input(), "Enter");
    expect(latest).toMatchObject({ text: "", mode: "plan" });
    expect(byTestId("composer-mode").dataset.mode).toBe("plan");
    typeInto(input(), "/fix the nav overlaps the hero");
    press(input(), "Enter", { ctrlKey: true });
    expect(sent[0]!.mode).toBe("agent");
    expect(sent[0]!.text).toContain("Investigate and fix this issue: the nav overlaps the hero.");
    expect(latest).toMatchObject({ text: "", mode: "plan" });
    typeInto(input(), "/rev");
    press(input(), "Enter");
    expect(latest.text).toBe("/review ");
    press(input(), "Enter", { ctrlKey: true });
    expect(sent[1]!.mode).toBe("ask");
    typeInto(input(), "/ask what is this");
    press(input(), "Enter", { ctrlKey: true });
    expect(sent[2]).toMatchObject({ text: "what is this", mode: "ask" });
  });

  it("dismisses the menu with Escape and sends unknown commands as text", () => {
    const sent: ComposerSubmission[] = [];
    mount(<Harness onSubmit={(submission) => void sent.push(submission)} />);
    typeInto(input(), "/");
    press(input(), "Escape");
    expect(q('[data-testid="composer-commands"]')).toBeNull();
    typeInto(input(), "/etc/hosts is broken");
    press(input(), "Enter", { ctrlKey: true });
    expect(sent[0]!.text).toBe("/etc/hosts is broken");
  });

  it("reports a failing command instead of swallowing it", async () => {
    mount(
      <Harness
        commands={[
          { name: "boom", kind: "action", description: "throws", execute: () => { throw new Error("kaput"); } },
          { name: "later", kind: "action", description: "rejects", execute: () => Promise.reject(new Error("async kaput")) },
        ]}
      />,
    );
    typeInto(input(), "/boom");
    press(input(), "Enter", { ctrlKey: true });
    expect(byTestId("composer-error").textContent).toContain("/boom failed: kaput");
    typeInto(input(), "/later");
    press(input(), "Enter", { ctrlKey: true });
    await settle(5);
    expect(byTestId("composer-error").textContent).toContain("async kaput");
  });
});

describe("history and modes", () => {
  it("recalls earlier prompts with Arrow Up on an empty box and walks back with Arrow Down", () => {
    mount(<Harness />);
    for (const text of ["first prompt", "second prompt"]) {
      typeInto(input(), text);
      press(input(), "Enter", { ctrlKey: true });
    }
    input().setSelectionRange(0, 0);
    expect(press(input(), "ArrowUp").defaultPrevented).toBe(true);
    expect(latest.text).toBe("second prompt");
    input().setSelectionRange(0, 0);
    press(input(), "ArrowUp");
    expect(latest.text).toBe("first prompt");
    input().setSelectionRange(input().value.length, input().value.length);
    press(input(), "ArrowDown");
    expect(latest.text).toBe("second prompt");
    input().setSelectionRange(input().value.length, input().value.length);
    press(input(), "ArrowDown");
    expect(latest.text).toBe("");
    // A non-empty, unsent draft is never replaced by history.
    typeInto(input(), "unsent");
    input().setSelectionRange(0, 0);
    expect(press(input(), "ArrowUp").defaultPrevented).toBe(false);
    expect(latest.text).toBe("unsent");
  });

  it("selects a mode with its description", () => {
    mount(<Harness />);
    // Icon only: the mode is in the accessible name and tooltip, never painted as a word.
    expect(byTestId("composer-mode").textContent).toBe("");
    expect(byTestId("composer-mode").getAttribute("aria-label")).toBe("Mode: Agent");
    expect(byTestId("composer-mode").title).toContain("Mode: Agent");
    click(byTestId("composer-mode"));
    expect(byTestId("composer-mode-option-ask").textContent).toContain("Cannot change files");
    click(byTestId("composer-mode-option-ask"));
    expect(latest.mode).toBe("ask");
    expect(byTestId("composer-mode").getAttribute("aria-label")).toBe("Mode: Ask");
    expect(byTestId("composer-mode").title).toContain("Mode: Ask");
    expect(byTestId("composer-mode").textContent).toBe("");
  });

  it("hides parts a text-only host cannot carry", () => {
    mount(<Harness features={{ attachments: false, mentions: false, commands: false, modes: false }} />);
    expect(q('[data-testid="composer-attach"]')).toBeNull();
    expect(q('[data-testid="composer-mode"]')).toBeNull();
    typeInto(input(), "/");
    expect(q('[data-testid="composer-commands"]')).toBeNull();
  });
});

describe("the context inspector", () => {
  it("previews each item's inclusion status, warns honestly, and removes items and mentions", async () => {
    const service = createMemoryWorkspace({ "src/App.tsx": "export default 1;", "big.json": "x".repeat(90_000), "src/lib/a.ts": "a" });
    mount(
      <Harness
        service={service}
        initial={{
          text: "look at @src/lib/ please",
          mode: "agent",
          attachments: [
            { id: "ws:src/App.tsx", kind: "workspace-file", name: "App.tsx", path: "src/App.tsx" },
            { id: "ws:big.json", kind: "workspace-file", name: "big.json", path: "big.json" },
            { id: "ws:gone.ts", kind: "workspace-file", name: "gone.ts", path: "gone.ts" },
          ],
        }}
      />,
    );
    expect(byTestId("composer-context-summary").getAttribute("aria-label")).toBe("Inspect the attached context (3 files · 1 folder)");
    click(byTestId("composer-context-summary"));
    await settle(30);
    const statuses = () => Object.fromEntries(all("composer-context-item").map((item) => [item.dataset.path, item.dataset.status]));
    expect(statuses()).toEqual({ "src/App.tsx": "included", "big.json": "too-large", "gone.ts": "missing", "src/lib": "manifest" });
    expect(byTestId("composer-context-note").textContent).toContain("not the model's full context window");
    const remove = (path: string) => click(all("composer-context-item").find((item) => item.dataset.path === path)!.querySelector('[data-testid="composer-context-remove"]')!);
    remove("gone.ts");
    expect(latest.attachments.map((item) => item.path)).toEqual(["src/App.tsx", "big.json"]);
    remove("src/lib");
    expect(latest.text).toBe("look at please");
    await settle(30);
  });

  it("imports a local file (attached while the machine was down) into uploads/ on request", async () => {
    const service = createMemoryWorkspace({});
    service.setAvailable(false);
    mount(<Harness service={service} />);
    const file = new File(["# notes"], "notes.md", { type: "text/markdown" });
    act(() => void byTestId("composer-dropzone").dispatchEvent(dragEvent("drop", { types: ["Files"], files: [file] })));
    await settle(20);
    expect(latest.attachments[0]).toMatchObject({ kind: "local-file", name: "notes.md" });
    service.setAvailable(true);
    click(byTestId("composer-context-summary"));
    await settle(20);
    expect(all("composer-context-item")[0]!.dataset.status).toBe("included");
    click(byTestId("composer-context-import"));
    await settle(20);
    expect(service.files.has("uploads/notes.md")).toBe(true);
    expect(latest.attachments[0]).toMatchObject({ kind: "workspace-file", path: "uploads/notes.md", source: "upload" });
  });

  it("shows the draft notice and lets the user dismiss it", () => {
    const dismiss = vi.fn();
    mount(<Harness draftNotice="The local file a.png was not kept." onDismissDraftNotice={dismiss} />);
    expect(byTestId("composer-draft-notice").textContent).toContain("a.png");
    click(byTestId("composer-draft-notice-dismiss"));
    expect(dismiss).toHaveBeenCalledOnce();
  });
});
