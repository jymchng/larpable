import { describe, expect, it } from "vitest";

import {
  frameworkLabel,
  frameworkLabelForTemplate,
  TEMPLATE_CATEGORIES,
  templateById,
  templatesInCategory,
  TEMPLATES,
} from "../src/ui/templates";
import { SUGGESTED_PROMPTS } from "../src/ui/suggestions";
import { FRAMEWORKS } from "../src/runtime/scaffold";

describe("template catalogue", () => {
  it("is data-driven and covers the PRD's categories", () => {
    expect(TEMPLATE_CATEGORIES[0]).toBe("All");
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(8);
    for (const template of TEMPLATES) {
      expect(TEMPLATE_CATEGORIES).toContain(template.category);
      // §4.5: a template must correspond to an actual scaffold. Every entry names one of
      // the frameworks `src/runtime/scaffold.ts` can actually write.
      expect(FRAMEWORKS).toContain(template.framework);
    }
  });

  it("has unique ids, names, prompts and a prompt worth sending", () => {
    const ids = new Set(TEMPLATES.map((template) => template.id));
    expect(ids.size).toBe(TEMPLATES.length);
    for (const template of TEMPLATES) {
      expect(template.prompt.trim().length).toBeGreaterThan(20);
      expect(template.description.trim().length).toBeGreaterThan(0);
    }
  });

  it("filters by category and answers 'All' with everything", () => {
    expect(templatesInCategory("All")).toEqual(TEMPLATES);
    const landing = templatesInCategory("Landing Pages");
    expect(landing.length).toBeGreaterThan(0);
    for (const template of landing) expect(template.category).toBe("Landing Pages");
  });

  it("looks templates up by id, and unknown ids are null rather than a crash", () => {
    expect(templateById("saas-landing")?.name).toBe("SaaS Landing Page");
    expect(templateById("does-not-exist")).toBeNull();
  });

  it("names the frameworks a card advertises", () => {
    expect(frameworkLabel("react-ts")).toBe("React + TypeScript");
    expect(frameworkLabel("vanilla")).toBe("HTML + CSS + JS");
    // Stored projects carry a template *name*: the default starter is `vite`.
    expect(frameworkLabelForTemplate("vite")).toBe("React + TypeScript");
    expect(frameworkLabelForTemplate("vue")).toBe("Vue");
    expect(frameworkLabelForTemplate("mystery")).toBe("mystery");
  });
});

describe("suggested prompts", () => {
  it("fills the composer without submitting, so each needs a full prompt", () => {
    expect(SUGGESTED_PROMPTS.length).toBeGreaterThanOrEqual(4);
    const ids = new Set(SUGGESTED_PROMPTS.map((suggestion) => suggestion.id));
    expect(ids.size).toBe(SUGGESTED_PROMPTS.length);
    for (const suggestion of SUGGESTED_PROMPTS) {
      expect(suggestion.label.length).toBeLessThanOrEqual(32);
      expect(suggestion.prompt.trim().length).toBeGreaterThan(20);
    }
  });
});
