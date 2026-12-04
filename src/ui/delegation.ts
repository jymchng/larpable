/**
 * The gate between "the user's delegation preferences" and "the tool the model is offered"
 * (PRD 09 §4, §7, §15).
 *
 * `toolsFor` in `src/agent/tools/index.ts` already refuses to offer `spawn_subagent` unless
 * `ToolContext.subagents != null` — it says so in a comment: *"a session with delegation disabled
 * in Settings (§15) has no port, so the model is never told it can spawn a subagent."* That
 * comment described the intent and nothing implemented it: every UI caller passed no port at all,
 * so the gate had never been exercised from the app. This function is the missing half, and it is
 * one pure function rather than a condition sprinkled through `App.tsx` so the rule is testable
 * without a session and cannot drift between the tool list and the context.
 *
 * Two reasons the answer is null, and both mean the same thing to a tool:
 *
 * 1. **The user switched delegation off** (§15 "Enabling/disabling subagents"). That is a
 *    decision, and it must win over a host that exists.
 * 2. **There is no host.** No runner has been built this session, so there is nothing to submit
 *    to. Offering `spawn_subagent` without one would be a tool that fails every time it is used.
 *
 * `maxConcurrent` is deliberately *not* applied here: it belongs to the host's `OrchestrationGate`
 * (one gate for the whole workspace, §7), and it is fixed at host construction. This module only
 * decides whether delegation exists at all.
 */

import type { SubagentHost } from "@/agent/subagent-host";
import type { SubagentDelegationOptions } from "@/agent/session";
import type { SubagentPort } from "@/agent/tools/types";
import { DEFAULT_SUBAGENT_PREFERENCES, type SubagentPreferences } from "@/ui/preferences";

/**
 * The delegation configuration a session should build, or null when delegation must not be offered.
 *
 * This is the same §15 rule as `subagentPortFor`, for the other way a caller can enable delegation: instead of
 * handing the session a `SubagentHost` it built itself, a caller can hand it `delegation` and let
 * `createAgentSession` construct the host and a real loop runner (PRD 09 §4, §8). The app uses this one,
 * because the app has no runner of its own — the session has the provider and the environment.
 *
 * `maxConcurrent` *is* passed here, unlike in `subagentPortFor`: the limit belongs to the host's gate, and the
 * host is what this configuration causes to be built. Changing it therefore needs a new session, which
 * `use-agent-chat` does (`subagents`/`delegation` is in the invalidation dependency list).
 */
export function subagentDelegationFor(
  preferences: SubagentPreferences | null | undefined,
  options: { waitMs?: number } = {},
): SubagentDelegationOptions | null {
  const resolved = preferences ?? DEFAULT_SUBAGENT_PREFERENCES;
  if (resolved.enabled !== true) return null;
  return {
    maxConcurrent: resolved.maxConcurrent,
    ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
  };
}

/**
 * The port a session should see, or null when delegation must not be offered.
 *
 * For a caller that builds its own `SubagentHost`. The app does not: it passes `delegation` above and lets
 * the session build one, because only the session has the provider and the guest to run the work in.
 *
 * `waitMs` is passed through rather than defaulted so a caller can shorten the wait in a test;
 * `spawnSubagentTool` supplies the production default when it is absent.
 */
export function subagentPortFor(
  preferences: SubagentPreferences | null | undefined,
  host: SubagentHost | null | undefined,
  waitMs?: number,
): SubagentPort | null {
  const enabled = (preferences ?? DEFAULT_SUBAGENT_PREFERENCES).enabled;
  // An explicit `=== false`-style comparison is not needed: `enabled` is typed boolean and the
  // default filled in above, and the persistence layer is what guarantees it stays a boolean
  // (`parseSubagentPreferences` reads it with `typeof === "boolean"`). A truthiness test here
  // would be the same bug one layer down, so the check is written as "is it on".
  if (enabled !== true) return null;
  if (host === null || host === undefined) return null;
  return waitMs === undefined ? { host } : { host, waitMs };
}
