/**
 * The connection flow (PRD §6.1, §14.2): credential → connecting and discovering → the
 * discovered tools with their switches → Save or Cancel.
 *
 * The rules this component keeps:
 *
 * - **A key goes in once.** The API key field is masked, with an explicit reveal/hide toggle.
 *   The moment Connect is pressed the field is emptied and the reveal reset, before the service
 *   has even answered, and no later step renders it — so a key is never echoed back, whether the
 *   connection succeeds or fails. A retry asks for it again.
 * - **OAuth opens in the user's gesture.** `service.connect(id, { type: "oauth" })` is the first
 *   thing the click handler does — no `await`, no state round-trip before it — because a popup
 *   opened after a microtask is a popup the browser blocks.
 * - **Nothing is registered until Save.** The service hands back a pending connection; Save is
 *   `confirmConnection` with the switches as chosen, and every other way out (Cancel, Escape,
 *   the close button, the backdrop) is `cancelPending`, which destroys its credential.
 * - **Errors are the service's sentence**, never raw details, with a way to try again.
 */

import { AlertTriangle, Eye, EyeOff, KeyRound, Loader2, LogIn, Plug, ShieldAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { requiresApproval } from "@/connectors/core/permissions";
import type {
  CapabilityPermissions,
  ConnectCredentialInput,
  ConnectorView,
  PendingConnection,
} from "@/connectors/core/service";
import type { CapabilityDefinition, ConnectorConnection } from "@/connectors/core/types";
import { ConnectorIcon } from "@/connectors/ui/connector-icon";
import { useConnectorService } from "@/connectors/ui/context";
import { Dialog } from "@/connectors/ui/dialog";
import { accessKind, errorMessage, PERMISSION_LABEL } from "@/connectors/ui/format";
import { Switch } from "@/connectors/ui/switch";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/components/badge";
import { Button } from "@/ui/components/button";
import { Input } from "@/ui/components/input";
import { TOUCH_TARGET_BLOCK, TOUCH_TARGET_ICON } from "@/ui/touch";

export type ConnectionStep = "credentials" | "connecting" | "review" | "saving";

export interface ConnectionDialogProps {
  open: boolean;
  connector: ConnectorView;
  /** Reconnecting: the connection the new one replaces. */
  replaces?: string | null;
  onClose: () => void;
  onConnected?: (connection: ConnectorConnection) => void;
}

export function ConnectionDialog({
  open,
  connector,
  replaces = null,
  onClose,
  onConnected,
}: ConnectionDialogProps): ReactNode {
  const service = useConnectorService();
  const ids = useId();
  const [step, setStep] = useState<ConnectionStep>("credentials");
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [reveal, setReveal] = useState(false);
  const [label, setLabel] = useState("");
  const [pending, setPending] = useState<PendingConnection | null>(null);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  // Each attempt gets a number; a late answer to an abandoned attempt is ignored (and, if it
  // produced a pending connection, cancelled so its credential does not linger).
  const attempt = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const pendingRef = useRef<PendingConnection | null>(null);

  const authType = connector.authentication.type;
  const keyLabel = connector.authentication.type === "api_key" ? connector.authentication.label || "API key" : "API key";

  useEffect(() => {
    if (!open) return;
    attempt.current += 1;
    setStep("credentials");
    setError(null);
    setSecret("");
    setReveal(false);
    setLabel("");
    setPending(null);
    pendingRef.current = null;
    setChoices({});
  }, [open, connector.id]);

  // Leaving with a pending connection (unmount included) cancels it.
  useEffect(
    () => () => {
      abort.current?.abort();
      const leftover = pendingRef.current;
      if (leftover !== null) void service.cancelPending(leftover.id).catch(() => undefined);
    },
    [service],
  );

  const startConnect = () => {
    if (step === "connecting" || step === "saving") return;
    const typed = secret;
    if (authType === "api_key" && typed.trim().length === 0) {
      setError(`Paste the ${keyLabel.toLowerCase()} to continue.`);
      return;
    }
    const credential: ConnectCredentialInput =
      authType === "api_key" ? { type: "api_key", secret: typed.trim() } : authType === "oauth" ? { type: "oauth" } : { type: "none" };
    const controller = new AbortController();
    abort.current = controller;
    const trimmedLabel = label.trim();
    const mine = (attempt.current += 1);
    // FIRST, synchronously inside the click: OAuth's popup must open in this gesture.
    let request: Promise<PendingConnection>;
    try {
      request = service.connect(connector.id, credential, {
        signal: controller.signal,
        ...(trimmedLabel.length > 0 ? { label: trimmedLabel } : {}),
        ...(replaces !== null ? { replaces } : {}),
      });
    } catch (caught) {
      request = Promise.reject(caught);
    }
    // The key leaves component state now; it is never rendered again.
    setSecret("");
    setReveal(false);
    setError(null);
    setStep("connecting");
    request.then(
      (result) => {
        if (attempt.current !== mine) {
          void service.cancelPending(result.id).catch(() => undefined);
          return;
        }
        abort.current = null;
        pendingRef.current = result;
        setPending(result);
        setChoices(initialChoices(result));
        setStep("review");
      },
      (caught: unknown) => {
        if (attempt.current !== mine) return;
        abort.current = null;
        setSecret("");
        setError(errorMessage(caught));
        setStep("credentials");
      },
    );
  };

  const close = () => {
    // Saving is a short commit; closing in the middle would race confirm against cancel.
    if (step === "saving") return;
    attempt.current += 1;
    abort.current?.abort();
    abort.current = null;
    const leftover = pendingRef.current;
    pendingRef.current = null;
    if (leftover !== null) void service.cancelPending(leftover.id).catch(() => undefined);
    setSecret("");
    setPending(null);
    onClose();
  };

  const save = async () => {
    if (pending === null || step === "saving") return;
    setStep("saving");
    setError(null);
    try {
      const connection = await service.confirmConnection(pending.id, choices as CapabilityPermissions);
      pendingRef.current = null;
      setPending(null);
      onConnected?.(connection);
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
      setStep("review");
    }
  };

  const title = replaces !== null ? `Reconnect ${connector.name}` : `Connect ${connector.name}`;

  const footer =
    step === "credentials" ? (
      <>
        <Button variant="ghost" className={TOUCH_TARGET_BLOCK} data-testid="connection-cancel" onClick={close}>
          Cancel
        </Button>
        <Button
          data-testid="connection-connect"
          className={TOUCH_TARGET_BLOCK}
          // OAuth: this click *is* the gesture the popup needs.
          onClick={startConnect}
        >
          {authType === "oauth" ? <LogIn aria-hidden="true" /> : <Plug aria-hidden="true" />}
          {error !== null ? "Try again" : authType === "oauth" ? "Continue to sign in" : "Connect"}
        </Button>
      </>
    ) : step === "connecting" ? (
      <Button variant="ghost" className={TOUCH_TARGET_BLOCK} data-testid="connection-cancel" onClick={close}>
        Cancel
      </Button>
    ) : (
      <>
        <Button variant="ghost" className={TOUCH_TARGET_BLOCK} data-testid="connection-cancel" onClick={close} disabled={step === "saving"}>
          Cancel
        </Button>
        <Button data-testid="connection-save" className={TOUCH_TARGET_BLOCK} disabled={step === "saving"} onClick={() => void save()}>
          {step === "saving" ? <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : null}
          {step === "saving" ? "Saving…" : "Save connection"}
        </Button>
      </>
    );

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      testId="connection-dialog"
      size={step === "review" || step === "saving" ? "lg" : "md"}
      description={
        step === "review" || step === "saving"
          ? "Choose which tools the agent may use. You can change this later."
          : connector.serverUrl !== undefined
            ? <span className="font-mono text-[11.5px] break-all">{connector.serverUrl}</span>
            : undefined
      }
      footer={footer}
    >
      <div data-testid="connection-step" data-step={step}>
        {step === "credentials" ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              startConnect();
            }}
          >
            <div className="flex items-center gap-2.5">
              <ConnectorIcon id={connector.id} name={connector.name} icon={connector.icon} size="md" />
              <p className="text-muted-foreground text-[12.5px]">
                {authType === "oauth"
                  ? `You'll sign in to ${connector.name} in a pop-up window. Larpable never sees your password.`
                  : authType === "api_key"
                    ? `Paste the ${keyLabel.toLowerCase()} for ${connector.name}. It is stored encrypted in this browser and only sent to this server.`
                    : `${connector.name} doesn't need credentials. Larpable will connect and list its tools.`}
              </p>
            </div>

            {authType === "api_key" ? (
              <div>
                <label htmlFor={`${ids}-secret`} className="mb-1 flex items-center gap-1 text-[12.5px] font-medium">
                  <KeyRound aria-hidden="true" className="size-3.5" />
                  {keyLabel}
                </label>
                <div className="flex items-center gap-1">
                  <Input
                    id={`${ids}-secret`}
                    data-testid="connection-secret"
                    data-autofocus=""
                    type={reveal ? "text" : "password"}
                    value={secret}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    onChange={(event) => setSecret(event.target.value)}
                    aria-invalid={error !== null && secret.length === 0}
                    className="font-mono max-lg:h-9 max-lg:text-base"
                  />
                  <button
                    type="button"
                    data-testid="connection-secret-reveal"
                    aria-pressed={reveal}
                    aria-label={reveal ? `Hide ${keyLabel}` : `Show ${keyLabel}`}
                    title={reveal ? "Hide" : "Show"}
                    onClick={() => setReveal((current) => !current)}
                    className={cn(
                      TOUCH_TARGET_ICON,
                      "text-muted-foreground hover:bg-muted inline-flex size-8 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    )}
                  >
                    {reveal ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
                  </button>
                </div>
              </div>
            ) : null}

            <div>
              <label htmlFor={`${ids}-label`} className="mb-1 block text-[12.5px] font-medium">
                Connection name <span className="text-muted-foreground font-normal">(optional)</span>
              </label>
              <Input
                id={`${ids}-label`}
                data-testid="connection-label"
                {...(authType === "api_key" ? {} : { "data-autofocus": "" })}
                value={label}
                placeholder="e.g. Work account"
                autoComplete="off"
                onChange={(event) => setLabel(event.target.value)}
                className="max-lg:h-9 max-lg:text-base"
              />
            </div>

            {error !== null ? (
              <p
                role="alert"
                data-testid="connection-error"
                className="text-destructive-text flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[12.5px]"
              >
                <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                {error}
              </p>
            ) : null}
            {/* Enter in a field submits; the visible button lives in the footer. */}
            <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true">
              Connect
            </button>
          </form>
        ) : step === "connecting" ? (
          <div role="status" aria-live="polite" data-testid="connection-progress" className="flex flex-col items-center gap-2 py-8 text-center">
            <Loader2 aria-hidden="true" className="text-primary size-6 animate-spin motion-reduce:animate-none" />
            <p className="text-[13.5px] font-medium">Connecting…</p>
            <p className="text-muted-foreground text-[12px]">
              {authType === "oauth" ? "Finish signing in in the pop-up window. Then we'll discover the tools." : "Discovering tools"}
            </p>
          </div>
        ) : pending !== null ? (
          <ReviewStep
            pending={pending}
            choices={choices}
            disabled={step === "saving"}
            onChange={(name, enabled) => setChoices((current) => ({ ...current, [name]: enabled }))}
            onSetAll={(next) => setChoices(next)}
            error={error}
          />
        ) : null}
      </div>
    </Dialog>
  );
}

