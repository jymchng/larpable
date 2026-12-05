// @vitest-environment jsdom
/**
 * The Skills tab: the user's standing instructions, and the controls for them — add, edit,
 * on/off, delete — plus the two honesty rules this view exists for:
 *
 * - an over-long instruction is *refused*, never silently shortened (no service call happens);
 * - a saved-but-not-in-the-prompt skill is called out on its row, and a refusal to enable one is
 *   shown rather than swallowed.
 */

import { act } from "react";
import { describe, expect, it } from "vitest";

import { ConnectorError } from "../../src/connectors/core/errors";
import { SKILL_LIMITS } from "../../src/connectors/core/types";
import { ConnectorsPage } from "../../src/connectors/ui/connectors-page";
import { createFakeService } from "./fake-service";
import { byTestId, click, flush, mountWithService, q, qa, text, type } from "./dom";

function skill(id: string, extra: Partial<{ name: string; description: string; instructions: string; enabled: boolean }> = {}) {
  return {
    id,
    name: `Skill ${id}`,
    description: "",
    instructions: `Follow ${id}.`,
    enabled: true,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...extra,
  };
}

/** Mount the Connectors page and land on the Skills tab. */
function openSkills(snapshot: Parameters<typeof createFakeService>[0] = {}) {
  const service = createFakeService(snapshot);
  mountWithService(service, <ConnectorsPage now={() => 2_000} />);
  click(byTestId("connectors-tab-skills"));
  return service;
}

