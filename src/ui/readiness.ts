/**
 * The first-run readiness notice: why creation or the agent cannot act yet, what happens
 * next, and which canonical destination fixes it (audit PRD §6 P1, §4.1).
 *
 * Why a module and not a sentence in `App.tsx`: the audit's finding was not that the
 * wording was missing but that it was *single-voiced* — one line conflated the two
 * independent prerequisites this product has. Linux readiness enables creating and building
 * a project at all; provider readiness enables the agent's execution. A user whose machine
 * is up and whose provider is missing needs a different sentence, a different next step and
 * a different destination than one whose machine never booted. Five states, each with its
 * own copy, and every action a link to the destination that owns the fix — System Status
 * for machine facts, AI settings for provider configuration. No duplicate owner is created
 * here: this module describes, the canonical pages act.
 *
 * The ordering follows `availability.ts`'s rule: a missing provider is not worth mentioning
 * while there is no machine to use it with, and a failed machine outranks a booting one.
 * Like `availability.ts`, this is a pure function of status values — testable without a
 * React tree, immune to the stale-closure bug that module documents.
 */

import { statusLabel, type EnvironmentStatus } from "@/env/status";

/** Where a notice's action lands, as the kind of the canonical destination. */
export type ReadinessActionKind = "diagnostics" | "provider";

export interface ReadinessAction {
  kind: ReadinessActionKind;
  /** The visible label. Names the destination, never a vague "fix it". */
  label: string;
}

export interface ReadinessNotice {
  /** The state, in plain words, visible — never tooltip-only (PRD §7 "visible next action"). */
  message: string;
  /** What the user can do next, and what is preserved meanwhile. Null when nothing to add. */
  detail: string | null;
  /** Zero, one or two canonical destinations, in reading order. */
  actions: readonly ReadinessAction[];
}

export interface ReadinessInput {
  /** The Linux machine's current status, as the environment snapshot reports it. */
  machineStatus: EnvironmentStatus;
  /** False when the browser itself cannot run the environment (the support probe said so). */
  supportOk: boolean;
  /** `settingsProblem`'s sentence, or null when the agent's provider can run. */
  providerProblem: string | null;
}

const OPEN_STATUS: ReadinessAction = { kind: "diagnostics", label: "Open diagnostics in Settings" };
const OPEN_PROVIDER: ReadinessAction = { kind: "provider", label: "Open AI settings" };

/**
 * The notice for the landing composer, or null when there is nothing to explain: the
 * machine is ready and the provider can run, so creation and the agent both work.
 */
export function readinessNoticeFor(input: ReadinessInput): ReadinessNotice | null {
  const { machineStatus, supportOk, providerProblem } = input;

  if (machineStatus === "ready") {
    if (providerProblem === null) return null;
    // The machine is up, so creation and builds stay available; only the agent waits.
    // Saying so is the difference between "everything is broken" and "one step remains".
    return {
      message: "The Linux machine is ready — projects can be created and built here.",
      detail: `The agent cannot start yet: ${lowerFirst(providerProblem)} You can create the project now; it begins building, and the agent picks up as soon as this is fixed.`,
      actions: [OPEN_PROVIDER],
    };
  }

  // The machine is not ready. An unsupported browser is its own sentence: no amount of
  // booting fixes it, and Settings diagnostics is where the exact missing requirement is listed.
  if (!supportOk) {
    return {
      message: "This browser cannot run the Linux environment that websites are built and previewed in.",
      detail: "Creation is unavailable here until the requirements are met — Settings diagnostics lists exactly what is missing.",
      actions: [OPEN_STATUS],
    };
  }

  switch (machineStatus) {
    case "initializing":
    case "booting":
      // The booting state is the one notice the user asked to be quiet: the headline says what is
      // happening, and nothing else. The old version added "Type now: your prompt is kept…" (a
      // reassurance that reads as another instruction to obey) and an "Open diagnostics in
      // Settings" action (a destination with nothing to fix there — the machine is booting, which
      // is what it is supposed to do). The fields are `null` / empty rather than removed, because
      // `ReadinessNotice.detail` and `.actions` are required; the renderer skips empty ones.
      return {
        message: "Linux is starting — the machine that builds and previews your website is on its way.",
        detail: null,
        actions: [],
      };
    case "error":
      return {
        message: "The Linux environment failed to start.",
        detail: "Retry the boot from Settings diagnostics; your prompt stays here in the meantime.",
        actions: [OPEN_STATUS],
      };
    case "stopped":
      return {
        message: "The Linux machine is stopped.",
        detail: "Start it again from Settings diagnostics; your prompt stays here in the meantime.",
        actions: [OPEN_STATUS],
      };
    case "idle":
    default:
      return {
        message: "The Linux machine has not started yet — websites are created, built and previewed inside it.",
        detail: "Boot it from Settings diagnostics, or type now: your prompt waits here while it starts.",
        actions: [OPEN_STATUS],
      };
  }
}

/** "Choose a model: …" → "choose a model: …", for the middle of a sentence. */
function lowerFirst(sentence: string): string {
  if (sentence.length === 0) return sentence;
  const first = sentence[0];
  if (first === undefined) return sentence;
  return first.toLowerCase() + sentence.slice(1);
}

/** The machine's status as the status line spells it, lower-case — shared by the details. */
export function machineStatusPhrase(status: EnvironmentStatus): string {
  return statusLabel(status).toLowerCase();
}
