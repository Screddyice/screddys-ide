import { describe, expect, it } from "vite-plus/test";

import { sha } from "./SelfPromptCore.ts";
import {
  countTrailingSelfPrompts,
  decideContinuation,
  isInternalThreadTitle,
  isSelfPromptMessageId,
  isTextingAssistantTitle,
  parseImessageLedgerOrigins,
  selfPromptCommandId,
  selfPromptMode,
  type ContinuationInput,
} from "./threadSelfPrompt.ts";

const base = (overrides: Partial<ContinuationInput> = {}): ContinuationInput => ({
  title: "Unlock Bitwarden",
  goal: "Unlock Bitwarden on this Mac and sync the vault",
  status: "completed",
  pendingBlockingRequest: false,
  settled: false,
  snoozed: false,
  archived: false,
  mode: "auto",
  ledgerTaskDone: false,
  providerGoalComplete: false,
  lastAssistantText: "The CLI is signed in. Next I'll store the API key in the Keychain.",
  consecutiveSelfPrompts: 0,
  recentSelfPromptShas: [],
  ...overrides,
});

describe("decideContinuation", () => {
  it("continues an iMessage-origin chat toward the stated goal", () => {
    const decision = decideContinuation(base());
    expect(decision.action).toBe("continue");
    expect(decision.baseline).toBe("Store the Bitwarden API key in the Keychain.");
  });

  it("never auto-sends a Standard thread", () => {
    expect(decideContinuation(base({ mode: "standard" }))).toMatchObject({
      action: "skip",
      reason: expect.stringContaining("never auto-send"),
    });
  });

  it.each([
    ["auto", false, "auto"],
    ["standard", true, "standard"],
    [undefined, true, "auto"],
    [undefined, false, "standard"],
  ] as const)("a thread set to %s, from iMessage: %s, is %s", (chosen, fromImessage, mode) => {
    expect(selfPromptMode(chosen, fromImessage)).toBe(mode);
  });

  it("skips the Texting assistant and internal checks", () => {
    expect(isTextingAssistantTitle("Texting assistant")).toBe(true);
    expect(isInternalThreadTitle("session check")).toBe(true);
    expect(decideContinuation(base({ title: "Texting assistant" })).action).toBe("skip");
    expect(decideContinuation(base({ title: "memsync probe" })).action).toBe("skip");
  });

  it("stops when the goal is met", () => {
    expect(
      decideContinuation(
        base({
          lastAssistantText:
            "This completes the task. Bitwarden is unlocked and the vault is synced.",
        }),
      ).action,
    ).toBe("done");
    expect(decideContinuation(base({ ledgerTaskDone: true })).action).toBe("done");
    expect(decideContinuation(base({ providerGoalComplete: true })).action).toBe("done");
  });

  it("stops and prepares a plain-language text when Shawn is needed", () => {
    const decision = decideContinuation(
      base({ lastAssistantText: "Should I revoke the old key now?" }),
    );
    expect(decision.action).toBe("blocked");
    expect(decision.notify).toBe(
      "Unlock Bitwarden is waiting on you. Please check the chat and send what's needed so it can continue.",
    );
    expect(decision.notify).not.toMatch(/thread|mcp:|\/Users\//);
    expect(decideContinuation(base({ pendingBlockingRequest: true })).action).toBe("blocked");
    expect(decideContinuation(base({ status: "waiting" })).action).toBe("blocked");
  });

  it("stops after a turn cap or a repeated follow-up with no progress", () => {
    const cap = decideContinuation(base({ consecutiveSelfPrompts: 8 }));
    expect(cap.action).toBe("cap");
    expect(cap.notify).toContain("stopped after several automatic follow-ups");

    const continued = decideContinuation(base());
    const noProgress = decideContinuation(
      base({ recentSelfPromptShas: [sha(continued.baseline ?? "")] }),
    );
    expect(noProgress.action).toBe("no_progress");

    expect(
      decideContinuation(
        base({
          lastAssistantText:
            "Still working through the Keychain write and will retry the same store step.",
          previousAssistantText:
            "Still working through the Keychain write and will retry the same store step.",
        }),
      ).action,
    ).toBe("no_progress");
  });

  it("skips busy, settled, and chats with no finished turn", () => {
    expect(decideContinuation(base({ status: "running" })).action).toBe("skip");
    expect(decideContinuation(base({ settled: true })).action).toBe("skip");
    expect(decideContinuation(base({ snoozed: true })).action).toBe("skip");
    expect(decideContinuation(base({ status: "idle" })).action).toBe("skip");
  });

  it("sends a concrete billing action instead of a generic continue", () => {
    const decision = decideContinuation(
      base({
        title: "Billing date parsing",
        goal: "Fix the November invoice totals",
        lastAssistantText:
          "The billing suite is red. `src/billing/date.ts` throws when parsing 29 Feb in a non-leap year, and `src/billing/billing.test.ts` fails with `Expected 2024-02-29, received Invalid Date`. I have not changed the parser yet.",
        files: ["src/billing/date.ts", "src/billing/billing.test.ts"],
        errors: ["Expected 2024-02-29, received Invalid Date"],
      }),
    );
    expect(decision.action).toBe("continue");
    expect(decision.baseline).toBe("Run the failing billing tests and fix the date parsing.");
    expect(decision.baseline).not.toMatch(/continue|keep going/i);
  });

  it("does not invent a generic follow-up when there is no concrete next action", () => {
    const decision = decideContinuation(
      base({
        goal: null,
        title: "Thread notes",
        lastAssistantText: "Here is a summary of the options.",
      }),
    );
    expect(decision.action).toBe("skip");
    expect(decision.baseline).toBeUndefined();
  });
});

describe("iMessage ledger origin", () => {
  it("reads thread ids and goals without requiring newer ledger fields", () => {
    const origins = parseImessageLedgerOrigins({
      version: 1,
      tasks: [
        {
          threadId: "mcp:work-1",
          title: "Unlock Bitwarden",
          sourceText: "Unlock Bitwarden on this Mac and sync the vault",
          status: "running",
          lastNudgeAt: "2026-11-30T22:00:00.000Z",
        },
        {
          threadId: "mcp:done-1",
          title: "Install 1Password",
          sourceText: "Install 1Password",
          status: "done",
        },
        { title: "no thread yet", sourceText: "queued only" },
        null,
      ],
    });
    expect([...origins.threadIds]).toEqual(["mcp:work-1", "mcp:done-1"]);
    expect(origins.goals.get("mcp:work-1")).toBe("Unlock Bitwarden on this Mac and sync the vault");
    expect(origins.doneIds.has("mcp:done-1")).toBe(true);
    expect(origins.doneIds.has("mcp:work-1")).toBe(false);
  });
});

describe("self-prompt message ids", () => {
  it("tags and counts trailing automatic follow-ups", () => {
    expect(isSelfPromptMessageId(selfPromptCommandId("t1", "run-2"))).toBe(true);
    expect(isSelfPromptMessageId("message-3")).toBe(false);
    expect(
      countTrailingSelfPrompts(["message-1", "self-prompt:t1:run-1", "self-prompt:t1:run-2"]),
    ).toBe(2);
    expect(countTrailingSelfPrompts(["self-prompt:t1:run-1", "message-2"])).toBe(0);
  });
});
