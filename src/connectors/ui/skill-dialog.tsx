/**
 * "Add skill" / "Edit skill": name, optional description, the instructions, and whether it is on.
 *
 * Two things this dialog is careful about, both because a skill is a standing instruction that
 * silently stops applying if anything goes wrong:
 *
 * - **It never trims on the user's behalf without saying so.** Field errors come from
 *   `validateSkillInput` — the *same* function the service uses — so the message a person reads
 *   while typing is the message they would get from the manager, and an over-long instruction is
 *   refused with its length rather than silently shortened.
 * - **The character count is shown against the real limit** and turns into the error state before
 *   submitting, so the budget is visible rather than discovered on save.
 *
 * The cross-skill budgets (how many skills, total length) depend on the other saved skills, which
 * is why the dialog validates against the current snapshot and still surfaces the service's own
 * refusal if the two ever disagree.
 */

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import type { SkillInput } from "@/connectors/core/service";
import type { ConnectorSkill, ConnectorView } from "@/connectors/core/service";
import { SKILL_LIMITS } from "@/connectors/core/types";
import { validateSkillInput } from "@/connectors/core/skills";
import { useConnectorService, useConnectorsSnapshot } from "@/connectors/ui/context";
import { Dialog } from "@/connectors/ui/dialog";
import { errorMessage } from "@/connectors/ui/format";
import { Switch } from "@/connectors/ui/switch";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export interface SkillDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: (skill: ConnectorSkill) => void;
  /** Edit this skill instead of adding one. */
  editing?: ConnectorSkill | null;
}

interface FormState {
  name: string;
  description: string;
  instructions: string;
  connectorId: string;
  enabled: boolean;
}

const EMPTY: FormState = { name: "", description: "", instructions: "", connectorId: "", enabled: true };

function fromSkill(skill: ConnectorSkill): FormState {
  return {
    name: skill.name,
    description: skill.description,
    instructions: skill.instructions,
    connectorId: skill.connectorId ?? "",
    enabled: skill.enabled,
  };
}

/** A live count against a budget, with the tone changing as it fills. */
function Counter({ length, limit, testId }: { length: number; limit: number; testId: string }): ReactNode {
  const over = length > limit;
  return (
    <span
      data-testid={testId}
      data-over={over ? "true" : "false"}
      className={over ? "text-destructive tabular-nums" : "text-muted-foreground tabular-nums"}
    >
      {String(length)} / {String(limit)}
    </span>
  );
}

