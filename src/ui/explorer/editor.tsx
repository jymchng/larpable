/**
 * The Explorer's code editor (PRD 06 §6.6): the app's existing CodeMirror integration with line
 * numbers, syntax highlighting, search and replace (`@codemirror/search`, Mod-F / the toolbar's
 * button), word wrap, read-only mode, Mod-S to save, and "go to line" for search results.
 *
 * Language modes are a map from the language id (`file-kind.ts`) to an extension loader, so a new
 * mode is one `registerLanguageLoader` call.
 *
 * Appearance is the user's, not this component's: `preferences` (`editor-preferences.ts`) decides
 * the text size, the theme, whether a language mode is attached at all, the gutter's line
 * numbers, the active-line band and the tab width. Two deliberate boundaries:
 *
 * - **The phone rule outranks the preference.** iOS zooms the page into any editable text under
 *   16 px, so below `lg` and on a coarse pointer the editor stays 16 px whatever the preference
 *   says; the chosen size takes over from `lg` up and on a fine pointer. The class list carries
 *   that (`max-lg:text-base pointer-coarse:text-base`) and the preference is applied as a media
 *   query inside the theme, so the bigger rule wins where it matters.
 * - **"auto" is not a theme of its own.** The app's palette is `--background`/`--foreground`
 *   driven by `<html class="dark">`, so "auto" reads that class and hands CodeMirror the plain
 *   "light"/"dark" theme, exactly as before. A forced "light"/"dark" passes an Extension instead,
 *   which pins the editor regardless of the app theme.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorSelection, EditorState, Prec, type Extension } from "@codemirror/state";
import { indentUnit } from "@codemirror/language";
import { openSearchPanel } from "@codemirror/search";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";

import { languageFor } from "@/ui/explorer/file-kind";
import type { EditorPreferences } from "@/ui/editor-preferences";

/**
 * A pinned *light* editor theme.
 *
 * CodeMirror's built-in "light" variant follows the app's own tokens, which are already the
 * right colours for a light app — but a user who pins "light" while the app is dark is asking
 * for a light editor inside a dark app, so this theme names a real light surface and dark ink
 * explicitly instead of inheriting either from the page. It is deliberately tiny: fonts, tabs,
 * line numbers and the active-line band all still come from CodeMirror's own defaults and from
 * `preferences`, and this must not silently override them.
 */
const lightEditorTheme: Extension = EditorView.theme(
  {
    "&": { backgroundColor: "#ffffff", color: "#211f1c" },
    ".cm-content": { caretColor: "#211f1c" },
    ".cm-gutters": { backgroundColor: "#f7f5f1", color: "#6b6862", border: "none" },
    ".cm-activeLine": { backgroundColor: "#00000008" },
    ".cm-activeLineGutter": { backgroundColor: "#00000008" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "#0000001f",
    },
  },
  { dark: false },
);

const loaders = new Map<string, () => Extension>([
  ["typescript", () => javascript({ typescript: true })],
  ["tsx", () => javascript({ typescript: true, jsx: true })],
  ["javascript", () => javascript()],
  ["jsx", () => javascript({ jsx: true })],
  ["json", () => json()],
  ["html", () => html()],
  ["css", () => css()],
  ["markdown", () => markdown()],
  ["python", () => python()],
  ["plain", () => []],
]);

export function registerLanguageLoader(id: string, loader: () => Extension): void {
  loaders.set(id, loader);
}

export function languageExtension(path: string): Extension {
  return (loaders.get(languageFor(path).id) ?? (() => []))();
}

/**
 * The app's current theme, as `<html class="dark">` says it is — and kept *current*.
 *
 * Reading the class during render is not enough: `applyTheme` (`preferences.ts`) runs in an
 * effect after the commit, so the render that followed a theme change still saw the old class and
 * the editor kept the previous palette until an unrelated re-render. A class set outside React
 * (the boot script, another component) never arrived at all. Subscribing to the attribute fixes
 * both: the editor repaints when the class actually changes, whenever and by whomever.
 */
function useAppTheme(): "dark" | "light" {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof MutationObserver === "undefined") return () => undefined;
      const observer = new MutationObserver(onChange);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      return () => {
        observer.disconnect();
      };
    },
    () => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
    // The server has no DOM; the boot script settles the class before the first paint.
    () => "light" as const,
  );
}

export interface CodeEditorProps {
  path: string;
  value: string;
  readOnly: boolean;
  wordWrap: boolean;
  /** The user's editor appearance (`editor-preferences.ts`). */
  preferences: EditorPreferences;
  /** 1-based line to move the cursor to; `onLineShown` clears it. */
  line: number | null;
  onChange: (value: string) => void;
  onSave: () => void;
  onLineShown: () => void;
  /** Receives the view so the toolbar can open search. */
  onView?: (view: EditorView | null) => void;
}