function initialChoices(pending: PendingConnection): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const capability of pending.capabilities) result[capability.name] = pending.defaults[capability.name] ?? false;
  return result;
}

function ReviewStep({
  pending,
  choices,
  disabled,
  onChange,
  onSetAll,
  error,
}: {
  pending: PendingConnection;
  choices: Record<string, boolean>;
  disabled: boolean;
  onChange: (name: string, enabled: boolean) => void;
  onSetAll: (next: Record<string, boolean>) => void;
  error: string | null;
}): ReactNode {
  const enabled = pending.capabilities.filter((capability) => choices[capability.name] === true).length;
  const account = pending.account;
  return (
    <div className="space-y-3" data-testid="connection-review">
      <p className="text-[12.5px]" data-testid="connection-account">
        Connected as <span className="font-medium">{account.name}</span>
        {account.email !== undefined && account.email !== account.name ? (
          <span className="text-muted-foreground"> ({account.email})</span>
        ) : null}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[12.5px] font-semibold">
          {pending.capabilities.length === 0
            ? "This server offers no tools"
            : `${String(enabled)} of ${String(pending.capabilities.length)} tools enabled`}
        </h3>
        {pending.capabilities.length > 0 ? (
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => onSetAll(Object.fromEntries(pending.capabilities.map((c) => [c.name, true])))}
            >
              Enable all
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() =>
                onSetAll(Object.fromEntries(pending.capabilities.map((c) => [c.name, accessKind(c.permission) === "read"])))
              }
            >
              Read-only
            </Button>
          </div>
        ) : null}
      </div>

      {pending.capabilities.length > 0 ? (
        <ul data-testid="connection-tools" className="divide-y rounded-lg border">
          {pending.capabilities.map((capability) => (
            <CapabilityRow
              key={capability.name}
              capability={capability}
              checked={choices[capability.name] === true}
              disabled={disabled}
              onChange={(next) => onChange(capability.name, next)}
              testId="connection-tool"
            />
          ))}
        </ul>
      ) : null}

      {pending.rejected.length > 0 ? (
        <div data-testid="connection-rejected" className="border-warning/30 bg-warning/10 rounded-lg border px-3 py-2">
          <p className="flex items-center gap-1 text-[12.5px] font-medium">
            <AlertTriangle aria-hidden="true" className="size-3.5" />
            {pending.rejected.length === 1 ? "1 tool can't be used" : `${String(pending.rejected.length)} tools can't be used`}
          </p>
          <ul className="mt-1 space-y-0.5 text-[12px]">
            {pending.rejected.map((rejected) => (
              <li key={rejected.name} data-testid="connection-rejected-tool">
                <span className="font-mono">{rejected.name}</span>
                <span className="text-muted-foreground"> — {rejected.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error !== null ? (
        <p role="alert" data-testid="connection-error" className="text-destructive-text rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-[12.5px]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** One tool with its classification and switch. Shared with the details view. */
export function CapabilityRow({
  capability,
  checked,
  disabled = false,
  onChange,
  testId = "capability-row",
}: {
  capability: CapabilityDefinition;
  checked: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
  testId?: string;
}): ReactNode {
  const access = accessKind(capability.permission);
  const approval = requiresApproval(capability);
  return (
    <li data-testid={testId} data-capability={capability.name} className="flex items-start gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[13px] font-medium">{capability.title || capability.name}</span>
          <Badge variant={access === "read" ? "muted" : "outline"} data-testid="capability-permission">
            {PERMISSION_LABEL[capability.permission]}
          </Badge>
          <span className="sr-only">{access === "read" ? "Reads data" : "Changes data"}</span>
          {approval ? (
            <Badge variant="warning" data-testid="capability-approval">
              <ShieldAlert aria-hidden="true" />
              Requires approval
            </Badge>
          ) : null}
        </div>
        <p className="text-muted-foreground font-mono text-[10.5px]">{capability.name}</p>
        {capability.description.length > 0 ? (
          <p className="text-muted-foreground mt-0.5 line-clamp-3 text-[12px]">{capability.description}</p>
        ) : null}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        label={`Allow ${capability.title || capability.name}`}
        testId="capability-switch"
        className="mt-1"
      />
    </li>
  );
}
