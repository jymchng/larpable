import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownView } from "../src/ui/markdown-view";
import { isSafeHref, parseInline, parseMarkdown } from "../src/ui/markdown";

describe("markdown parsing", () => {
  it("parses headings, paragraphs and lists", () => {
    const blocks = parseMarkdown("# Title\n\nA paragraph.\n\n- one\n- two\n");
    expect(blocks.map((block) => block.type)).toEqual(["heading", "paragraph", "list"]);
    const list = blocks[2]!;
    if (list.type !== "list") throw new Error("expected a list");
    expect(list.ordered).toBe(false);
    expect(list.items.map((item) => item.depth)).toEqual([0, 0]);
  });

  it("parses ordered lists and nested items", () => {
    const blocks = parseMarkdown("1. first\n2. second\n");
    const list = blocks[0]!;
    if (list.type !== "list") throw new Error("expected a list");
    expect(list.ordered).toBe(true);
    expect(list.items).toHaveLength(2);
    // A nested item indents under its parent.
    const nested = parseMarkdown("- first\n  - nested\n- back to top\n")[0]!;
    if (nested.type !== "list") throw new Error("expected a list");
    expect(nested.items.map((item) => item.depth)).toEqual([0, 1, 0]);
  });

  it("parses fenced code, with the language and the code verbatim", () => {
    const blocks = parseMarkdown("```tsx\nconst a = 1;\nconst b = 2;\n```");
    const block = blocks[0]!;
    if (block.type !== "codeBlock") throw new Error("expected a code block");
    expect(block.language).toBe("tsx");
    expect(block.code).toBe("const a = 1;\nconst b = 2;");
  });

  it("treats an unclosed fence as a code block, because the reply is streaming", () => {
    const blocks = parseMarkdown("Here is the plan:\n```bash\nnpm install\n");
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "codeBlock"]);
  });

  it("parses tables with the separator row required", () => {
    const blocks = parseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |");
    const table = blocks[0]!;
    if (table.type !== "table") throw new Error("expected a table");
    expect(table.header.length).toBe(2);
    expect(table.rows.length).toBe(1);
    // A pipe row without the dashes under it is a paragraph, not a table.
    const notTable = parseMarkdown("| a | b |")[0]!;
    expect(notTable.type).toBe("paragraph");
  });

  it("parses quotes and rules", () => {
    const blocks = parseMarkdown("> quoted words\n\n---");
    expect(blocks.map((block) => block.type)).toEqual(["quote", "rule"]);
  });

  it("parses inline code, bold, italic and links, earliest first", () => {
    const nodes = parseInline("`code` and **bold** and *soft*");
    expect(nodes.map((node) => node.type)).toEqual(["code", "text", "bold", "text", "italic"]);
    const link = parseInline("[Larpable](https://example.com)")[0]!;
    if (link.type !== "link") throw new Error("expected a link");
    expect(link.href).toBe("https://example.com");
  });

  it("never turns an unsafe scheme into a link", () => {
    const node = parseInline("[click me](javascript:alert(1))")[0]!;
    expect(node.type).toBe("text");
    expect(isSafeHref("javascript:alert(1)")).toBe(false);
    expect(isSafeHref("data:text/html,x")).toBe(false);
    expect(isSafeHref("https://example.com")).toBe(true);
    expect(isSafeHref("mailto:a@b.c")).toBe(true);
    expect(isSafeHref("#section")).toBe(true);
  });

  it("is bounded: pathological input terminates", () => {
    const pathological = "*".repeat(2000) + "_".repeat(2000);
    expect(() => parseInline(pathological)).not.toThrow();
    expect(() => parseMarkdown("[".repeat(500))).not.toThrow();
  });
});

describe("markdown rendering", () => {
  it("renders to elements with no HTML sink anywhere", () => {
    const html = renderToStaticMarkup(<MarkdownView text={"# Hi\n\n`code`"} />);
    expect(html).toContain("<h2");
    expect(html).toContain("<code");
    expect(html).not.toContain("dangerouslySetInnerHTML");
  });

  it("escapes model output rather than interpreting it as markup", () => {
    const html = renderToStaticMarkup(<MarkdownView text={"<img src=x onerror=alert(1)>"} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("gives a code block a language label and a copy control", () => {
    const html = renderToStaticMarkup(<MarkdownView text={"```css\nbody{}\n```"} />);
    expect(html).toContain('data-testid="markdown-code"');
    expect(html).toContain("css");
    expect(html).toContain('data-testid="markdown-code-copy"');
    expect(html).toContain('aria-label="Copy code"');
  });
});
