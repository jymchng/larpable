/**
 * "Add connector" (PRD §14.1): name, Streamable HTTP URL, category, description, website and
 * how the server authenticates. The same form, minus the URL and the auth method (which the
 * contract does not let change after creation), edits an existing connector.
 *
 * No secret is typed here. An API key belongs to a *connection*, so it is asked for in the
 * connection dialog that opens next — the one place a key is ever entered.
 */

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import type { AddConnectorInput, ConnectorView, McpAuthInput } from "@/connectors/core/service";
import { BUILTIN_CATEGORIES } from "@/connectors/core/types";
import { useConnectorService } from "@/connectors/ui/context";
import { Dialog } from "@/connectors/ui/dialog";
import { errorMessage, validateServerUrl, validateWebsite } from "@/connectors/ui/format";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { TOUCH_TARGET_BLOCK } from "@/ui/touch";

type AuthChoice = McpAuthInput["type"];

const AUTH_CHOICES: readonly { value: AuthChoice; label: string; hint: string }[] = [
  { value: "none", label: "No authentication", hint: "The server is open to anyone with the URL." },
  { value: "api_key", label: "API key or bearer token", hint: "You paste a key when you connect." },
  { value: "oauth", label: "OAuth", hint: "You sign in with the service in a pop-up window." },
];

export const MAX_NAME_LENGTH = 60;
export const MAX_DESCRIPTION_LENGTH = 280;

export interface AddConnectorDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called with the saved connector. */
  onSaved: (connector: ConnectorView) => void;
  /** Edit this connector instead of adding one. */
  editing?: ConnectorView | null;
}

interface FormState {
  name: string;
  serverUrl: string;
  category: string;
  description: string;
  website: string;
  auth: AuthChoice;
  headerName: string;
  scheme: string;
  clientId: string;
  scopes: string;
}

const EMPTY: FormState = {
  name: "",
  serverUrl: "",
  category: "Custom Integrations",
  description: "",
  website: "",
  auth: "none",
  headerName: "",
  scheme: "",
  clientId: "",
  scopes: "",
};

function fromConnector(connector: ConnectorView): FormState {
  return {
    ...EMPTY,
    name: connector.name,
    serverUrl: connector.serverUrl ?? "",
    category: connector.category,
    description: connector.description,
    website: connector.website ?? "",
    auth: connector.authentication.type,
  };
}

/** Field-level messages for the form. Pure, so the rules are testable on their own. */
export function validateConnectorForm(
  form: Pick<FormState, "name" | "serverUrl" | "description" | "website">,
  editing: boolean,
): Partial<Record<"name" | "serverUrl" | "description" | "website", string>> {
  const errors: Partial<Record<"name" | "serverUrl" | "description" | "website", string>> = {};
  const name = form.name.trim();
  if (name.length === 0) errors.name = "Give the connector a name.";
  else if (name.length > MAX_NAME_LENGTH) errors.name = `Keep the name under ${String(MAX_NAME_LENGTH)} characters.`;
  if (!editing) {
    const url = validateServerUrl(form.serverUrl);
    if (url !== null) errors.serverUrl = url;
  }
  if (form.description.length > MAX_DESCRIPTION_LENGTH) {
    errors.description = `Keep the description under ${String(MAX_DESCRIPTION_LENGTH)} characters.`;
  }
  const website = validateWebsite(form.website);
  if (website !== null) errors.website = website;
  return errors;
}

