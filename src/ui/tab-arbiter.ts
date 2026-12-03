/**
 * Who is allowed to drive the preview tab (PRD 07 §9.3).
 *
 * §9.3 states the requirement and leaves the mechanism open:
 *
 * > The user and agent must be able to work with the same browser tab. … The system must make
 * > concurrent navigation and control behaviour explicit. **Never** let an agent unexpectedly take
 * > over a browser tab while the user is actively interacting with it. Provide clear control
 * > ownership or interaction arbitration.
 *
 * The rule here is the narrow reading of that sentence, because it is the one that is enforceable:
 * an agent may not act **while the user is actively interacting**, and it may not act **without
 * having been granted the tab**. Everything else — an agent *reading* a page the user is looking at
 * — is not a takeover and needs no permission, which is why `browser_snapshot` shipped before this
 * file existed.
 *
 * Three states, and the transitions are the whole design:
 *
 * ```
 *   user   ──grant()───▶ agent     the user handed the tab over
 *   agent  ──release()─▶ user      the agent finished, or the user took it back
 *   agent  ──interrupt()▶ user     the user touched the page: ownership is void *at once*
 * ```
 *
 * The last line is the one that matters. Ownership is not a lease a running tool may finish
 * honouring: the moment the user types into the page the agent's claim is gone, and a tool that was
 * mid-flight must fail rather than finish a half-applied interaction on a page the user has taken
 * back. That is why `beginAction` mints a token which is *re-checked* — a grant at the start of an
 * action does not survive an interruption during it.
 *
 * Deliberately absent: any timer, queue or retry. A tab that is busy is busy. The honest answer to
 * the agent is "the user has the tab"; a system that silently waited and then acted would be exactly
 * the unpredictable takeover §9.3 forbids.
 */

export type TabOwner = "user" | "agent";

export interface TabOwnership {
  owner: TabOwner;
  /** Why the tab is the agent's, for the UI to show. Null when the user owns it. */
  grantedFor: string | null;
  /** How many agent actions have begun without finishing. */
  inFlight: number;
}

/**
 * Why an agent action was refused. Rendered verbatim, so it says what to do next rather than
 * naming an internal state.
 */
export interface TabRefusal {
  code: "not-granted" | "interrupted";
  message: string;
}

/** Proof that an agent held the tab when its action began. Mutable validity, not a lease. */
export interface TabActionToken {
  /** Becomes false the moment the user takes the tab back. */
  readonly valid: boolean;
}

/** The wording for a refusal, in one place so no two tools phrase it differently. */
export const NOT_GRANTED_REFUSAL: TabRefusal = {
  code: "not-granted",
  message:
    "The preview tab belongs to the user right now, so this action was not performed. Ask them to hand the tab over (or explain what you would do and let them decide). Do not describe the page as if you had changed it.",
};

export const INTERRUPTED_REFUSAL: TabRefusal = {
  code: "interrupted",
  message:
    "The user took the tab back part-way through, so this action was abandoned and may be partly applied. Do not repeat it without asking: they are using the page.",
};

export class TabArbiter {
  #owner: TabOwner = "user";
  #grantedFor: string | null = null;
  #inFlight = 0;
  /**
   * Bumped on every change of *grant*. A token records the epoch it was minted under, so a grant
   * that follows an interruption is a different grant and cannot validate a stale token.
   */
  #epoch = 0;
  readonly #listeners = new Set<(ownership: TabOwnership) => void>();
  /**
   * The last snapshot handed out, reused until ownership actually changes.
   *
   * React's `useSyncExternalStore` compares snapshots by identity, so a getter that built a fresh
   * object each call would look like a change on every render and loop for ever. Returning the same
   * reference while the state is equal is what makes it safe to subscribe this way.
   */
  #cached: TabOwnership = Object.freeze({ owner: "user", grantedFor: null, inFlight: 0 });

  get ownership(): TabOwnership {
    return this.#cached;
  }

  /** True when an agent action would be allowed right now. */
  canAct(): boolean {
    return this.#owner === "agent";
  }

  subscribe(listener: (ownership: TabOwnership) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Hand the tab to the agent, naming what it is for.
   *
   * Called from the UI, never from a tool: an agent granting itself the tab is the takeover §9.3
   * rules out, and keeping the only caller on the user's side of the boundary is what makes that
   * enforceable rather than a convention.
   */
  grant(reason: string): void {
    this.#owner = "agent";
    this.#grantedFor = reason;
    this.#inFlight = 0;
    this.#epoch += 1;
    this.#emit();
  }

  /**
   * Give the tab back, unless an action is mid-flight — releasing then would let a tool that is
   * already executing believe it still holds the tab. The action's own `endAction` releases it, and
   * every `beginAction` is paired with one, so this cannot deadlock.
   */
  release(): void {
    if (this.#inFlight > 0) return;
    if (this.#owner === "user" && this.#grantedFor === null) return;
    this.#owner = "user";
    this.#grantedFor = null;
    this.#epoch += 1;
    this.#emit();
  }

  /**
   * The user did something to the page — a keypress, a click, a wheel. Ownership returns to them
   * at once, whatever the agent was doing.
   *
   * Unconditional on purpose: no confirmation, no deferring to the end of the agent's action. A page
   * that keeps moving after the user grabs it is precisely the behaviour being ruled out.
   */
  interrupt(): void {
    if (this.#owner === "user" && this.#inFlight === 0) return;
    this.#owner = "user";
    this.#grantedFor = null;
    this.#epoch += 1;
    this.#emit();
  }

  /**
   * Begin an agent action, or explain why it cannot start.
   *
   * Returns a token or a refusal, never both and never throws: every caller is a tool that has to
   * turn the result into a sentence for the model, and an exception would become a stack trace
   * instead of "the user is using the tab".
   */
  beginAction(): { token: TabActionToken } | { refusal: TabRefusal } {
    if (this.#owner !== "agent") return { refusal: NOT_GRANTED_REFUSAL };
    this.#inFlight += 1;
    const mintedAt = this.#epoch;
    this.#emit();
    // The getter closes over this instance and the epoch, so the token is independent of the
    // mutable fields above and cannot be forged by reading the public `ownership`.
    const arbiter = this;
    return {
      token: {
        get valid(): boolean {
          return arbiter.#owner === "agent" && arbiter.#epoch === mintedAt;
        },
      },
    };
  }

  /** Finish an action. Idempotent and safe after an interruption. */
  endAction(): void {
    if (this.#inFlight > 0) this.#inFlight -= 1;
    this.#emit();
  }

  #emit(): void {
    // Frozen because this exact object is handed to every subscriber *and* returned by the
    // `ownership` getter: one listener assigning to it would otherwise corrupt arbitration state
    // for everyone, including the next `beginAction` check.
    const next: TabOwnership = Object.freeze({
      owner: this.#owner,
      grantedFor: this.#grantedFor,
      inFlight: this.#inFlight,
    });
    const previous = this.#cached;
    if (
      previous.owner === next.owner &&
      previous.grantedFor === next.grantedFor &&
      previous.inFlight === next.inFlight
    ) {
      // Nothing changed in a way a subscriber can see, so keep the identity stable.
      return;
    }
    this.#cached = next;
    for (const listener of this.#listeners) listener(next);
  }
}
