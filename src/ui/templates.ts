/**
 * The template gallery's data.
 *
 * UI PRD §4.5 asks for a template discovery experience that is *data-driven rather than
 * hardcoded into individual UI components*, and — this is the load-bearing sentence —
 * "a template must correspond to an actual scaffold or supported starting project".
 *
 * The scaffolds that actually exist are in `src/runtime/scaffold.ts`: React + TypeScript
 * + Vite (the default), Vue, Svelte and plain HTML/CSS/JS. Every entry below names one of
 * those four frameworks, so "Create from template" always produces a project the build
 * manager can build and the preview can serve. Nothing here invents a template the
 * runtime cannot write; a card that scaffolds a broken project would be worse than no
 * card. (The gallery prompts are *starting instructions* for the agent, not generators:
 * the project starts from the real scaffold, and the prompt steers what the agent builds
 * on top of it.)
 */

import type { Framework } from "@/runtime/scaffold";

/** The gallery categories, in display order (UI PRD §4.5). */
export const TEMPLATE_CATEGORIES = [
  "All",
  "Landing Pages",
  "SaaS",
  "Dashboards",
  "E-commerce",
  "Portfolios",
  "Blogs",
  "Documentation",
] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export interface TemplateDef {
  /** Stable id, used in project names and tests. */
  id: string;
  name: string;
  description: string;
  category: Exclude<TemplateCategory, "All">;
  /** The scaffold this template actually writes (`src/runtime/scaffold.ts`). */
  framework: Framework;
  /** The instruction the composer is pre-filled with when the template is chosen. */
  prompt: string;
}

export const TEMPLATES: readonly TemplateDef[] = [
  {
    id: "saas-landing",
    name: "SaaS Landing Page",
    description: "Hero, feature grid, pricing and a call to action — the classic product page.",
    category: "Landing Pages",
    framework: "react-ts",
    prompt:
      "Build a modern SaaS landing page: a hero with a headline and call to action, a three-column feature grid, a pricing section with three tiers, and a footer. Keep it responsive.",
  },
  {
    id: "product-launch",
    name: "Product Launch",
    description: "One-screen launch page with a waitlist form and social proof.",
    category: "Landing Pages",
    framework: "vanilla",
    prompt:
      "Build a product launch page: a full-height hero, an email waitlist form (front-end only), logos of trusted companies, and a short FAQ.",
  },
  {
    id: "analytics-dashboard",
    name: "Analytics Dashboard",
    description: "KPI cards, a chart area and a recent-activity table.",
    category: "Dashboards",
    framework: "react-ts",
    prompt:
      "Build an analytics dashboard with four KPI cards, a line chart area using inline SVG, a filterable recent-activity table, and a sidebar navigation. Use placeholder data.",
  },
  {
    id: "admin-panel",
    name: "Admin Panel",
    description: "Table-driven admin with search, filters and row actions.",
    category: "Dashboards",
    framework: "react-ts",
    prompt:
      "Build an admin panel: a searchable, sortable users table with status badges, a details drawer, and a top bar with filters.",
  },
  {
    id: "storefront",
    name: "E-commerce Storefront",
    description: "Product grid, category filters and a cart drawer.",
    category: "E-commerce",
    framework: "react-ts",
    prompt:
      "Build an e-commerce storefront: a header with a cart button, a product grid with images and prices, category filter chips, and a cart drawer with quantities and a total.",
  },
  {
    id: "menu-site",
    name: "Restaurant Site",
    description: "Menu, hours, location and a reservation call to action.",
    category: "E-commerce",
    framework: "vue",
    prompt:
      "Build a restaurant website: a menu section grouped by course, opening hours, a photo banner, and a reservation phone call to action.",
  },
  {
    id: "portfolio",
    name: "Personal Portfolio",
    description: "About, selected work and contact — for designers and developers.",
    category: "Portfolios",
    framework: "react-ts",
    prompt:
      "Build a personal portfolio: a short bio, a grid of six selected projects with tags, a skills list, and contact links. Dark, minimal, typography-led.",
  },
  {
    id: "dev-portfolio",
    name: "Developer Portfolio",
    description: "Monospace-led one-pager with projects and an experience timeline.",
    category: "Portfolios",
    framework: "vanilla",
    prompt:
      "Build a developer portfolio one-pager: monospace headings, an experience timeline, three case studies, and a GitHub link footer.",
  },
  {
    id: "blog",
    name: "Blog",
    description: "Article list with dates, tags and a reading layout.",
    category: "Blogs",
    framework: "svelte",
    prompt:
      "Build a blog front page: a featured post, a list of posts with dates and tags, and an about blurb. Include a clean article reading layout for one sample post.",
  },
  {
    id: "docs",
    name: "Documentation Site",
    description: "Sidebar navigation, prose pages and code blocks.",
    category: "Documentation",
    framework: "react-ts",
    prompt:
      "Build a documentation site: a left sidebar with sections, a prose page with headings and inline code, a code block with a copy button, and a search field in the top bar.",
  },
];

/** The templates in one category ("All" returns every template, gallery order). */
export function templatesInCategory(category: TemplateCategory): readonly TemplateDef[] {
  if (category === "All") return TEMPLATES;
  return TEMPLATES.filter((template) => template.category === category);
}

/** A template by id, or null — URLs and tests ask for ids that may not exist. */
export function templateById(id: string): TemplateDef | null {
  return TEMPLATES.find((template) => template.id === id) ?? null;
}

/** Human words for the framework a template scaffolds, for the card's technology line. */
export function frameworkLabel(framework: Framework): string {
  switch (framework) {
    case "react-ts":
      return "React + TypeScript";
    case "vue":
      return "Vue";
    case "svelte":
      return "Svelte";
    case "vanilla":
      return "HTML + CSS + JS";
  }
}

/**
 * Human words for the template a *stored project* was created from.
 *
 * Metadata keeps a template name, not a framework: the default starter is `vite` (the
 * workspace's own starter tree), the gallery's names are the scaffold frameworks, and a
 * project restored from an older build can carry anything. Known names get their label;
 * anything else is printed as itself rather than as a guess.
 */
export function frameworkLabelForTemplate(template: string): string {
  switch (template) {
    case "vite":
    case "react-ts":
      return frameworkLabel("react-ts");
    case "vue":
      return frameworkLabel("vue");
    case "svelte":
      return frameworkLabel("svelte");
    case "vanilla":
      return frameworkLabel("vanilla");
    default:
      return template;
  }
}