export function AddConnectorDialog({ open, onClose, onSaved, editing = null }: AddConnectorDialogProps): ReactNode {
  const service = useConnectorService();
  const formId = useId();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [touched, setTouched] = useState<Partial<Record<keyof FormState, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fresh form each time the dialog opens.
  const editingId = editing?.id ?? null;
  useEffect(() => {
    if (!open) return;
    setForm(editing === null ? EMPTY : fromConnector(editing));
    setTouched({});
    setSubmitted(false);
    setSaving(false);
    setError(null);
    // Keyed on the id: a new snapshot of the same connector must not wipe the user's edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingId]);

  const errors = validateConnectorForm(form, editing !== null);
  const show = (field: keyof typeof errors) => ((submitted || touched[field] === true) ? errors[field] : undefined);
  const update = (patch: Partial<FormState>) => setForm((current) => ({ ...current, ...patch }));
  const blur = (field: keyof FormState) => () => setTouched((current) => ({ ...current, [field]: true }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length > 0 || saving) return;
    setSaving(true);
    setError(null);
    try {
      const description = form.description.trim();
      const website = form.website.trim();
      if (editing !== null) {
        const saved = await service.updateConnector(editing.id, {
          name: form.name.trim(),
          description,
          category: form.category,
          website,
        });
        onSaved(saved);
        return;
      }
      const input: AddConnectorInput = {
        name: form.name.trim(),
        serverUrl: form.serverUrl.trim(),
        category: form.category,
        auth: authInput(form),
        ...(description.length > 0 ? { description } : {}),
        ...(website.length > 0 ? { website } : {}),
      };
      const saved = await service.addConnector(input);
      onSaved(saved);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const field = (name: string) => `${formId}-${name}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      testId="add-connector-dialog"
      title={editing === null ? "Add connector" : `Edit ${editing.name}`}
      description={
        editing === null
          ? "Connect any MCP server that speaks Streamable HTTP. You'll choose which of its tools the agent may use."
          : "Change how this connector is named and described."
      }
      footer={
        <>
          <Button variant="ghost" className={TOUCH_TARGET_BLOCK} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            data-testid="add-connector-submit"
            className={TOUCH_TARGET_BLOCK}
            disabled={saving}
          >
            {saving ? "Saving…" : editing === null ? "Add and connect" : "Save"}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={(event) => void submit(event)} className="space-y-3">
        <Field id={field("name")} label="Name" error={show("name")}>
          <Input
            id={field("name")}
            data-testid="add-connector-name"
            data-autofocus=""
            value={form.name}
            maxLength={MAX_NAME_LENGTH + 20}
            placeholder="Acme Docs"
            autoComplete="off"
            onChange={(event) => update({ name: event.target.value })}
            onBlur={blur("name")}
            aria-invalid={show("name") !== undefined}
            aria-describedby={show("name") !== undefined ? `${field("name")}-error` : undefined}
            className="max-lg:h-9 max-lg:text-base"
          />
        </Field>

        {editing === null ? (
          <Field
            id={field("url")}
            label="Server URL"
            hint="The MCP endpoint, e.g. https://mcp.example.com/mcp"
            error={show("serverUrl")}
          >
            <Input
              id={field("url")}
              data-testid="add-connector-url"
              type="url"
              inputMode="url"
              value={form.serverUrl}
              placeholder="https://"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => update({ serverUrl: event.target.value })}
              onBlur={blur("serverUrl")}
              aria-invalid={show("serverUrl") !== undefined}
              aria-describedby={`${field("url")}-hint${show("serverUrl") !== undefined ? ` ${field("url")}-error` : ""}`}
              className="font-mono max-lg:h-9 max-lg:text-base"
            />
          </Field>
        ) : null}

        <Field id={field("category")} label="Category">
          <select
            id={field("category")}
            data-testid="add-connector-category"
            value={form.category}
            onChange={(event) => update({ category: event.target.value })}
            className="border-input bg-background h-8 w-full rounded-md border px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-lg:h-11 max-lg:text-base pointer-coarse:text-base"
          >
            {[...BUILTIN_CATEGORIES, ...(BUILTIN_CATEGORIES as readonly string[]).includes(form.category) ? [] : [form.category]].map(
              (category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ),
            )}
          </select>
        </Field>

        <Field id={field("description")} label="Description" optional error={show("description")}>
          <textarea
            id={field("description")}
            data-testid="add-connector-description"
            value={form.description}
            rows={2}
            placeholder="What the agent can do with it"
            onChange={(event) => update({ description: event.target.value })}
            onBlur={blur("description")}
            aria-invalid={show("description") !== undefined}
            className="border-input bg-background w-full resize-none rounded-md border px-2 py-1 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive max-lg:text-base pointer-coarse:text-base"
          />
        </Field>

        <Field id={field("website")} label="Website" optional error={show("website")}>
          <Input
            id={field("website")}
            data-testid="add-connector-website"
            type="url"
            inputMode="url"
            value={form.website}
            placeholder="https://"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => update({ website: event.target.value })}
            onBlur={blur("website")}
            aria-invalid={show("website") !== undefined}
            className="max-lg:h-9 max-lg:text-base"
          />
        </Field>

        {editing === null ? (
          <fieldset>
            <legend className="mb-1 text-[12.5px] font-medium">Authentication</legend>
            <div role="radiogroup" aria-label="Authentication" className="space-y-1">
              {AUTH_CHOICES.map((choice) => (
                <label
                  key={choice.value}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-[12.5px] transition-colors lg:min-h-0",
                    form.auth === choice.value ? "border-primary/50 bg-primary/5" : "hover:bg-muted/40",
                  )}
                >
                  <input
                    type="radio"
                    name={field("auth")}
                    value={choice.value}
                    data-testid={`add-connector-auth-${choice.value}`}
                    checked={form.auth === choice.value}
                    onChange={() => update({ auth: choice.value })}
                    className="accent-primary mt-0.5 max-lg:size-4"
                  />
                  <span>
                    <span className="block font-medium">{choice.label}</span>
                    <span className="text-muted-foreground block text-[11.5px] max-lg:text-xs">{choice.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            {form.auth === "api_key" ? (
              <details className="mt-2 text-[12px]">
                <summary className="text-muted-foreground cursor-pointer select-none">Header options</summary>
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Field id={field("header")} label="Header name" optional hint="Default: Authorization">
                    <Input
                      id={field("header")}
                      value={form.headerName}
                      placeholder="Authorization"
                      spellCheck={false}
                      onChange={(event) => update({ headerName: event.target.value })}
                      aria-describedby={`${field("header")}-hint`}
                    />
                  </Field>
                  <Field id={field("scheme")} label="Scheme" optional hint="Default: Bearer">
                    <Input
                      id={field("scheme")}
                      value={form.scheme}
                      placeholder="Bearer"
                      spellCheck={false}
                      onChange={(event) => update({ scheme: event.target.value })}
                      aria-describedby={`${field("scheme")}-hint`}
                    />
                  </Field>
                </div>
              </details>
            ) : form.auth === "oauth" ? (
              <details className="mt-2 text-[12px]">
                <summary className="text-muted-foreground cursor-pointer select-none">OAuth options</summary>
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Field id={field("client")} label="Client ID" optional hint="Only if the server can't register one">
                    <Input
                      id={field("client")}
                      value={form.clientId}
                      spellCheck={false}
                      onChange={(event) => update({ clientId: event.target.value })}
                      aria-describedby={`${field("client")}-hint`}
                    />
                  </Field>
                  <Field id={field("scopes")} label="Scopes" optional hint="Space-separated">
                    <Input
                      id={field("scopes")}
                      value={form.scopes}
                      spellCheck={false}
                      onChange={(event) => update({ scopes: event.target.value })}
                      aria-describedby={`${field("scopes")}-hint`}
                    />
                  </Field>
                </div>
              </details>
            ) : null}
          </fieldset>
        ) : null}

        {error !== null ? (
          <p role="alert" data-testid="add-connector-error" className="text-destructive-text rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[12.5px]">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function authInput(form: FormState): McpAuthInput {
  switch (form.auth) {
    case "none":
      return { type: "none" };
    case "api_key": {
      const headerName = form.headerName.trim();
      const scheme = form.scheme.trim();
      return {
        type: "api_key",
        ...(headerName.length > 0 ? { headerName } : {}),
        ...(scheme.length > 0 ? { scheme } : {}),
      };
    }
    case "oauth": {
      const clientId = form.clientId.trim();
      const scopes = form.scopes.split(/\s+/).filter((scope) => scope.length > 0);
      return {
        type: "oauth",
        ...(clientId.length > 0 ? { clientId } : {}),
        ...(scopes.length > 0 ? { scopes } : {}),
      };
    }
  }
}

function Field({
  id,
  label,
  hint,
  error,
  optional = false,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | undefined;
  optional?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-[12.5px] font-medium">
        {label}
        {optional ? <span className="text-muted-foreground font-normal"> (optional)</span> : null}
      </label>
      {children}
      {hint !== undefined ? (
        <p id={`${id}-hint`} className="text-muted-foreground mt-0.5 text-[11.5px] max-lg:text-xs">
          {hint}
        </p>
      ) : null}
      {error !== undefined ? (
        <p id={`${id}-error`} data-testid="field-error" className="text-destructive-text mt-0.5 text-[11.5px]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
