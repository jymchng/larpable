// @vitest-environment jsdom
/**
 * Changing an editor preference while the editor is already open.
 *
 * The other preferences test mounts the Explorer once per case, which proves the editor is
 * configured correctly *when it is created* — not that a user moving a slider sees the change
 * without closing the file. `@uiw/react-codemirror` reconfigures the same `EditorView` when the
 * `extensions`/`basicSetup` props change, and that is the behaviour asserted here: the editor is
 * mounted once and re-rendered with new preferences, exactly as Settings → Editor does.
 */

import { describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";

import { DEFAULT_EDITOR_PREFERENCES, type EditorPreferences } from "../../src/ui/editor-preferences";
import { editorView, openByClick, q, settle, setup } from "./dom";

const TREE = { "README.md": "# Hello\n\nSome *text*.\n" };

const prefs = (patch: Partial<EditorPreferences> = {}): EditorPreferences => ({
  ...DEFAULT_EDITOR_PREFERENCES,
  ...patch,
});

/** Mount the Explorer with `preferences`, open README.md, and return the rerender function. */
async function openWith(preferences: EditorPreferences) {
  const harness = setup(TREE, { editor: preferences });
  await settle();
  await openByClick("README.md");
  return harness;
}

describe("editor preferences change a live editor", () => {
  it("hides and restores the line numbers without closing the file", async () => {
    const harness = await openWith(prefs({ lineNumbers: true }));
    expect(q(".cm-lineNumbers")).not.toBeNull();

    harness.render({ editor: prefs({ lineNumbers: false }) });
    await settle();
    expect(q(".cm-lineNumbers")).toBeNull();

    harness.render({ editor: prefs({ lineNumbers: true }) });
    await settle();
    expect(q(".cm-lineNumbers")).not.toBeNull();
  });

  it("turns the active-line band off on an open editor", async () => {
    const harness = await openWith(prefs({ highlightActiveLine: true }));
    expect(q(".cm-activeLine")).not.toBeNull();

    harness.render({ editor: prefs({ highlightActiveLine: false }) });
    await settle();
    expect(q(".cm-activeLine")).toBeNull();
  });

  it("re-themes the open editor when the theme preference changes", async () => {
    const harness = await openWith(prefs({ theme: "light" }));
    expect((await editorView()).state.facet(EditorView.darkTheme)).toBe(false);

    harness.render({ editor: prefs({ theme: "dark" }) });
    await settle();
    expect((await editorView()).state.facet(EditorView.darkTheme)).toBe(true);
  });

  it("applies a new tab width to the open editor's state", async () => {
    const harness = await openWith(prefs({ tabSize: 2 }));
    expect((await editorView()).state.tabSize).toBe(2);

    harness.render({ editor: prefs({ tabSize: 8 }) });
    await settle();
    expect((await editorView()).state.tabSize).toBe(8);
  });

  it("keeps the document intact across every change", async () => {
    const harness = await openWith(prefs());
    const before = (await editorView()).state.doc.toString();

    harness.render({ editor: prefs({ lineNumbers: false, theme: "light", tabSize: 8 }) });
    await settle();

    expect((await editorView()).state.doc.toString()).toBe(before);
    expect(q(".cm-content")?.textContent).toContain("Hello");
  });
});
