/**
 * The preview as composer context (PRD 07 §9.3, §10; PRD 06 §5.5).
 *
 * An agent that is asked to "fix the layout on the settings page" needs to know *which* page the user
 * is looking at. Typing the URL by hand is the work this removes: the composer can attach the page
 * that is open right now, and the agent gets a bounded description of it instead of a guess.
 *
 * Two properties are deliberate, and both are about what this context is *not* allowed to do:
 *
 * - **It is a snapshot taken when the message is sent, not a live view.** A queued message sends the
 *   page as it was when the user pressed send, exactly like a `@path` mention sends the file as it is
 *   *now* (see `context.ts`). Context that silently changed after the fact would make the agent's
 *   reasoning unreproducible.
 * - **It carries no secrets.** PRD 07 §10 says inspection must "never expose credentials, cookies,
 *   authorization headers, or sensitive response bodies by default". This module therefore builds its
 *   description from the *document's structure* only — never headers, never storage, never the query
 *   string, which is where tokens end up in practice. The URL is stripped of its query and fragment.
 *
 * Bounded throughout (`BROWSER_CONTEXT_LIMITS`): an outline of a huge page is not context, it is a
 * sitemap, and a model that receives one has to read it all.
 */

/** The page as data, before it becomes prompt text. */
export interface BrowserPageContext {
  /** The page's URL with the query and fragment removed — they are where tokens live. */
  url: string;
  title: string;
  /** Heading and landmark outline, already bounded by the caller (`outlineDocument`). */
  outline: string;
  /** How many interactive controls the page has. */
  controls: number;
  /** The frame's inner size, so a layout complaint can be reproduced. */
  viewport: { width: number; height: number } | null;
}

/** Budgets for the browser context. Characters, like every other context budget. */
export const BROWSER_CONTEXT_LIMITS = {
  /** The outline included in the envelope. Beyond this it is a sitemap, not context. */
  outlineChars: 4_000,
  /** The title included. A title is a phrase. */
  titleChars: 200,
  /** The URL included. Long enough for a deep route, short enough not to be a payload. */
  urlChars: 500,
} as const;

/**
 * A URL reduced to what is safe and useful to put in a prompt.
 *
 * The query and fragment are dropped rather than redacted. Redaction implies the rest of the string
 * was inspected and found clean, which this module cannot know: `?token=…`, `?code=…` and `#access_token=…`
 * are all normal. Dropping them entirely is the only rule that does not depend on guessing which
 * parameter names are dangerous.
 */
export function safePageUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  try {
    const url = new URL(trimmed);
    url.search = "";
    url.hash = "";
    url.username = "";
    url.password = "";
    const rendered = url.toString();
    return rendered.length <= BROWSER_CONTEXT_LIMITS.urlChars
      ? rendered
      : `${rendered.slice(0, BROWSER_CONTEXT_LIMITS.urlChars - 1)}…`;
  } catch {
    // Not a URL (about:blank, a relative path): keep it verbatim but strip anything after `?`/`#`,
    // which is the same rule applied without a parser.
    const cut = trimmed.split(/[?#]/u)[0] ?? "";
    return cut.length <= BROWSER_CONTEXT_LIMITS.urlChars
      ? cut
      : `${cut.slice(0, BROWSER_CONTEXT_LIMITS.urlChars - 1)}…`;
  }
}

/** Collapse whitespace and bound a line, the same way the outline does. */
function oneLine(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit - 1)}…`;
}

/** The page, ready to attach. Returns null when there is nothing worth attaching. */
export function toPageContext(page: BrowserPageContext | null): BrowserPageContext | null {
  if (page === null) return null;
  const url = safePageUrl(page.url);
  if (url === "" || url === "about:blank") return null;
  const outline = page.outline.trim();
  const boundedOutline =
    outline.length <= BROWSER_CONTEXT_LIMITS.outlineChars
      ? outline
      : `${outline.slice(0, BROWSER_CONTEXT_LIMITS.outlineChars - 1)}…`;
  return {
    url,
    title: oneLine(page.title, BROWSER_CONTEXT_LIMITS.titleChars),
    outline: boundedOutline,
    controls: page.controls,
    viewport: page.viewport,
  };
}

/**
 * The page as the text that goes into the prompt envelope.
 *
 * Written as labelled lines rather than prose so the model can quote a fact without paraphrasing it,
 * and so a human reading the context inspector sees the same thing the model does.
 */
export function describePageContext(page: BrowserPageContext): string {
  const lines = [`Page the user is looking at: ${page.url}`];
  lines.push(`Title: ${page.title === "" ? "(none)" : page.title}`);
  if (page.viewport !== null) {
    lines.push(`Viewport: ${String(page.viewport.width)}x${String(page.viewport.height)}`);
  }
  if (page.controls > 0) lines.push(`Interactive controls: ${String(page.controls)}`);
  lines.push(
    page.outline.trim() === ""
      ? "The page has no headings, landmarks or controls to outline."
      : `Outline:\n${page.outline}`,
  );
  return lines.join("\n");
}

/**
 * True when a prompt asks for the open page without naming it: `@browser`, `@page`, `@preview`.
 *
 * Exists so the composer can offer the mention only when it means something. Matched as a whole
 * token, because `@browserify` is a package name and `me@browser` is not a mention (`mentionAt`
 * already refuses that one, and this agrees with it).
 */
const BROWSER_MENTIONS = ["browser", "page", "preview"] as const;

export function browserMentionAt(text: string, caret: number): { start: number; end: number; word: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@(\w*)$/u.exec(before);
  if (match === null) return null;
  const word = match[2] ?? "";
  const start = caret - word.length - 1;
  return { start, end: caret, word };
}

/** True when `word` (the text after `@`) is one of the browser keywords, case-insensitively. */
export function isBrowserMention(word: string): boolean {
  const lower = word.toLowerCase();
  return (BROWSER_MENTIONS as readonly string[]).includes(lower);
}

/**
 * The words the composer suggests after `@` for the preview, in the order it shows them.
 *
 * One entry, not three: they are synonyms for the same thing, and a menu that offered `@browser`,
 * `@page` and `@preview` would be asking the user to choose between identical outcomes.
 */
export function browserMentionSuggestion(): { path: string; kind: "browser"; note: string } {
  return {
    path: "browser",
    kind: "browser",
    note: "the page open in the preview",
  };
}
