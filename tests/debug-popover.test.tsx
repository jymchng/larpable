/**
 * The debug popover: closed by default, named, and holding the facts that used to be a band.
 *
 * User request, the session after the machine learned to boot itself: "Put all the above in the
 * debug popover, change the debug information into a popover, make it more concise" \u2014 where
 * "the above" was the six facts the status bar painted across the window (Linux, runtime,
 * project, build, Netlify, preview).
 *
 * This is a *static-markup* test, which is the only layer this suite has for layout: the real
 * Escape / press-outside / focus behaviour belongs to `Popover` and is measured in Chromium by
 * `bun run acceptance:debug` and `bun run acceptance:popover`. What can be asserted here is the
 * thing a refactor would silently undo: the popover is a *summary* — environment sentence,
 * support verdict, requirements — with a link to System Status, and it no longer embeds the
 * status-facts list, the machine controls or the image line that now live on their one page.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { describeEnvironment, INITIAL_ENVIRONMENT } from "../src/env/status";
import { evaluateSupport } from "../src/env/support";
import { Dashboard, DEBUG_POPOVER_ID } from "../src/ui/dashboard";

const supported = evaluateSupport({
  crossOriginIsolated: true,
  jspi: true,
  sharedArrayBuffer: true,
});

/** The environment state the popover's sentence summarises: everything up, nothing built. */
const FACTS_ENVIRONMENT = {
  status: "ready" as const,
  runtime: "node (guest shim)",
  distro: "debian",
  cpus: 4,
  memoryMiB: 2048,
  error: null,
};

/** A literal string as a regular expression, for counting how often a sentence was rendered. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function render(options: { support?: typeof supported; onOpenStatus?: () => void } = {}): string {
  return renderToStaticMarkup(
    <Dashboard
      version="9.9.9"
      support={options.support ?? supported}
      environment={FACTS_ENVIRONMENT}
      {...(options.onOpenStatus !== undefined ? { onOpenStatus: options.onOpenStatus } : {})}
    />,
  );
}

/** Everything after the surface's opening tag, so "inside the popover" is not a guess. */
function surface(html: string): string {
  const start = html.indexOf(`id="${DEBUG_POPOVER_ID}"`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start);
}

