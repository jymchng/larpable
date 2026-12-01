"use client";

import { useActionState } from "react";
import { CircleAlert, Plus } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { createProject } from "@/server/actions/projects";
import type { ActionResult } from "@/types";

type FormState = ActionResult<unknown> | null;

/**
 * Client form for a new project.
 *
 * The submit handler is a thin wrapper around the Server Action so the action
 * stays the single source of truth for validation, authorisation and
 * `revalidatePath`. The form never trusts the org slug it was rendered with —
 * the action re-derives the tenant from the session and re-checks membership.
 */
export function NewProjectForm({
  orgSlug,
  statuses,
}: {
  orgSlug: string;
  statuses: readonly string[];
}) {
  const [state, formAction, isPending] = useActionState<FormState, FormData>(
    async (_previous, formData) => createProject(formData),
    null,
  );

  return (
    <form action={formAction} className="space-y-5" noValidate>
      <input type="hidden" name="orgSlug" value={orgSlug} />

      {state && !state.ok ? (
        <Alert variant="destructive" role="alert">
          <CircleAlert className="size-4" aria-hidden="true" />
          <AlertTitle>Could not create the project</AlertTitle>
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="name">Name</Label>
        <Input
          id="name"
          name="name"
          required
          maxLength={120}
          autoComplete="off"
          placeholder="Website redesign"
          aria-describedby="name-hint"
        />
        <p id="name-hint" className="text-xs text-muted-foreground">
          Shown in lists and on the project page. Maximum 120 characters.
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="description">Description</Label>
        <Textarea
          id="description"
          name="description"
          rows={4}
          maxLength={1000}
          placeholder="What is this project for?"
          aria-describedby="description-hint"
        />
        <p id="description-hint" className="text-xs text-muted-foreground">
          Optional. Visible to every member of this organisation.
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="status">Status</Label>
        <select
          id="status"
          name="status"
          defaultValue={statuses[0] ?? ""}
          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {statuses.map((value) => (
            <option key={value} value={value} className="capitalize">
              {value}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center gap-3 pt-2">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <Spinner className="size-4" aria-hidden="true" />
          ) : (
            <Plus className="size-4" aria-hidden="true" />
          )}
          {isPending ? "Creating…" : "Create project"}
        </Button>
      </div>
    </form>
  );
}
