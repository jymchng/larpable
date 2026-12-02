/**
 * The Explorer's code editor (PRD 06 §6.6): the app's existing CodeMirror integration with line
 * numbers, syntax highlighting, search and replace (`@codemirror/search`, Mod-F / the toolbar's
 * button), word wrap, read-only mode, Mod-S to save, and "go to line" for search results.
 *
 * Language modes are a map from the language id (`file-kind.ts`) to an extension loader, so a new
 * mode is one `registerLanguageLoader` call.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorSelection, Prec, type Extension } from "@codemirror/state";
import { openSearchPanel } from "@codemirror/search";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";

import { languageFor } from "@/ui/explorer/file-kind";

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

export interface CodeEditorProps {
  path: string;
  value: string;
  readOnly: boolean;
  wordWrap: boolean;
  /** 1-based line to move the cursor to; `onLineShown` clears it. */
  line: number | null;
  onChange: (value: string) => void;
  onSave: () => void;
  onLineShown: () => void;
  /** Receives the view so the toolbar can open search. */
  onView?: (view: EditorView | null) => void;
}

export function CodeEditor({ path, value, readOnly, wordWrap, line, onChange, onSave, onLineShown, onView }: CodeEditorProps): ReactNode {
  // State, not a ref: the view is created after the first commit, and "go to line" must run then.
  const [view, setView] = useState<EditorView | null>(null);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const onLineShownRef = useRef(onLineShown);
  onLineShownRef.current = onLineShown;
  const theme = typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light";

  const extensions = useMemo(
    () => [
      languageExtension(path),
      ...(wordWrap ? [EditorView.lineWrapping] : []),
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
    ],
    [path, wordWrap],
  );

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
      theme={theme}
      value={value}
      height="100%"
      // 16 px below `lg` and on a coarse pointer: iOS zooms the page into any editable text
      // smaller than that, and a code editor that zooms on every tap is unusable.
      className="h-full min-h-0 text-[12px] max-lg:text-base pointer-coarse:text-base [&_.cm-editor]:h-full"
      readOnly={readOnly}
      editable={!readOnly}
      extensions={extensions}
      basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: !readOnly, searchKeymap: true }}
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
