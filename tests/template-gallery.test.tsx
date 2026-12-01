// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TemplateGallery } from "../src/ui/template-gallery";
import { TEMPLATES } from "../src/ui/templates";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(onCreate = vi.fn()): typeof onCreate {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<TemplateGallery onCreate={onCreate} />));
  return onCreate;
}

describe("TemplateGallery pagination", () => {
  it("shows six templates per page and navigates to the remaining templates", () => {
    mount();
    expect(container!.querySelectorAll('[data-testid="template-card"]')).toHaveLength(6);
    expect(container!.querySelector('[data-testid="template-page-1"]')?.getAttribute("aria-current")).toBe("page");
    expect((container!.querySelector('[data-testid="template-page-previous"]') as HTMLButtonElement).disabled).toBe(true);

    act(() => (container!.querySelector('[data-testid="template-page-next"]') as HTMLButtonElement).click());
    expect(container!.querySelectorAll('[data-testid="template-card"]')).toHaveLength(4);
    expect(container!.querySelector('[data-testid="template-page-2"]')?.getAttribute("aria-current")).toBe("page");
    expect((container!.querySelector('[data-testid="template-page-next"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it("preserves template selection and resets pagination when category changes", () => {
    const onCreate = mount();
    act(() => (container!.querySelector('[data-testid="template-page-next"]') as HTMLButtonElement).click());
    const selected = container!.querySelector<HTMLButtonElement>(`[data-testid="template-create-${TEMPLATES[6]!.id}"]`)!;
    act(() => selected.click());
    expect(onCreate).toHaveBeenCalledWith(TEMPLATES[6]);

    act(() => (container!.querySelector('[data-testid="template-category-landing-pages"]') as HTMLButtonElement).click());
    expect(container!.querySelectorAll('[data-testid="template-card"]')).toHaveLength(2);
    expect(container!.querySelector('[data-testid="template-page-next"]')).toBeNull();
  });
});