describe("the Skills tab", () => {
  it("is the fourth tab, labelled Skills, and opens its own panel", () => {
    const service = createFakeService();
    mountWithService(service, <ConnectorsPage />);
    // Nothing is saved yet, so the tab shows its bare label (counts only appear when > 0).
    expect(text(byTestId("connectors-tab-skills"))).toBe("Skills");
    click(byTestId("connectors-tab-skills"));
    expect(byTestId("connectors-panel").getAttribute("data-tab")).toBe("skills");
    expect(byTestId("skills-panel")).toBeTruthy();
    expect(byTestId("connectors-tab-skills").getAttribute("aria-selected")).toBe("true");
  });

  it("shows an empty state whose button opens the add dialog", () => {
    openSkills();
    expect(byTestId("skills-empty")).toBeTruthy();
    expect(text(byTestId("skills-empty"))).toContain("No skills yet");
    click(byTestId("skill-add-empty"));
    expect(byTestId("skill-dialog")).toBeTruthy();
  });

  it("adds a skill with the typed name and instructions, and lists it", async () => {
    const service = openSkills();
    click(byTestId("skill-add"));
    type(byTestId("skill-name"), "Conventional commits");
    type(byTestId("skill-instructions"), "Write commit messages in the imperative mood.");
    click(byTestId("skill-submit"));
    await flush();

    expect(service.addSkill).toHaveBeenCalledTimes(1);
    expect(service.addSkill).toHaveBeenCalledWith({
      name: "Conventional commits",
      description: "",
      instructions: "Write commit messages in the imperative mood.",
      enabled: true,
    });
    // The fake updates its snapshot, so the row is there now.
    expect(q('[data-testid="skill-dialog"]')).toBeNull();
    expect(text(byTestId("skill-list"))).toContain("Conventional commits");
    expect(qa('[data-testid="skill-row"]')).toHaveLength(1);
  });

  it("refuses to submit an empty name or empty instructions, without calling the service", async () => {
    const service = openSkills();
    click(byTestId("skill-add"));
    click(byTestId("skill-submit"));
    await flush();

    expect(service.addSkill).not.toHaveBeenCalled();
    expect(text()).toContain("Give the skill a name.");
    expect(text(byTestId("skill-instructions-error"))).toContain("Write the instructions");
    // The dialog stays open so the user can fix it.
    expect(byTestId("skill-dialog")).toBeTruthy();
  });

  it("refuses over-long instructions rather than truncating them, and does not save", async () => {
    const service = openSkills();
    click(byTestId("skill-add"));
    type(byTestId("skill-name"), "Too long");
    const long = "x".repeat(SKILL_LIMITS.instructionsLength + 1);
    type(byTestId("skill-instructions"), long);

    // Before submitting, the counter already shows the budget is blown.
    const counter = byTestId("skill-instructions-count");
    expect(counter.getAttribute("data-over")).toBe("true");
    expect(text(counter)).toBe(`${String(long.length)} / ${String(SKILL_LIMITS.instructionsLength)}`);
    // Nothing was cut: the field still holds every character the user typed.
    expect((byTestId("skill-instructions") as HTMLTextAreaElement).value).toHaveLength(long.length);

    click(byTestId("skill-submit"));
    await flush();

    expect(service.addSkill).not.toHaveBeenCalled();
    const shown = byTestId("skill-instructions-error");
    expect(shown.getAttribute("role")).toBe("alert");
    expect(text(shown)).toContain(String(SKILL_LIMITS.instructionsLength));
    expect(text(shown)).toContain("Shorten it rather than have it silently cut");
    expect(byTestId("skill-dialog")).toBeTruthy();
    // And still nothing was truncated behind the scenes.
    expect((byTestId("skill-instructions") as HTMLTextAreaElement).value).toHaveLength(long.length);
  });

  it("edits a seeded skill: prefilled fields, and the new name reaches updateSkill", async () => {
    const service = openSkills({
      skills: [skill("s1", { name: "House tone", instructions: "Be brief and concrete." })],
    });
    click(byTestId("skill-edit-s1"));
    expect((byTestId("skill-name") as HTMLInputElement).value).toBe("House tone");
    expect((byTestId("skill-instructions") as HTMLTextAreaElement).value).toBe("Be brief and concrete.");

    type(byTestId("skill-name"), "House voice");
    click(byTestId("skill-submit"));
    await flush();

    expect(service.updateSkill).toHaveBeenCalledTimes(1);
    expect(service.updateSkill).toHaveBeenCalledWith("s1", expect.objectContaining({ name: "House voice" }));
    expect(service.addSkill).not.toHaveBeenCalled();
    expect(text(byTestId("skill-list"))).toContain("House voice");
  });

  it("toggles a skill off through its switch", async () => {
    const service = openSkills({ skills: [skill("s1", { enabled: true })] });
    const toggle = byTestId("skill-toggle-s1");
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    click(toggle);
    await flush();

    expect(service.setSkillEnabled).toHaveBeenCalledTimes(1);
    expect(service.setSkillEnabled).toHaveBeenCalledWith("s1", false);
    expect(byTestId("skill-toggle-s1").getAttribute("aria-checked")).toBe("false");
  });

  it("asks before deleting, and only then calls removeSkill", async () => {
    const service = openSkills({ skills: [skill("s1", { name: "House tone" })] });
    click(byTestId("skill-delete-s1"));
    expect(text(byTestId("delete-skill-dialog"))).toContain("Delete House tone?");
    expect(service.removeSkill).not.toHaveBeenCalled();

    click(byTestId("delete-skill-dialog-confirm"));
    await flush();

    expect(service.removeSkill).toHaveBeenCalledTimes(1);
    expect(service.removeSkill).toHaveBeenCalledWith("s1");
    expect(q('[data-testid="delete-skill-dialog"]')).toBeNull();
    expect(qa('[data-testid="skill-row"]')).toHaveLength(0);
  });

  it("calls out a skill that is saved but held back from the prompt — on that row only", () => {
    openSkills({
      skills: [skill("s1", { name: "Long one" }), skill("s2", { name: "Fine one" })],
      disabledSkills: [{ skillId: "s1", name: "Long one", reason: "Over budget." }],
    });

    const held = q('[data-testid="skill-row"][data-skill-id="s1"]')!;
    const fine = q('[data-testid="skill-row"][data-skill-id="s2"]')!;
    const warning = held.querySelector('[data-testid="skill-held-back"]');
    expect(warning).not.toBeNull();
    expect(text(warning)).toContain("Over budget.");
    expect(text(warning)).toContain("Saved, but not in the prompt");
    expect(fine.querySelector('[data-testid="skill-held-back"]')).toBeNull();
  });

  it("shows a refusal to enable a skill instead of swallowing it", async () => {
    const service = openSkills({ skills: [skill("s1", { enabled: false })] });
    (
      service.setSkillEnabled as unknown as { mockRejectedValueOnce: (error: unknown) => void }
    ).mockRejectedValueOnce(new ConnectorError("INVALID_ARGUMENTS", "Over budget."));

    click(byTestId("skill-toggle-s1"));
    await flush();

    const error = byTestId("skills-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(text(error)).toBe("Over budget.");
  });

  it("shows the service's own error in the dialog when saving fails", async () => {
    const service = openSkills();
    (
      service.addSkill as unknown as { mockRejectedValueOnce: (error: unknown) => void }
    ).mockRejectedValueOnce(new ConnectorError("INVALID_ARGUMENTS", "You can keep 20 skills."));

    click(byTestId("skill-add"));
    type(byTestId("skill-name"), "One too many");
    type(byTestId("skill-instructions"), "Do the thing.");
    click(byTestId("skill-submit"));
    await flush();

    expect(service.addSkill).toHaveBeenCalledTimes(1);
    const error = byTestId("skill-dialog-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(text(error)).toBe("You can keep 20 skills.");
    // Still open, so nothing the user typed is lost.
    expect(byTestId("skill-dialog")).toBeTruthy();
  });

  it("keeps the skill list in step with the snapshot, not local state", () => {
    const service = openSkills({ skills: [skill("s1", { name: "House tone" })] });
    expect(text(byTestId("skill-list"))).toContain("House tone");
    act(() => {
      service.set({ skills: [] });
    });
    expect(byTestId("skills-empty")).toBeTruthy();
    expect(qa('[data-testid="skill-row"]')).toHaveLength(0);
  });
});
