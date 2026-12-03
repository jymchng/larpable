// @vitest-environment jsdom
/** The two hosts of the one Composer: the landing PromptComposer and the workspace ChatPanel. */

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EMPTY_DRAFT, type ComposerDraft, type ComposerSubmission } from "../../src/composer/types";
import { initialChat } from "../../src/ui/chat";
import { ChatPanel } from "../../src/ui/chat-panel";
import { PromptComposer, type ComposerBinding } from "../../src/ui/prompt-composer";
import { all, byTestId, click, mount, press, q, typeInto, unmount } from "./helpers";

afterEach(() => unmount());

function useBinding(sent: ComposerSubmission[], extra: Partial<ComposerBinding> = {}): ComposerBinding {
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  return { draft, onDraftChange: setDraft, onSubmit: (submission) => void sent.push(submission), projectKey: "p1", ...extra };
}

describe("PromptComposer with a binding", () => {
  it("renders the full hero Composer with the landing test ids and structured submissions", () => {
    const sent: ComposerSubmission[] = [];
    function Host() {
      return <PromptComposer testId="landing-composer" size="hero" composer={useBinding(sent)} />;
    }
    mount(<Host />);
    expect(byTestId("landing-composer").dataset.variant).toBe("hero");
    expect(byTestId("composer-mode")).not.toBeNull();
    const input = byTestId<HTMLTextAreaElement>("landing-composer-input");
    typeInto(input, "a bakery site");
    click(byTestId("landing-composer-submit"));
    expect(sent).toEqual([{ text: "a bakery site", attachments: [], mode: "agent" }]);
    // Identical to the workspace composer: a send icon button (no "Create" words), no small print.
    expect(byTestId("landing-composer").textContent).not.toContain("Enter for a new line");
    expect(byTestId("landing-composer-submit").textContent).toBe("");
    expect(byTestId("landing-composer-submit").getAttribute("aria-label")).toBe("Create the website");
    expect(byTestId("composer-attach")).not.toBeNull();
    expect(byTestId("composer-dropzone").className).toContain("rounded-xl border");
  });
});

describe("ChatPanel", () => {
  it("renders the shared Composer from a binding, with Stop and queueing while running", () => {
    const sent: ComposerSubmission[] = [];
    const stop = vi.fn();
    function Host() {
      return (
        <ChatPanel
          state={{ ...initialChat(), running: true }}
          onSend={() => undefined}
          onStop={() => undefined}
          unavailableReason={null}
          composer={useBinding(sent, { onStop: stop, host: { openFiles: () => undefined } })}
        />
      );
    }
    mount(<Host />);
    const input = byTestId<HTMLTextAreaElement>("chat-input");
    expect(input.id).toBe("chat-prompt");
    click(byTestId("chat-stop"));
    expect(stop).toHaveBeenCalledOnce();
    typeInto(input, "then a footer");
    press(input, "Enter", { ctrlKey: true });
    expect(sent.map((item) => item.text)).toEqual(["then a footer"]);
    typeInto(input, "/");
    const names = all("chat-slash-suggestions").flatMap((menu) => Array.from(menu.querySelectorAll('[role="option"]')).map((option) => option.textContent?.split(" ")[0]));
    expect(names).toContain("/files");
    expect(names).not.toContain("/terminal");
  });

  it("maps the text-only host's slash owner onto registry actions, and gates prompt commands by mode", () => {
    const dispatched: string[] = [];
    const sent: string[] = [];
    mount(<ChatPanel state={initialChat()} onSend={(text) => sent.push(text)} onStop={() => undefined} unavailableReason={null} onSlashCommand={(command) => dispatched.push(command.id)} />);
    const input = byTestId<HTMLTextAreaElement>("chat-input");
    typeInto(input, "/");
    const names = Array.from(document.querySelectorAll('[data-testid="chat-slash-suggestions"] [role="option"]')).map((option) => option.textContent?.split(" ")[0]);
    expect(names).toEqual(expect.arrayContaining(["/fix", "/test", "/build", "/files", "/terminal", "/preview", "/settings", "/clear"]));
    expect(names).not.toContain("/plan");
    expect(names).not.toContain("/review");
    for (const command of ["files", "terminal", "preview", "build", "settings", "clear"]) {
      typeInto(input, `/${command}`);
      press(input, "Enter", { ctrlKey: true });
    }
    expect(dispatched).toEqual(["files", "terminal", "preview", "build", "settings", "clear"]);
    typeInto(input, "/test");
    press(input, "Enter", { ctrlKey: true });
    expect(sent[0]).toContain("Run the project's relevant tests.");
    expect(q('[data-testid="composer-attach"]')).toBeNull();
  });
});