export function CodeEditor({ path, value, readOnly, wordWrap, preferences, line, onChange, onSave, onLineShown, onView }: CodeEditorProps): ReactNode {
  // State, not a ref: the view is created after the first commit, and "go to line" must run then.
  const [view, setView] = useState<EditorView | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const onLineShownRef = useRef(onLineShown);
  onLineShownRef.current = onLineShown;
  const appTheme = useAppTheme();
  // "auto" follows the app's palette through CodeMirror's own light/dark themes — the same
  // thing this component always did. A pinned choice is an Extension instead, so it cannot be
  // swayed by `<html class="dark">`.
  const pinnedTheme: "light" | "dark" | null = preferences.theme === "auto" ? null : preferences.theme;
  const themeProp: "light" | "dark" | Extension = pinnedTheme ?? appTheme;

  const extensions = useMemo(() => {
    // The phone rule outranks the preference: iOS zooms into editable text under 16 px, so the
    // chosen size applies from `lg` up and on a fine pointer, and the base size stays 16 px
    // exactly where the class list (`max-lg:text-base pointer-coarse:text-base`) says it does.
    const base: Extension[] = [
      // Syntax highlighting off is *no language mode at all* — plain text, not "code without
      // colours": without the mode there is also no indentation/auto-close behaviour pretending
      // it understood the file.
      preferences.syntaxHighlighting ? languageExtension(path) : [],
      EditorState.tabSize.of(preferences.tabSize),
      // `tabSize` alone only sets how wide an existing tab *renders*; indentation commands use
      // `indentUnit`, which otherwise stays CodeMirror's two spaces. Without this, choosing a
      // tab width of 4 or 8 in Settings changed the display but Tab still indented by two — the
      // control would be half-honoured, which is worse than not offering it.
      indentUnit.of(" ".repeat(preferences.tabSize)),
      EditorView.theme({
        "&": { fontSize: `${String(preferences.fontSize)}px` },
        // The descendant selector is not a preference — it is the only shape that works.
        // `style-mod` substitutes `&` with the generated class *only at the top level*; inside an
        // at-rule its `&` is dropped entirely, emitting `@media (…) {font-size: 16px;}` — a bare
        // declaration with no selector, which browsers discard. The rule was therefore inert, and
        // a 10 px preference really did shrink text on a phone. `.cm-scroller` carries no
        // font-size of its own, so setting it there out-inherits the root size.
        "@media (max-width: 1023.98px)": { ".cm-scroller": { fontSize: "16px" } },
        "@media (pointer: coarse)": { ".cm-scroller": { fontSize: "16px" } },
      }),
    ];
    // Only the *pinned* light theme needs an extension. Dark is supplied by the library itself
    // when the `theme` prop is "dark" (`getDefaultExtensions` pushes `oneDark` for that value), so
    // pushing `oneDark` here as well mounted a second copy of the same style module and
    // duplicated the theme class on every reconfigure.
    if (preferences.theme === "light") base.push(lightEditorTheme);
    if (wordWrap) base.push(EditorView.lineWrapping);
    base.push(
      Prec.highest(
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              onSaveRef.current();
              return true;
            },
          },
        ]),
      ),
      EditorView.contentAttributes.of({ "aria-label": `Contents of ${path}` }),
    );
    return base;
    // `lineNumbers` and `highlightActiveLine` are deliberately absent: they are read by
    // `basicSetup` below, not by this body, and listing them here only suggested otherwise.
  }, [path, wordWrap, preferences.syntaxHighlighting, preferences.tabSize, preferences.fontSize, preferences.theme]);

  useEffect(() => {
    if (line === null || view === null) return;
    const total = view.state.doc.lines;
    const target = view.state.doc.line(Math.min(Math.max(1, line), total));
    view.dispatch({ selection: EditorSelection.cursor(target.from), effects: EditorView.scrollIntoView(target.from, { y: "center" }) });
    onLineShownRef.current();
  }, [line, value, view]);

  useEffect(() => () => onViewRef.current?.(null), []);

  return (
    <CodeMirror
      data-testid="explorer-code-editor"
      theme={themeProp}
      value={value}
      height="100%"
      // 16 px below `lg` and on a coarse pointer: iOS zooms the page into any editable text
      // smaller than that, and a code editor that zooms on every tap is unusable. The chosen
      // size (`preferences.fontSize`) is applied by the theme's own media queries, so both paths
      // land on 16 px where the phone rule applies and on the preference everywhere else.
      className="h-full min-h-0 text-[12px] max-lg:text-base pointer-coarse:text-base [&_.cm-editor]:h-full"
      readOnly={readOnly}
      editable={!readOnly}
      extensions={extensions}
      basicSetup={{
        lineNumbers: preferences.lineNumbers,
        foldGutter: true,
        highlightActiveLine: preferences.highlightActiveLine && !readOnly,
        searchKeymap: true,
      }}
      onCreateEditor={(created) => {
        setView(created);
        onViewRef.current?.(created);
      }}
      onChange={(next) => onChange(next)}
    />
  );
}

/** Open CodeMirror's find/replace panel on a view (the toolbar's Search button). */
export function openFind(view: EditorView | null): void {
  if (view === null) return;
  openSearchPanel(view);
  view.focus();
}
