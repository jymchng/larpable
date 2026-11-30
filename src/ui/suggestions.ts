/**
 * The landing page's suggested prompts (UI PRD §4.4).
 *
 * Clicking a suggestion fills the composer; it does not submit (§4.4: "Do not automatically
 * submit unless explicitly configured"). The labels are short because they render as chips;
 * the prompts are the words the agent actually receives, so each one is a complete,
 * buildable instruction rather than a topic.
 */

export interface SuggestedPrompt {
  id: string;
  label: string;
  prompt: string;
}

export const SUGGESTED_PROMPTS: readonly SuggestedPrompt[] = [
  {
    id: "saas-landing",
    label: "SaaS landing page",
    prompt:
      "Build a modern SaaS landing page with a hero, three features, pricing and a footer.",
  },
  {
    id: "analytics-dashboard",
    label: "Analytics dashboard",
    prompt:
      "Create an analytics dashboard with KPI cards, a chart and a recent-activity table.",
  },
  {
    id: "storefront",
    label: "E-commerce storefront",
    prompt:
      "Build an e-commerce storefront with a product grid, category filters and a cart drawer.",
  },
  {
    id: "portfolio",
    label: "Personal portfolio",
    prompt:
      "Create a personal portfolio with a bio, selected projects and contact links.",
  },
  {
    id: "restaurant",
    label: "Restaurant website",
    prompt:
      "Design a restaurant website with a menu, opening hours and a reservation call to action.",
  },
  {
    id: "admin-panel",
    label: "Admin dashboard",
    prompt:
      "Build an admin dashboard with a searchable users table, status badges and filters.",
  },
];