describe("the debug popover", () => {
  it("is closed by default, hidden, and still in the DOM so aria-controls resolves", () => {
    const html = render();

    expect(html).toMatch(new RegExp(`id="${DEBUG_POPOVER_ID}"[^>]*data-state="closed"`));
    expect(html).toMatch(new RegExp(`id="${DEBUG_POPOVER_ID}"[^>]*class="[^"]*\\bhidden\\b`));
    expect(html).toMatch(/data-testid="diagnostics-toggle"[^>]*aria-expanded="false"/);
  });

  it("carries an accessible name from its own visible title", () => {
    const html = render();

    expect(html).toMatch(new RegExp(`id="${DEBUG_POPOVER_ID}"[^>]*role="dialog"`));
    expect(html).toContain(`aria-labelledby="${DEBUG_POPOVER_ID}-heading"`);
    expect(html).toContain(`id="${DEBUG_POPOVER_ID}-heading"`);
    expect(html).toContain(">Debug</h2>");
    // Not modal: the conversation behind it stays readable, and nothing is trapped.
    expect(html).toContain('aria-modal="false"');
  });

  it("is a summary and a link: the status facts render once, on System Status", () => {
    const html = render({ onOpenStatus: () => undefined });
    const panel = surface(html);

    // The sentence and the verdict stay (they are the summary the user asked for)…
    expect(panel).toContain('data-testid="environment-verdict"');
    expect(panel).toContain('data-testid="requirements-status"');
    // …but the seven-row facts list does not: its one home is the System Status page, and
    // a second copy here was the duplication the IA remediation exists to delete.
    expect(html).not.toContain('data-testid="status-facts"');
    // The link is the way through to the full report.
    expect(panel).toContain('data-testid="debug-open-system-status"');
    expect(panel).toContain("Open System Status");
  });

  it("shows the environment sentence and the support verdict as rows inside the surface", () => {
    const html = render();
    const panel = surface(html);
    const sentence = describeEnvironment(FACTS_ENVIRONMENT);

    // The sentence the user quoted ("Linux: Ready | Distro: debian | Runtime: … | CPUs: 2 |
    // Memory: 1024 MiB") is rendered for real, not only in the hidden live region.
    expect(panel).toContain(">Environment<");
    expect(panel).toContain(sentence);
    // ...as the row's own text, in the `dd` beside its label. There is no `title` repeating it:
    // the `dd` wraps rather than truncating, so a native tooltip could only repeat what is
    // already on screen — and would make the sentence appear three times in the markup instead
    // of the two the "only other copy" test below counts.
    expect(panel).toMatch(/<dd[^>]*>Linux: Ready \| Distro: debian/);
    expect(panel).not.toMatch(/data-testid="environment-sentence"[^>]*title=/);
    // The verdict the header badge used to carry, in words, with its tone as data.
    expect(panel).toContain('data-testid="support-verdict" data-ok="true"');
    expect(panel).toContain("Kernel can boot");
    // The version and the requirements dot live here too.
    expect(panel).toContain('data-testid="app-version">v9.9.9<');
    expect(panel).toContain('data-testid="requirements-status"');
  });

  it("says the kernel cannot boot, in the same row, when a requirement is missing", () => {
    const partial = evaluateSupport({
      crossOriginIsolated: false,
      jspi: true,
      sharedArrayBuffer: false,
    });
    const panel = surface(render({ support: partial }));

    expect(panel).toContain('data-testid="support-verdict" data-ok="false"');
    expect(panel).toContain("this browser cannot boot the kernel");
    // Said once: the requirements line no longer repeats the verdict beside the count.
    expect(panel.match(/this browser cannot boot the kernel/g)).toHaveLength(1);
  });

  it("keeps the sentence out of the layout: the only other copy is the sr-only live region", () => {
    const html = render();
    const sentence = describeEnvironment(FACTS_ENVIRONMENT);

    // Two copies exist, and both are accounted for: the popover row above, and the hidden
    // region a screen reader hears while the popover is closed.
    expect(html.match(new RegExp(escapeRegExp(sentence), "g"))).toHaveLength(2);
    expect(html).toMatch(
      /<span data-testid="environment-summary" aria-live="polite" class="sr-only">/,
    );
    const summary = html.slice(html.indexOf('data-testid="environment-summary"'));
    expect(summary).toContain(sentence);
    // Nothing visible outside the header: no footer band, no status bar.
    expect(html).not.toContain("<footer");
    expect(html).not.toContain('data-testid="status-bar"');
  });

  it("holds exactly one copy of the version and the dot: neither is left in the header", () => {
    const html = render();

    // Moving the version and the green dot into the popover is two claims, and the popover-side
    // one is the easy half: `panel` above would still contain both if a second copy sat beside
    // the wordmark. Count them page-wide, the way the status facts above are counted.
    for (const testId of ["app-version", "requirements-status"]) {
      expect(html.match(new RegExp(`data-testid="${testId}"`, "g"))).toHaveLength(1);
      expect(html.indexOf(`data-testid="${testId}"`)).toBeGreaterThan(
        html.indexOf(`id="${DEBUG_POPOVER_ID}"`),
      );
    }
  });

  it("keeps the machine's operations out: their one home is System Status", () => {
    const panel = surface(render());

    // Boot, self-test and shutdown are operations, not chrome — the IA remediation gives
    // them one destination, and the debug popover carries neither the controls nor the
    // compact environment card anymore.
    for (const testId of ["boot-button", "self-test-button", "shutdown-button"]) {
      expect(panel).not.toContain(`data-testid="${testId}"`);
    }
    expect(panel).not.toContain('data-testid="environment-panel"');
  });

  it("states the requirements as one line, with the three checks in the detail", () => {
    const html = render();

    expect(html).toContain('data-testid="requirements-summary"');
    // One line: the count, not three tick rows.
    expect(html).toContain(">3/3 met<");
    expect(html).not.toContain("(supported)");
    expect(html).not.toContain("(unsupported)");
    // The per-check answers are not lost, they are in the line's tooltip and the dot's name.
    expect(html).toContain("WebAssembly JSPI: available");
    expect(html).toContain("Cross-origin isolation: isolated");
    expect(html).toContain("SharedArrayBuffer: available");
  });

  it("keeps the one-line requirement answer honest when a check is missing", () => {
    const partial = evaluateSupport({ crossOriginIsolated: false, jspi: true, sharedArrayBuffer: false });
    const panel = surface(render({ support: partial }));

    expect(panel).toContain(">1/3 met<");
    expect(panel).toContain("WebAssembly JSPI: available");
    expect(panel).toContain("Cross-origin isolation: not isolated");
    expect(panel).toContain("SharedArrayBuffer: missing");
    // The problems themselves are listed once, under the line, rather than repeated by the
    // compact boot card inside the same popover.
    expect(panel).toContain('data-testid="requirement-problems"');
    expect(panel).toContain("WebAssembly JSPI");
    expect(panel).not.toContain('data-testid="support-problems"');
  });

  it("leaves the Linux image to System Status, which names it next to the machine", () => {
    const panel = surface(render());

    expect(panel).not.toContain("Linux image");
  });
});
