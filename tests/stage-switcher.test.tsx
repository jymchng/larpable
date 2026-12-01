// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { PANE_STAGES, STAGE_HINT, STAGE_LABEL, type PaneStage } from "../src/ui/stage";
import { StageSwitcher } from "../src/ui/stage-switcher";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("StageSwitcher", () => {
  it("renders and activates every typed stage with an accessible name and panel relationship", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    function Harness() {
      const [stage, setStage] = useState<PaneStage>("agent");
      return <StageSwitcher stage={stage} onChange={setStage} />;
    }

    act(() => root!.render(<Harness />));

    for (const stage of PANE_STAGES) {
      const button = container!.querySelector<HTMLButtonElement>(`[data-testid="stage-tab-${stage}"]`);
      expect(button, `${stage} stage button exists`).not.toBeNull();
      expect(button!.textContent).toContain(STAGE_LABEL[stage]);
      expect(button!.getAttribute("aria-label")).toBe(STAGE_HINT[stage]);
      expect(button!.getAttribute("aria-controls")).toBeTruthy();
      act(() => button!.click());
      expect(button!.getAttribute("aria-pressed")).toBe("true");
    }
  });
});
