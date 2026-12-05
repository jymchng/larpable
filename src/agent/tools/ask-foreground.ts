/**
 * `ask_foreground` — §12's "requests for clarification" and "requests for additional instructions".
 *
 * ## Why a tool and not a message the model can just write
 *
 * A subagent that needs a decision has, without this, exactly one option: stop, and put the question in its
 * final summary. That is not a request for clarification, it is a completed task with a question in it — the
 * work is lost, the branch is left half-done, and the foreground has to start the task again to answer. A
 * request that does not *wait* is not a request.
 *
 * So this tool blocks. It emits a structured event (so the question is visible in the panel as a question, not
 * as progress prose), then parks the loop's turn until the foreground sends the next instruction to this task.
 * The answer arrives as an ordinary instruction and is folded into the next provider request by the mechanism
 * that already existed for the foreground → subagent channel. §12 wanted one authoritative channel; this adds
 * a direction, not a second channel.
 *
 * ## What it deliberately does not offer
 *
 * - **No peer-to-peer.** The question goes to "the foreground", not to another task, and there is no
 *   parameter naming who to ask. §12 forbids peer messaging and a recipient parameter would be that feature
 *   wearing a hat.
 * - **No fire-and-forget.** There is no "ask and continue" mode. A question the asker does not wait for is a
 *   statement, and the model already has `report`-style prose for those.
 * - **No unbounded wait.** The timeout is on the inbox (the host's own budget); when it returns `null`, the
 *   tool reports "nobody answered" and the model must proceed or stop. Reporting `null` as an empty answer
 *   would let the model believe a decision had been made.
 *
 * ## The honesty note the model reads
 *
 * The result text says whether an answer arrived and, when it did not, that the question was **not** answered
 * — including the case where the run is ending. A model that reads "no answer" as silence will restate its
 * question; a model that reads "the task is being cancelled" will stop. The two cases are worded differently
 * for that reason.
 */

import { defineTool, failure, success, type AgentTool } from "./types";
import type { InstructionInbox } from "@/agent/subagent-host";

/** What the tool needs from the run: the inbox it was handed, and how to announce a question. */
export interface AskForegroundPort {
  /**
   * The chat channel to the foreground. `ask` resolves with the next instruction, or `null` when nobody is
   * going to answer (cancelled, shut down, or timed out).
   */
  inbox: InstructionInbox;
  /**
   * Announce the question so it reaches the panel and the foreground's `list_subagents` view, and return the
   * function that withdraws it.
   *
   * Separate from `ask` because the announcement must happen *before* waiting: a question that only becomes
   * visible when it is answered is invisible exactly while it is blocking, which is the period that matters.
   * The withdrawal is returned rather than left to the caller so that "announced" and "still pending" cannot
   * drift: whatever sets it is the thing that clears it.
   */
  announce: (question: string) => () => void;
  /** The run's abort signal: a cancelled run must not stay parked, and the tool reports that, not a timeout. */
  signal?: AbortSignal;
}

/** How long a subagent waits for an answer before giving up. Long: a person may be reading the question. */
const DEFAULT_ANSWER_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Build the tool over a port.
 *
 * A factory rather than a module-level constant because the inbox and the announcement are per-run: one
 * subagent's question must arrive on that subagent's channel, and a shared tool instance would send every
 * task's question down whichever run last built it.
 */
export function askForegroundTool(port: AskForegroundPort, options: { timeoutMs?: number } = {}): AgentTool {
  const timeoutMs = options.timeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS;
  return defineTool(
    {
      name: "ask_foreground",
      description:
        // §12 lists "requests for clarification" and "requests for additional instructions" as two kinds. They
        // share this tool on purpose: the answer travels the same channel either way, and a second tool with
        // the same signature and the same wait would be a second thing to get wrong. Named here so the model
        // knows both are in scope, rather than only discovering the second by accident.
        "Ask the agent that delegated this task a question, and wait for its answer. Use this to request " +
        "clarification — an ambiguity that would change what you build, a missing credential, two " +
        "instructions that contradict each other — or to request additional instructions when what you were " +
        "given does not cover the work in front of you. Do not use it to report progress or to ask whether " +
        "you are doing well. The answer arrives as text, in this tool's result. If nobody answers before the " +
        "wait expires you are told so explicitly, and must then either continue with the most reasonable " +
        "reading or stop and say what you needed.",
      // Not read-only: it changes the run's own state (it parks a turn) and asks for a decision, so a
      // permission layer that treated it as a pure read would be describing it wrongly.
      readOnly: false,
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description:
              "The question, in one or two sentences. Say what you need decided and what the options are, or " +
              "what instruction you are missing and why the task cannot proceed without it; the answerer has " +
              "not seen your reasoning, only this text.",
          },
        },
        required: ["question"],
        description: "The question to send to the foreground agent",
      },
    },
    async (args, context) => {
      const question = typeof args.question === "string" ? args.question.trim() : "";
      if (question.length === 0) {
        // Not a question: an empty ask would park the run until the timeout and then report "no answer",
        // which reads to the model as "the foreground declined to answer" rather than "you sent nothing".
        return failure("ask_foreground needs a question: the `question` argument was empty, so nothing was sent.");
      }

      // Announced before the wait, so it is visible while it blocks.
      const withdraw = port.announce(question);

      if (port.inbox.ask === undefined) {
        // A runner whose host cannot answer (an older host, a Worker host that only implements `drain`). Said
        // plainly, because the model's next move depends on it: waiting is impossible, so it must not wait.
        return failure(
          "This task's host cannot answer questions, so the question was not delivered. Proceed with the most " +
            "reasonable reading and say in your final summary what you would have asked.",
          { unavailable: true },
        );
      }

      const signal = context.signal ?? port.signal;
      let answer: string | null;
      try {
        answer = await port.inbox.ask(question, {
          timeoutMs,
          ...(signal === undefined ? {} : { signal }),
        });
      } finally {
        // Cleared however the wait ended — answer, timeout, cancellation or a throw — because a question left
        // in `pendingQuestions()` after it stopped blocking is the foreground waiting on itself.
        withdraw();
      }

      if (answer === null) {
        // Two different facts, and the model must not conflate them: cancelled means stop now, timed out
        // means carry on. `signal.aborted` is the discriminator, and it is read *after* the wait because
        // that is when it is true.
        if (signal?.aborted === true) {
          return failure(
            "This task was cancelled while waiting, so the question was not answered. Stop now: do not start " +
              "new work and do not assume an answer.",
            { answered: false, cancelled: true },
          );
        }
        return failure(
          "No answer arrived, so the question is unanswered — nobody has decided this for you. Do not treat " +
            "this as approval. Either proceed with the most reasonable reading and say so in your summary, or " +
            "stop and report what you needed.",
          { answered: false, timedOut: true },
        );
      }

      return success(`The foreground answered: ${answer}`, { answered: true, answer });
    },
  );
}
