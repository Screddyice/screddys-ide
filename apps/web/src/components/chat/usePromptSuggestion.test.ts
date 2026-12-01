import {
  MessageId,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { localPromptSuggestion, offeredPromptSuggestion } from "./usePromptSuggestion";

const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const run = (
  id: RunId,
  ordinal: number,
  status: OrchestrationV2Run["status"],
  started = true,
): OrchestrationV2Run => ({
  id,
  threadId: ThreadId.make("thread-1"),
  ordinal,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-4-5" },
  providerThreadId: null,
  userMessageId: MessageId.make(`message-${ordinal}`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: now,
  startedAt: started ? now : null,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
});
const summary = (value: OrchestrationV2Run) => ({
  runId: value.id,
  status: value.status,
  requestedAt: null,
  startedAt: value.startedAt === null ? null : "2026-06-20T00:00:00.000Z",
  completedAt: "2026-06-20T00:00:00.000Z",
  assistantMessageId: null,
});

describe("offeredPromptSuggestion", () => {
  it("offers the finished turn's suggestion after a queued message was promoted to Steer", () => {
    const turn = run(RunId.make("run-1"), 1, "completed");
    const steered = run(RunId.make("run-2"), 2, "cancelled", false);
    const suggestion = { runId: turn.id, text: "run the tests" };

    expect(offeredPromptSuggestion(suggestion, summary(steered), [turn, steered])).toBe(suggestion);

    // A later run that did start still replaces the earlier turn's suggestion.
    const stopped = run(RunId.make("run-2"), 2, "cancelled");
    expect(offeredPromptSuggestion(suggestion, summary(stopped), [turn, stopped])).toBeNull();

    // Several never-started runs in a row still fall back to the turn that ran.
    const removed = run(RunId.make("run-3"), 3, "cancelled", false);
    expect(offeredPromptSuggestion(suggestion, summary(removed), [turn, steered, removed])).toBe(
      suggestion,
    );

    // A newer turn that completed behind the cancelled run owns the suggestion slot.
    const next = run(RunId.make("run-2"), 2, "completed");
    expect(offeredPromptSuggestion(suggestion, summary(removed), [turn, next, removed])).toBeNull();

    // Cached detail that predates the shell's cancelled run cannot vouch for what ran in between.
    const unseen = run(RunId.make("run-3"), 3, "cancelled", false);
    expect(offeredPromptSuggestion(suggestion, summary(unseen), [turn])).toBeNull();
  });
});

describe("localPromptSuggestion", () => {
  it("builds a Tab suggestion from the thread goal and last reply, and does not send it", () => {
    const runId = RunId.make("run-1");
    const suggestion = localPromptSuggestion(
      runId,
      [],
      [
        {
          item: {
            type: "assistant_message",
            runId,
            streaming: false,
            text: "The CLI is signed in. Next I'll store the API key in the Keychain.",
          },
        } as never,
      ],
      {
        title: "Unlock Bitwarden",
        goal: { objective: "Unlock Bitwarden on this Mac", status: "active" },
      },
    );
    expect(suggestion).toBe("Store the Bitwarden API key in the Keychain.");
  });

  it("reads the reply from the timeline, since structure items carry no streamed text", () => {
    const runId = RunId.make("run-1");
    const suggestion = localPromptSuggestion(
      runId,
      [
        {
          id: "m-1",
          kind: "message",
          createdAt: "2026-11-30T00:00:00.000Z",
          message: {
            role: "assistant",
            runId,
            streaming: false,
            text: "The CLI is signed in. Next I'll store the API key in the Keychain.",
          },
        } as never,
      ],
      [{ item: { type: "assistant_message", runId, streaming: false } } as never],
      {
        title: "Unlock Bitwarden",
        goal: { objective: "Unlock Bitwarden on this Mac", status: "active" },
      },
    );
    expect(suggestion).toBe(
      "Continue toward this goal: Unlock Bitwarden on this Mac. Next, store the API key in the Keychain.",
    );
  });

  it("offers no suggestion when the assistant is asking the user a question", () => {
    const runId = RunId.make("run-1");
    expect(
      localPromptSuggestion(
        runId,
        [],
        [
          {
            item: {
              type: "assistant_message",
              runId,
              streaming: false,
              text: "Do you want me to revoke the old key now?",
            },
          } as never,
        ],
        { title: "Rotate the key", goal: null },
      ),
    ).toBeNull();
  });

  it("builds a concrete suggestion from failing tests and an error in the last reply", () => {
    const runId = RunId.make("run-1");
    expect(
      localPromptSuggestion(
        runId,
        [],
        [
          {
            item: {
              type: "assistant_message",
              runId,
              streaming: false,
              text: "The billing suite is red. `src/billing/date.ts` throws when parsing 29 Feb in a non-leap year, and `src/billing/billing.test.ts` fails with `Expected 2024-02-29, received Invalid Date`. I have not changed the parser yet.",
            },
          } as never,
        ],
        {
          title: "Billing date parsing",
          goal: { objective: "Fix the November invoice totals", status: "active" },
        },
      ),
    ).toBe("Run the failing billing tests and fix the date parsing.");
  });

  it("still offers a concrete suggestion when the last reply is not tagged with the run id", () => {
    const runId = RunId.make("run-1");
    expect(
      localPromptSuggestion(
        runId,
        [],
        [
          {
            item: {
              type: "assistant_message",
              runId: RunId.make("run-other"),
              streaming: false,
              text: "Answer 0 for thread-model-pick.\n\n- checked `Sidebar.tsx`\n- ran the tests\n\nThe width is now `clamp(next, MIN_WIDTH, MAX_WIDTH)`, so the layout no longer jumps.",
            },
          } as never,
        ],
        { title: "Thread thread-model-pick", goal: null },
      ),
    ).toBe("Confirm the Sidebar.tsx change so the layout no longer jumps.");
  });

  it("uses live assistant text when the structure item has had its body stripped", () => {
    const runId = RunId.make("run-1");
    const reply =
      "Answer 0 for thread-model-pick.\n\n- checked `Sidebar.tsx`\n- ran the tests\n\nThe width is now `clamp(next, MIN_WIDTH, MAX_WIDTH)`, so the layout no longer jumps.";
    expect(
      localPromptSuggestion(
        runId,
        [],
        [
          {
            item: {
              type: "assistant_message",
              runId,
              streaming: false,
            },
          } as never,
        ],
        { title: "Thread thread-model-pick", goal: null },
        false,
        reply.replaceAll("\\n", "\n"),
      ),
    ).toBe("Confirm the Sidebar.tsx change so the layout no longer jumps.");
  });
});