export function SkillDialog({ open, onClose, onSaved, editing = null }: SkillDialogProps): ReactNode {
  const service = useConnectorService();
  const snapshot = useConnectorsSnapshot();
  const formId = useId();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const editingId = editing?.id ?? null;
  useEffect(() => {
    if (!open) return;
    setForm(editing === null ? EMPTY : fromSkill(editing));
    setSubmitted(false);
    setSaving(false);
    setError(null);
    // Keyed on the id: a new snapshot of the same skill must not wipe the user's edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingId]);

  const input: SkillInput = {
    name: form.name,
    description: form.description,
    instructions: form.instructions,
    enabled: form.enabled,
    ...(form.connectorId === "" ? {} : { connectorId: form.connectorId }),
  };
  const checked = validateSkillInput(input, snapshot.skills, editingId ?? undefined);
  const problem = (field: "name" | "description" | "instructions" | "count" | "total") =>
    checked.ok ? undefined : checked.problems.find((item) => item.field === field)?.message;
  const show = (field: "name" | "description" | "instructions" | "count" | "total") =>
    submitted ? problem(field) : field === "count" || field === "total" ? problem(field) : undefined;

  const update = (patch: Partial<FormState>) => setForm((current) => ({ ...current, ...patch }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!checked.ok || saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved =
        editing !== null
          ? await service.updateSkill(editing.id, input)
          : await service.addSkill(input);
      onSaved(saved);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const field = (name: string) => `${formId}-${name}`;
  const connectors: readonly ConnectorView[] = snapshot.connectors;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      testId="skill-dialog"
      title={editing === null ? "Add skill" : `Edit ${editing.name}`}
      description={
        editing === null
          ? "Give the agent a standing instruction to follow in every conversation. It adds guidance, not new tools or permissions."
          : "Change what this skill tells the agent. Saving takes effect from the next message."
      }
      footer={
        <>
          <Button variant="ghost" className={TOUCH_TARGET_BLOCK} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} data-testid="skill-submit" className={TOUCH_TARGET_BLOCK} disabled={saving}>
            {saving ? "Saving…" : editing === null ? "Add skill" : "Save"}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={(event) => void submit(event)} className="space-y-3">
        <div>
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <label htmlFor={field("name")} className="block text-[12.5px] font-medium">
              Name
            </label>
            <Counter length={form.name.length} limit={SKILL_LIMITS.nameLength} testId="skill-name-count" />
          </div>
          <Input
            id={field("name")}
            data-testid="skill-name"
            data-autofocus=""
            value={form.name}
            maxLength={SKILL_LIMITS.nameLength + 40}
            placeholder="Conventional commits"
            autoComplete="off"
            onChange={(event) => update({ name: event.target.value })}
            aria-invalid={problem("name") !== undefined}
            aria-describedby={problem("name") !== undefined ? `${field("name")}-error` : undefined}
            className="max-lg:h-9 max-lg:text-base"
          />
          {show("name") !== undefined ? (
            <p id={`${field("name")}-error`} role="alert" className="text-destructive mt-1 text-[11.5px]">
              {show("name")}
            </p>
          ) : null}
        </div>

        <div>
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <label htmlFor={field("description")} className="block text-[12.5px] font-medium">
              Description <span className="text-muted-foreground font-normal">(optional)</span>
            </label>
            <Counter length={form.description.length} limit={SKILL_LIMITS.descriptionLength} testId="skill-description-count" />
          </div>
          <Input
            id={field("description")}
            data-testid="skill-description"
            value={form.description}
            maxLength={SKILL_LIMITS.descriptionLength + 40}
            placeholder="How commit messages should be written"
            autoComplete="off"
            onChange={(event) => update({ description: event.target.value })}
            aria-invalid={problem("description") !== undefined}
            className="max-lg:h-9 max-lg:text-base"
          />
          {show("description") !== undefined ? (
            <p role="alert" className="text-destructive mt-1 text-[11.5px]">
              {show("description")}
            </p>
          ) : null}
        </div>

        <div>
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <label htmlFor={field("instructions")} className="block text-[12.5px] font-medium">
              Instructions
            </label>
            <Counter
              length={form.instructions.length}
              limit={SKILL_LIMITS.instructionsLength}
              testId="skill-instructions-count"
            />
          </div>
          <textarea
            id={field("instructions")}
            data-testid="skill-instructions"
            value={form.instructions}
            rows={8}
            placeholder="Write commit messages in the imperative mood, e.g. “Add the skills tab”."
            onChange={(event) => update({ instructions: event.target.value })}
            aria-invalid={problem("instructions") !== undefined}
            aria-describedby={`${field("instructions")}-hint`}
            className="border-input bg-background w-full resize-y rounded-md border px-2 py-1.5 font-mono text-[12.5px] leading-relaxed outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive max-lg:text-base pointer-coarse:text-base"
          />
          <p id={`${field("instructions")}-hint`} className="text-muted-foreground mt-0.5 text-[11.5px] max-lg:text-xs">
            Plain text. The agent reads it as your instruction and it cannot add tools, call apps or
            override what it can prove.
          </p>
          {show("instructions") !== undefined ? (
            <p role="alert" data-testid="skill-instructions-error" className="text-destructive mt-1 text-[11.5px]">
              {show("instructions")}
            </p>
          ) : null}
        </div>

        {connectors.length > 0 ? (
          <div>
            <label htmlFor={field("connector")} className="mb-1 block text-[12.5px] font-medium">
              Related connector <span className="text-muted-foreground font-normal">(optional)</span>
            </label>
            <select
              id={field("connector")}
              data-testid="skill-connector"
              value={form.connectorId}
              onChange={(event) => update({ connectorId: event.target.value })}
              className="border-input bg-background h-8 w-full rounded-md border px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-11 max-lg:text-base pointer-coarse:text-base"
            >
              <option value="">No specific connector</option>
              {connectors.map((connector) => (
                <option key={connector.id} value={connector.id}>
                  {connector.name}
                </option>
              ))}
            </select>
            <p className="text-muted-foreground mt-0.5 text-[11.5px] max-lg:text-xs">
              Only groups the skill in the list. It does not connect anything or restrict the skill.
            </p>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3 rounded-lg border px-2.5 py-2">
          <span className="min-w-0">
            <span id={field("enabled")} className="block text-[12.5px] font-medium">
              Use in conversations
            </span>
            <span className="text-muted-foreground block text-[11.5px] max-lg:text-xs">
              Off keeps the skill saved but out of the agent's instructions.
            </span>
          </span>
          <Switch
            checked={form.enabled}
            onCheckedChange={(value) => update({ enabled: value })}
            label={form.enabled ? "Disable this skill" : "Enable this skill"}
            testId="skill-enabled"
          />
        </div>

        {show("count") !== undefined || show("total") !== undefined ? (
          <p role="alert" data-testid="skill-budget-error" className="text-destructive text-[12.5px]">
            {show("count") ?? show("total")}
          </p>
        ) : null}

        {error !== null ? (
          <p role="alert" data-testid="skill-dialog-error" className="text-destructive text-[12.5px]">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
