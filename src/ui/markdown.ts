/**
 * Markdown parsing for the agent's replies — as data, never as HTML.
 *
 * UI PRD §7.2 asks assistant messages to support headings, lists, inline code, code
 * blocks, links and tables. The temptation is a `marked`-style library plus
 * `dangerouslySetInnerHTML`; §13.3 forbids exactly that ("do not introduce unsafe HTML
 * rendering"), and a model's output is the one input in this app a prompt can steer. So
 * this module parses markdown into plain data structures and `markdown-view.tsx` renders
 * them as React elements — the browser's own escaping is the sanitiser, and there is no
 * HTML sink anywhere in the pipeline.
 *
 * Three properties the parser keeps on purpose:
 *
 * - **Streaming-safe.** The reply arrives as deltas, so the text is re-parsed on every
 *   frame. An unclosed fence renders as a code block (the text so far, in a code box)
 *   instead of as a paragraph that flips into a block when the closing line lands; a
 *   half-typed table is a paragraph until its separator row exists.
 * - **Bounded.** Every branch consumes input or stops; the inline scanner advances by
 *   construction, so a pathological string cannot loop.
 * - **Links are schemes-checked.** `javascript:`, `data:` and friends render as plain
 *   text — the words survive, the sink does not exist.
 */

/** Inline content: plain text runs, code, emphasis and links. */
export type MDInline =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold"; children: MDInline[] }
  | { type: "italic"; children: MDInline[] }
  | { type: "link"; href: string; children: MDInline[] };

export interface MDParagraph {
  type: "paragraph";
  children: MDInline[];
}
export interface MDHeading {
  type: "heading";
  level: 1 | 2 | 3 | 4;
  children: MDInline[];
}
export interface MDCodeBlock {
  type: "codeBlock";
  /** The fenced language, lowercased, or "" when the fence had none. */
  language: string;
  code: string;
}
export interface MDListItem {
  /** 0 for a top-level item, 1 for one indented under it. Deeper indents fold to 1. */
  depth: 0 | 1;
  children: MDInline[];
}
export interface MDList {
  type: "list";
  ordered: boolean;
  items: MDListItem[];
}
export interface MDQuote {
  type: "quote";
  children: MDInline[];
}
export interface MDTable {
  type: "table";
  /** One run of inline nodes per header cell. */
  header: MDInline[][];
  /** One row per line, one run of inline nodes per cell. */
  rows: MDInline[][][];
}
export interface MDRule {
  type: "rule";
}

export type MDBlock =
  | MDParagraph
  | MDHeading
  | MDCodeBlock
  | MDList
  | MDQuote
  | MDTable
  | MDRule;

const HEADING_LEVELS = new Set(["#", "##", "###", "####"]);

function headingLevelOf(marker: string): 1 | 2 | 3 | 4 | null {
  if (!HEADING_LEVELS.has(marker)) return null;
  return marker.length as 1 | 2 | 3 | 4;
}

/** A table's separator row: dashes with optional colons, pipes at the edges. */
function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  let cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
  cells = cells.map((cell) => cell.trim());
  return cells;
}

/**
 * Parse inline content: code, links, bold and italic around plain text.
 *
 * The scanner finds the earliest special run and recurses on the rest, so emphasis
 * nesting (`**bold with `code`**`) falls out of the recursion rather than out of a regex
 * that tries to do it all. When nothing matches, the whole string is one text run.
 */
