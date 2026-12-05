/**
 * The Skills tab of the Connectors surface: the user's standing instructions, and the controls
 * for them — add, edit, on/off, delete.
 *
 * Why skills live here rather than in a page of their own: they are the other half of "what the
 * agent may rely on". Connectors give it abilities; skills give it preferences. Keeping them in
 * one surface means the answer to "what does my agent know and do?" is on one screen.
 *
 * The one thing this view is strict about is **honesty about effect**: a skill that is saved but
 * not reaching the prompt is called out (the `disabledSkills` warning). A person who believes an
 * instruction is active when it is not has been misled by silence, which is exactly the failure
 * this app is built to avoid.
 */

import { Loader2, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ConnectorSkill } from "@/connectors/core/types";
import { useConnectorService, useConnectorsSnapshot } from "@/connectors/ui/context";
import { ConfirmDialog } from "@/connectors/ui/dialog";
import { errorMessage, relativeTimeShort } from "@/connectors/ui/format";
import { SkillDialog } from "@/connectors/ui/skill-dialog";
import { Switch } from "@/connectors/ui/switch";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/components/button";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

export interface SkillsPanelProps {
  now?: () => number;
}

export function SkillsPanel({ now = Date.now }: SkillsPanelProps): ReactNode {
  const service = useConnectorService();
  const snapshot = useConnectorsSnapshot();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ConnectorSkill | null>(null);
  const [deleting, setDeleting] = useState<ConnectorSkill | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const heldBack = new Map(snapshot.disabledSkills.map((entry) => [entry.skillId, entry.reason]));

  const toggle = async (skill: ConnectorSkill, enabled: boolean) => {
    setBusyId(skill.id);
    setError(null);
    try {
      await service.setSkillEnabled(skill.id, enabled);
    } catch (caught) {
      // Enabling is a budget check too: a refusal has to be shown, not swallowed.
      setError(errorMessage(caught));
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    const skill = deleting;
    if (skill === null) return;
    setBusyId(skill.id);
    setError(null);
    try {
      await service.removeSkill(skill.id);
      setDeleting(null);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusyId(null);
    }
  };

  const enabledCount = snapshot.skills.filter((skill) => skill.enabled).length;

  return (
    <div data-testid="skills-panel" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-medium">Skills</h2>
          <p className="text-muted-foreground mt-0.5 max-w-[62ch] text-[12.5px]">
            Standing instructions the agent follows in every conversation — how you like work done,
            written once instead of every time. Skills add guidance, never tools or permissions.
            {snapshot.skills.length > 0 ? (
              <>
                {" "}
                {String(enabledCount)} of {String(snapshot.skills.length)} in use.
              </>
            ) : null}
          </p>
        </div>
        <Button
          variant="default"
          data-testid="skill-add"
          className={TOUCH_TARGET_BLOCK}
          onClick={() => {
            setEditing(null);
            setDialogOpen(true);
          }}
        >
          <Plus aria-hidden="true" />
          Add skill
        </Button>
      </div>

      {error !== null ? (
        <p role="alert" data-testid="skills-error" className="border-destructive/30 bg-destructive/10 text-destructive rounded-lg border px-3 py-2 text-[12.5px]">
          {error}
        </p>
      ) : null}

      {!snapshot.ready ? (
        <p role="status" className="text-muted-foreground flex items-center gap-1.5 py-8 text-[12.5px]">
          <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
          Loading skills…
        </p>
      ) : snapshot.skills.length === 0 ? (
        <div
          data-testid="skills-empty"
          className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-10 text-center"
        >
          <Sparkles aria-hidden="true" className="text-muted-foreground size-5" />
          <p className="text-[13px] font-medium">No skills yet</p>
          <p className="text-muted-foreground max-w-[46ch] text-[12.5px]">
            Add one to teach the agent a preference that should apply every time — a commit message
            style, a house tone of voice, the checks you always want run.
          </p>
          <Button
            variant="outline"
            data-testid="skill-add-empty"
            className={cn(TOUCH_TARGET_BLOCK, "mt-1")}
            onClick={() => {
              setEditing(null);
              setDialogOpen(true);
            }}
          >
            <Plus aria-hidden="true" />
            Add your first skill
          </Button>
        </div>
      ) : (
        <ul data-testid="skill-list" className="divide-y rounded-xl border">
          {snapshot.skills.map((skill) => {
            const reason = heldBack.get(skill.id);
            const connector = skill.connectorId === undefined
              ? undefined
              : snapshot.connectors.find((candidate) => candidate.id === skill.connectorId);
            return (
              <li key={skill.id} data-testid="skill-row" data-skill-id={skill.id} className="flex items-start gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-[13px] font-medium">{skill.name}</span>
                    {connector !== undefined ? (
                      <span className="bg-muted text-muted-foreground rounded-full px-1.5 text-[10.5px]">{connector.name}</span>
                    ) : null}
                    {!skill.enabled ? (
                      <span className="text-muted-foreground text-[11px]">Off</span>
                    ) : null}
                  </div>
                  {skill.description !== "" ? (
                    <p className="text-muted-foreground mt-0.5 text-[12.5px]">{skill.description}</p>
                  ) : null}
                  <p className="text-muted-foreground mt-1 line-clamp-2 font-mono text-[11.5px] whitespace-pre-wrap">
                    {skill.instructions}
                  </p>
                  <p className="text-muted-foreground mt-1 text-[11px]">
                    {skill.enabled ? "In use" : "Not in use"} · updated {relativeTimeShort(skill.updatedAt, now())}
                  </p>
                  {reason !== undefined ? (
                    <p role="status" data-testid="skill-held-back" className="text-warning mt-1 text-[11.5px]">
                      Saved, but not in the prompt: {reason}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Switch
                    checked={skill.enabled}
                    onCheckedChange={(value) => void toggle(skill, value)}
                    label={skill.enabled ? `Disable ${skill.name}` : `Enable ${skill.name}`}
                    disabled={busyId === skill.id}
                    testId={`skill-toggle-${skill.id}`}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit ${skill.name}`}
                    data-testid={`skill-edit-${skill.id}`}
                    onClick={() => {
                      setEditing(skill);
                      setDialogOpen(true);
                    }}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${skill.name}`}
                    data-testid={`skill-delete-${skill.id}`}
                    onClick={() => setDeleting(skill)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <SkillDialog
        open={dialogOpen}
        editing={editing}
        onClose={() => {
          setDialogOpen(false);
          setEditing(null);
        }}
        onSaved={() => {
          setDialogOpen(false);
          setEditing(null);
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
        title={`Delete ${deleting?.name ?? "this skill"}?`}
        description="The agent stops following it immediately. This cannot be undone."
        busy={busyId !== null}
        confirmLabel="Delete skill"
        testId="delete-skill-dialog"
      />
    </div>
  );
}
