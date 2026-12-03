// @vitest-environment jsdom
/**
 * The editor's appearance preferences, end to end through the real component: `preferences`
 * (`editor-preferences.ts`) reaches CodeMirror's own state and DOM.
 *
 * Every assertion reads CodeMirror's *output* — `state.tabSize`, `state.facet(darkTheme)`, the
 * gutter's elements, the active-line class, the parsed token count — rather than the props this
 * app handed down. A test that only checked props would pass while the editor ignored them,
 * which is the bug this file exists to catch.
 *
 * One mount per test, deliberately: `./dom` unmounts in `afterEach`, so a second `setup()` inside
 * one `it` would leave two editors on the page and `editorView()` would find the stale one.
 */

import { describe, expect, it } from "vitest";
import { EditorView } from "@codemirror/view";
import { indentUnit } from "@codemirror/language";

import { DEFAULT_EDITOR_PREFERENCES, type EditorPreferences } from "../../src/ui/editor-preferences";
import { byTestId, editorView, openByClick, q, qa, settle, setup } from "./dom";

const TREE = {
  "README.md": "# Hello\n\nSome *text*.\n",
  "src/App.tsx": "export function App() {}\n",
};

const prefs = (patch: Partial<EditorPreferences> = {}): EditorPreferences => ({
  ...DEFAULT_EDITOR_PREFERENCES,
  ...patch,
});

/** Mount the Explorer with `preferences` (or none at all) and open README.md. */
async function openWith(preferences?: EditorPreferences) {
  setup(TREE, preferences === undefined ? {} : { editor: preferences });
  await settle();
  await openByClick("README.md");
  return editorView();
}

describe("editor appearance: line numbers", () => {
  it("shows the gutter's numbers by default", async () => {
    await openWith(prefs({ lineNumbers: true }));
    expect(q(".cm-lineNumbers")).not.toBeNull();
    expect(qa(".cm-lineNumbers .cm-gutterElement").length).toBeGreaterThan(0);
  });

  it("removes them when the preference is off", async () => {
    await openWith(prefs({ lineNumbers: false }));
    expect(q(".cm-lineNumbers")).toBeNull();
    expect(qa(".cm-lineNumbers .cm-gutterElement").length).toBe(0);
  });
});

describe("editor appearance: active line", () => {
  it("marks it while the preference is on", async () => {
    await openWith(prefs({ highlightActiveLine: true }));
    expect(q(".cm-activeLine")).not.toBeNull();
  });

  it("leaves it unmarked when the preference is off", async () => {
    await openWith(prefs({ highlightActiveLine: false }));
    expect(q(".cm-activeLine")).toBeNull();
  });
});

describe("editor appearance: tab width", () => {
  it.each([2, 4, 8])("configures a tab width of %s on the editor state", async (tabSize) => {
    // 4 and 8 matter: both were silently rejected by the font-size bounds before the fix, so
    // these two cases are the regression guard for that bug.
    const view = await openWith(prefs({ tabSize }));
    expect(view.state.tabSize).toBe(tabSize);
  });

  it.each([2, 4, 8])("indents by %s spaces, not just renders tabs that wide", async (tabSize) => {
    // `tabSize` only changes how a tab looks; the indentation commands read `indentUnit`, which
    // stays CodeMirror's two spaces unless the preference is applied to it too. Offering 4 and 8
    // while Tab still indented by two would be a half-honoured control.
    const view = await openWith(prefs({ tabSize }));
    expect(view.state.facet(indentUnit)).toBe(" ".repeat(tabSize));
  });
});

describe("editor appearance: syntax highlighting", () => {
  it("parses the document into tokens when on", async () => {
    const view = await openWith(prefs({ syntaxHighlighting: true }));
    expect(view.state.doc.toString()).toContain("Hello");
    expect(qa(".cm-content span[class]").length).toBeGreaterThan(0);
  });

  it("attaches no language mode at all when off", async () => {
    const view = await openWith(prefs({ syntaxHighlighting: false }));
    // The document is still open and readable; it is just not parsed.
    expect(view.state.doc.toString()).toContain("Hello");
    expect(qa(".cm-content span[class]").length).toBe(0);
  });
});

describe("editor appearance: theme", () => {
  it("follows the app's light palette on auto", async () => {
    const view = await openWith(prefs({ theme: "auto" }));
    expect(view.state.facet(EditorView.darkTheme)).toBe(document.documentElement.classList.contains("dark"));
  });

  it("pins a dark editor inside a light app", async () => {
    document.documentElement.classList.remove("dark");
    const view = await openWith(prefs({ theme: "dark" }));
    expect(view.state.facet(EditorView.darkTheme)).toBe(true);
  });

  it("pins a light editor inside a dark app", async () => {
    document.documentElement.classList.add("dark");
    try {
      const view = await openWith(prefs({ theme: "light" }));
      expect(view.state.facet(EditorView.darkTheme)).toBe(false);
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });
});

describe("editor appearance: text size", () => {
  it("applies the chosen size, with the phone rule still able to override it", async () => {
    await openWith(prefs({ fontSize: 18 }));
    // CodeMirror writes theme rules to a stylesheet rather than to inline styles, so the rule
    // carrying the preference is what is asserted — and that the two media queries which must
    // outrank it (iOS zoom below `lg`, coarse pointer) are present and restore 16 px.
    const rules = Array.from(document.querySelectorAll("style"))
      .map((element) => element.textContent ?? "")
      .join("\n");
    expect(rules).toContain("font-size: 18px");
    expect(rules).toContain("max-width: 1023.98px");
    expect(rules).toContain("pointer: coarse");
    expect(rules).toContain("font-size: 16px");
  });
});

describe("editor appearance: fallbacks and combinations", () => {
  it("opens with the documented defaults when no preference object is passed", async () => {
    const view = await openWith();
    expect(byTestId("explorer-code-editor")).toBeTruthy();
    expect(view.state.tabSize).toBe(DEFAULT_EDITOR_PREFERENCES.tabSize);
    expect(q(".cm-lineNumbers")).not.toBeNull();
  });

  it("stays usable with every preference at its non-default extreme", async () => {
    const view = await openWith(
      prefs({
        fontSize: 20,
        theme: "light",
        syntaxHighlighting: false,
        lineNumbers: false,
        highlightActiveLine: false,
        tabSize: 8,
      }),
    );
    expect(q(".cm-editor")).not.toBeNull();
    expect(view.state.doc.toString()).toContain("Hello");
    expect(view.state.tabSize).toBe(8);
    expect(q(".cm-lineNumbers")).toBeNull();
    expect(q(".cm-activeLine")).toBeNull();
  });
});