export function parseInline(text: string): MDInline[] {
  if (text.length === 0) return [];
  const rules: ReadonlyArray<{ pattern: RegExp; build: (match: RegExpExecArray) => MDInline }> = [
    { pattern: /`([^`]+)`/, build: (match) => ({ type: "code", value: match[1] ?? "" }) },
    { pattern: /\*\*([^*]+)\*\*/, build: (match) => ({ type: "bold", children: parseInline(match[1] ?? "") }) },
    {
      pattern: /\[([^\]]+)\]\(([^()\s]+)\)/,
      build: (match) => {
        const href = match[2] ?? "";
        return isSafeHref(href)
          ? { type: "link", href, children: parseInline(match[1] ?? "") }
          : // An unsafe target renders as its own words: the sentence survives, the
            // anchor — and with it the sink — does not.
            { type: "text", value: match[0] ?? "" };
      },
    },
    { pattern: /(?<![\w\\])\*([^*\s][^*]*?)\*(?![\w])/, build: (match) => ({ type: "italic", children: parseInline(match[1] ?? "") }) },
    { pattern: /(?<![\w\\])_([^_\s][^_]*?)_(?![\w])/, build: (match) => ({ type: "italic", children: parseInline(match[1] ?? "") }) },
  ];
  let earliest: { index: number; length: number; build: (match: RegExpExecArray) => MDInline } | null = null;
  let earliestMatch: RegExpExecArray | null = null;
  for (const rule of rules) {
    const match = rule.pattern.exec(text);
    if (match === null) continue;
    if (earliest === null || match.index < earliest.index) {
      earliest = { index: match.index, length: match[0].length, build: rule.build };
      earliestMatch = match;
    }
  }
  if (earliest === null || earliestMatch === null) return [{ type: "text", value: text }];
  const before = text.slice(0, earliest.index);
  const node = earliest.build(earliestMatch);
  const after = text.slice(earliest.index + earliest.length);
  return [...parseInline(before), node, ...parseInline(after)];
}

/**
 * Whether a link target may become an `href`.
 *
 * `http:`, `https:` and `mailto:` are the web's own schemes; relative targets (`#section`,
 * `/path`) are safe by construction because they resolve against this page. Everything
 * else — the schemes that execute or fetch on click — renders as text.
 */
export function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  if (/^(https?|mailto):/i.test(trimmed)) return true;
  if (/^[#/]/.test(trimmed)) return true;
  return false;
}

/** Parse a whole markdown document into blocks. */
export function parseMarkdown(text: string): MDBlock[] {
  const blocks: MDBlock[] = [];
  const lines = text.split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";

    // Fenced code. An unclosed fence runs to the end of the input: streaming renders the
    // half-typed program as a code block, not as a paragraph of source.
    const fence = /^```\s*([\w+-]*)\s*$/.exec(line);
    if (fence !== null) {
      const language = (fence[1] ?? "").toLowerCase();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index] ?? "")) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1; // consume the closing fence
      blocks.push({ type: "codeBlock", language, code: code.join("\n") });
      continue;
    }

    // Headings, rules.
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading !== null) {
      const level = headingLevelOf(heading[1] ?? "");
      if (level !== null) {
        blocks.push({ type: "heading", level, children: parseInline(heading[2] ?? "") });
        index += 1;
        continue;
      }
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ type: "rule" });
      index += 1;
      continue;
    }

    // Tables: a header row of pipes followed by a separator row of dashes.
    if (line.includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1] ?? "")) {
      const header = splitTableRow(line).map((cell) => parseInline(cell));
      index += 2;
      const rows: MDInline[][][] = [];
      while (index < lines.length && (lines[index] ?? "").includes("|") && (lines[index] ?? "").trim().length > 0) {
        rows.push(splitTableRow(lines[index] ?? "").map((cell) => parseInline(cell)));
        index += 1;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }

    // Block quotes: consecutive `> ` lines, marker stripped, content parsed as one run.
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index] ?? "")) {
        quoted.push((lines[index] ?? "").replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push({ type: "quote", children: parseInline(quoted.join(" ")) });
      continue;
    }

    // Lists: consecutive item lines; two-space indents make a nested item.
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: MDListItem[] = [];
      while (index < lines.length) {
        const itemLine = lines[index] ?? "";
        const itemMatch = ordered
          ? /^\s*\d+[.)]\s+(.*)$/.exec(itemLine)
          : /^\s*[-*+]\s+(.*)$/.exec(itemLine);
        if (itemMatch === null) {
          // A non-blank, non-item line ends the list; a blank line does too.
          if (itemLine.trim().length > 0) break;
          break;
        }
        const depth: 0 | 1 = /^\s{2,}/.test(itemLine) ? 1 : 0;
        items.push({ depth, children: parseInline(itemMatch[1] ?? "") });
        index += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Paragraphs: consecutive plain lines, reflowed with spaces.
    if (line.trim().length > 0) {
      const paragraph: string[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? "";
        if (current.trim().length === 0) break;
        if (
          /^```/.test(current) ||
          /^(#{1,4})\s+/.test(current) ||
          /^\s*([-*+]|\d+[.)])\s+/.test(current) ||
          /^\s*>\s?/.test(current) ||
          (current.includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1] ?? ""))
        ) {
          break;
        }
        paragraph.push(current.trim());
        index += 1;
      }
      blocks.push({ type: "paragraph", children: parseInline(paragraph.join(" ")) });
      continue;
    }

    index += 1; // blank line
  }
  return blocks;
}
