/**
 * The template gallery (UI PRD §4.5).
 *
 * A category strip and a grid of cards, both rendered from the data in
 * `templates.ts` — this file holds no template of its own. Filtering is local state:
 * one click re-filters the same array, and "All" is the first category so the gallery
 * opens showing everything.
 *
 * "Create from template" creates the project immediately (the scaffold is real and
 * cheap) and hands the flow to the caller, which navigates to the workspace and puts the
 * template's prompt in the composer — pre-filled, *not* auto-submitted (§4.4's rule, and
 * the right one: a template prompt is a starting point to edit, not an instruction the
 * user asked to run).
 */

import { useState, type ReactNode } from "react";

import { Button } from "@/ui/components/button";
import { frameworkLabel, TEMPLATES, TEMPLATE_CATEGORIES, templatesInCategory, type TemplateCategory, type TemplateDef } from "@/ui/templates";
import { cn } from "@/lib/utils";

export interface TemplateGalleryProps {
  /** The category shown first. Tests pin it so the open state is assertable. */
  initialCategory?: TemplateCategory;
  onCreate: (template: TemplateDef) => void;
  disabled?: boolean;
  /** The word on the card's action, so tests and callers agree on the affordance. */
  actionLabel?: string;
  className?: string;
}

export function TemplateGallery({
  initialCategory = "All",
  onCreate,
  disabled = false,
  actionLabel = "Use template",
  className,
}: TemplateGalleryProps): ReactNode {
  const [category, setCategory] = useState<TemplateCategory>(initialCategory);
  const [page, setPage] = useState(1);
  const visible = templatesInCategory(category);
  const pageSize = 6;
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const pageItems = visible.slice((page - 1) * pageSize, page * pageSize);
  const selectCategory = (next: TemplateCategory): void => {
    setCategory(next);
    setPage(1);
  };

  return (
    <section
      data-testid="template-gallery"
      aria-label="Start from a template"
      className={cn("space-y-2", className)}
    >
      <div className="flex flex-wrap items-center gap-1">
        <h2 className="text-muted-foreground mr-1 text-[11px] font-semibold tracking-[0.1em] uppercase">
          Templates
        </h2>
        {TEMPLATE_CATEGORIES.map((candidate) => {
          const selected = candidate === category;
          return (
            <button
              key={candidate}
              type="button"
              data-testid={`template-category-${candidate.toLowerCase().replace(/\s+/g, "-")}`}
              data-selected={selected ? "true" : "false"}
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => selectCategory(candidate)}
              className={cn(
                "min-h-[28px] rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                selected
                  ? "border-primary/50 bg-primary/10 text-foreground"
                  : "text-muted-foreground border-border hover:bg-muted/60",
              )}
            >
              {candidate}
            </button>
          );
        })}
      </div>

      <ul data-testid="template-grid" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {pageItems.map((template) => (
          <li
            key={template.id}
            data-testid="template-card"
            data-template={template.id}
            className="bg-card flex flex-col gap-1 rounded-[var(--radius-card)] border p-3 shadow-xs transition-shadow hover:shadow-md"
          >
            <div className="flex items-center justify-between gap-1">
              <h3 className="text-[13px] font-semibold">{template.name}</h3>
              <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
                {frameworkLabel(template.framework)}
              </span>
            </div>
            <p className="text-muted-foreground text-[12px] leading-snug">{template.description}</p>
            <div className="mt-auto pt-1.5">
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                data-testid={`template-create-${template.id}`}
                disabled={disabled}
                onClick={() => onCreate(template)}
              >
                {actionLabel}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {pageCount > 1 ? (
        <nav aria-label="Template pages" className="flex items-center justify-center gap-1 pt-2">
          <button
            type="button"
            data-testid="template-page-previous"
            aria-label="Previous template page"
            disabled={page === 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            className="min-h-8 rounded-md border px-3 text-xs disabled:opacity-50"
          >
            Previous
          </button>
          {Array.from({ length: pageCount }, (_, index) => {
            const pageNumber = index + 1;
            return (
              <button
                key={pageNumber}
                type="button"
                data-testid={`template-page-${pageNumber}`}
                aria-label={`Template page ${pageNumber}`}
                aria-current={pageNumber === page ? "page" : undefined}
                onClick={() => setPage(pageNumber)}
                className={cn(
                  "min-h-8 min-w-8 rounded-md border text-xs",
                  pageNumber === page ? "bg-primary/10 border-primary/50" : "",
                )}
              >
                {pageNumber}
              </button>
            );
          })}
          <button
            type="button"
            data-testid="template-page-next"
            aria-label="Next template page"
            disabled={page === pageCount}
            onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
            className="min-h-8 rounded-md border px-3 text-xs disabled:opacity-50"
          >
            Next
          </button>
          <span className="sr-only" aria-live="polite">Page {page} of {pageCount}</span>
        </nav>
      ) : null}
      {visible.length === 0 ? (
        <p className="text-muted-foreground text-[12px]">No templates in this category yet.</p>
      ) : null}
      {/* The catalogue size is printed once, quietly: it says the grid is data-driven
          without repeating what the cards above already show. */}
      <p className="text-muted-foreground sr-only">
        {String(TEMPLATES.length)} templates across {String(TEMPLATE_CATEGORIES.length - 1)} categories.
      </p>
    </section>
  );
}
