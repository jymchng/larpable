/**
 * The markdown renderer: the parser's data (`src/ui/markdown.ts`) as React elements.
 *
 * Every node becomes an element; there is no `dangerouslySetInnerHTML` in this file and
 * no string is ever handed to the DOM as markup (UI PRD §13.3). The one piece of
 * behaviour worth calling out is the code block's copy button: it writes through the
 * async clipboard when the browser has one and falls back to a hidden textarea when it
 * does not (jsdom, old browsers), and it announces the result in its own accessible name
 * — "Copy code" → "Copied" — rather than in a toast, because a copy is not an event the
 * rest of the app needs to know about.
 */

import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { parseMarkdown, type MDBlock, type MDInline } from "@/ui/markdown";

export interface MarkdownViewProps {
  text: string;
  className?: string;
}

export function MarkdownView({ text, className }: MarkdownViewProps): ReactNode {
  const blocks = parseMarkdown(text);
  return (
    <div data-testid="markdown-root" className={cn("space-y-1.5", className)}>
      {blocks.map((block, index) => (
        <MarkdownBlockView key={index} block={block} />
      ))}
    </div>
  );
}

function MarkdownBlockView({ block }: { block: MDBlock }): ReactNode {
  switch (block.type) {
    case "paragraph":
      return <p className="leading-relaxed">{block.children.map((child, index) => <InlineView key={index} node={child} />)}</p>;

    case "heading": {
      const Tag = (`h${String(Math.min(block.level + 1, 6))}`) as "h2" | "h3" | "h4" | "h5";
      // An assistant reply starts at "h2" visually: the chat pane already has a heading
      // ("Agent"), and a reply's `#` must not outrank the pane that holds it.
      return (
        <Tag
          className={cn(
            "font-semibold",
            block.level === 1 && "text-[15px]",
            block.level === 2 && "text-[14px]",
            block.level >= 3 && "text-[13px]",
          )}
        >
          {block.children.map((child, index) => <InlineView key={index} node={child} />)}
        </Tag>
      );
    }

    case "codeBlock":
      return <CodeBlockView language={block.language} code={block.code} />;

    case "list":
      return block.ordered ? (
        <ol className="list-decimal space-y-0.5 pl-5">
          {block.items.map((item, index) => (
            <li key={index} className={cn(item.depth === 1 && "ml-4 list-none")}>
              {item.children.map((child, index) => <InlineView key={index} node={child} />)}
            </li>
          ))}
        </ol>
      ) : (
        <ul className="list-disc space-y-0.5 pl-5">
          {block.items.map((item, index) => (
            <li key={index} className={cn(item.depth === 1 && "ml-4 list-none")}>
              {item.children.map((child, index) => <InlineView key={index} node={child} />)}
            </li>
          ))}
        </ul>
      );

    case "quote":
      return (
        <blockquote className="border-l-2 border-border pl-2 text-muted-foreground">
          {block.children.map((child, index) => <InlineView key={index} node={child} />)}
        </blockquote>
      );

    case "table":
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr>
                {block.header.map((cell, index) => (
                  <th key={index} className="border-b px-1.5 py-1 text-left font-semibold">
                    {cell.map((child, index) => <InlineView key={index} node={child} />)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="border-b px-1.5 py-1 align-top">
                      {cell.map((child, index) => <InlineView key={index} node={child} />)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case "rule":
      return <hr className="border-border" />;
  }
}

function InlineView({ node }: { node: MDInline }): ReactNode {
  switch (node.type) {
    case "text":
      return <>{node.value}</>;
    case "code":
      return (
        <code className="bg-muted/60 rounded border border-border/60 px-1 py-px font-mono text-[0.92em]">
          {node.value}
        </code>
      );
    case "bold":
      return <strong className="font-semibold">{node.children.map((child, index) => <InlineView key={index} node={child} />)}</strong>;
    case "italic":
      return <em>{node.children.map((child, index) => <InlineView key={index} node={child} />)}</em>;
    case "link":
      return (
        <a
          href={node.href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary underline underline-offset-2 hover:opacity-80"
        >
          {node.children.map((child, index) => <InlineView key={index} node={child} />)}
        </a>
      );
  }
}

function CodeBlockView({ language, code }: { language: string; code: string }): ReactNode {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    const write = async () => {
      try {
        if (navigator.clipboard !== undefined) {
          await navigator.clipboard.writeText(code);
        } else {
          // The fallback: a detached textarea and the legacy command. Same result, no
          // clipboard permission needed — and it is the path jsdom tests exercise.
          const area = document.createElement("textarea");
          area.value = code;
          area.setAttribute("readonly", "true");
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          document.execCommand("copy");
          area.remove();
        }
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      } catch {
        // A refused copy is a refused copy: leave the button saying "Copy".
      }
    };
    void write();
  };

  return (
    <div data-testid="markdown-code" className="overflow-hidden rounded-md border">
      <div className="bg-muted/50 flex items-center justify-between border-b px-2 py-1">
        <span className="text-muted-foreground font-mono text-[10.5px]">{language.length > 0 ? language : "code"}</span>
        <button
          type="button"
          data-testid="markdown-code-copy"
          onClick={copy}
          aria-label={copied ? "Copied" : "Copy code"}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[10.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {copied ? <Check aria-hidden="true" className="size-3" /> : <Copy aria-hidden="true" className="size-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="bg-muted/30 max-h-72 overflow-auto p-2 font-mono text-[11.5px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}
