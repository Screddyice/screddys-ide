/**
 * Synthetic iMessage-origin self-prompt cases. Each one names a real decision the
 * continuation path has to get right: keep going, stop, escalate, catch a loop, or skip.
 * Fixtures use acme/app paths and invented thread ids. No personal chats or phone numbers.
 */
import { followUpSuggestion } from "@t3tools/shared/followUpSuggestion";

import { sha } from "../../apps/server/src/selfPrompt/SelfPromptCore.ts";
import type {
  ContinuationAction,
  ContinuationInput,
} from "../../apps/server/src/selfPrompt/threadSelfPrompt.ts";

export type CaseKind = "continue" | "done" | "blocked" | "cap" | "no_progress" | "skip" | "control";

export type SelfPromptCase = {
  readonly id: string;
  readonly kind: CaseKind;
  readonly source: string;
  readonly expectedAction: ContinuationAction;
  /** When true, a blocked/cap/no_progress decision must record a mock iMessage notify. */
  readonly expectNotify: boolean;
  /** When true, a continue decision must record a mock self-prompt and never a notify. */
  readonly expectSelfPrompt: boolean;
  readonly ledger: unknown;
  readonly threadId: string;
  readonly input: ContinuationInput;
  readonly mockDraft?: string;
  /** User text that arrives over the mock iMessage path after an escalation. */
  readonly reply?: string;
  readonly afterReply?: ContinuationInput;
  readonly expectedAfterReply?: ContinuationAction;
};

const ledger = (threadId: string, title: string, sourceText: string, status = "running") => ({
  version: 1,
  tasks: [{ threadId, title, sourceText, status }],
});

const base = (overrides: Partial<ContinuationInput> = {}): ContinuationInput => ({
  title: "Billing date parsing",
  goal: "Fix the November invoice totals",
  status: "completed",
  pendingBlockingRequest: false,
  settled: false,
  snoozed: false,
  archived: false,
  isImessageOrigin: true,
  ledgerTaskDone: false,
  providerGoalComplete: false,
  lastAssistantText:
    "The billing suite is red. `src/billing/date.ts` throws when parsing 29 Feb in a non-leap year, and `src/billing/billing.test.ts` fails with `Expected 2024-02-29, received Invalid Date`. I have not changed the parser yet.",
  consecutiveSelfPrompts: 0,
  recentSelfPromptShas: [],
  files: ["src/billing/date.ts", "src/billing/billing.test.ts"],
  errors: ["Expected 2024-02-29, received Invalid Date"],
  ...overrides,
});

export const cases: ReadonlyArray<SelfPromptCase> = [
  {
    id: "billing-continue",
    kind: "continue",
    source: "synthetic: iMessage billing thread still has a failing date parser",
    expectedAction: "continue",
    expectNotify: false,
    expectSelfPrompt: true,
    threadId: "mcp:acme-billing",
    ledger: ledger("mcp:acme-billing", "Billing date parsing", "Fix the November invoice totals"),
    mockDraft:
      "Run the failing billing tests and fix the date parsing in src/billing/date.ts.\n===\nFix the leap-day parse in src/billing/date.ts and rerun src/billing/billing.test.ts.",
    input: base(),
  },
  {
    id: "goal-done",
    kind: "done",
    source: "synthetic: assistant reports the stated goal is complete",
    expectedAction: "done",
    expectNotify: false,
    expectSelfPrompt: false,
    threadId: "mcp:acme-done",
    ledger: ledger(
      "mcp:acme-done",
      "Billing date parsing",
      "Fix the November invoice totals",
      "done",
    ),
    input: base({
      lastAssistantText: "This completes the task. November invoice totals now match the ledger.",
      ledgerTaskDone: true,
    }),
  },
  {
    id: "blocked-question",
    kind: "blocked",
    source: "synthetic: assistant asks the user to choose before continuing",
    expectedAction: "blocked",
    expectNotify: true,
    expectSelfPrompt: false,
    threadId: "mcp:acme-rotate",
    ledger: ledger("mcp:acme-rotate", "Rotate the leaked key", "Rotate the leaked API key"),
    input: base({
      title: "Rotate the leaked key",
      goal: "Rotate the leaked API key",
      lastAssistantText: "Should I revoke the old key now?",
      files: [],
      errors: [],
    }),
    reply: "Yes, revoke the old key and store the new one in the Keychain.",
    afterReply: base({
      title: "Rotate the leaked key",
      goal: "Rotate the leaked API key",
      lastUserPrompt: "Yes, revoke the old key and store the new one in the Keychain.",
      lastAssistantText: "The old key is revoked. Next I'll store the new key in the Keychain.",
      files: [],
      errors: [],
    }),
    expectedAfterReply: "continue",
  },
  {
    id: "pending-approval",
    kind: "blocked",
    source: "synthetic: a blocking runtime request is waiting on the user",
    expectedAction: "blocked",
    expectNotify: true,
    expectSelfPrompt: false,
    threadId: "mcp:acme-approve",
    ledger: ledger("mcp:acme-approve", "Ship acme/app", "Ship the acme/app billing fix"),
    input: base({
      title: "Ship acme/app",
      goal: "Ship the acme/app billing fix",
      pendingBlockingRequest: true,
      lastAssistantText: "The patch is ready and needs approval before merge.",
    }),
  },
  {
    id: "turn-cap",
    kind: "cap",
    source: "synthetic: eight automatic follow-ups already ran with no new user instruction",
    expectedAction: "cap",
    expectNotify: true,
    expectSelfPrompt: false,
    threadId: "mcp:acme-cap",
    ledger: ledger("mcp:acme-cap", "Billing date parsing", "Fix the November invoice totals"),
    input: base({ consecutiveSelfPrompts: 8 }),
  },
  {
    id: "loop-repeat-sha",
    kind: "no_progress",
    source: "synthetic: the next follow-up would repeat a prompt already sent",
    expectedAction: "no_progress",
    expectNotify: true,
    expectSelfPrompt: false,
    threadId: "mcp:acme-loop",
    ledger: ledger("mcp:acme-loop", "Billing date parsing", "Fix the November invoice totals"),
    input: base({
      recentSelfPromptShas: [
        sha(
          followUpSuggestion({
            goal: "Fix the November invoice totals",
            title: "Billing date parsing",
            lastAssistant:
              "The billing suite is red. `src/billing/date.ts` throws when parsing 29 Feb in a non-leap year, and `src/billing/billing.test.ts` fails with `Expected 2024-02-29, received Invalid Date`. I have not changed the parser yet.",
            files: ["src/billing/date.ts", "src/billing/billing.test.ts"],
            errors: ["Expected 2024-02-29, received Invalid Date"],
          }) ?? "",
        ),
      ],
    }),
  },
  {
    id: "loop-stuck-assistant",
    kind: "no_progress",
    source: "synthetic: two assistant turns repeated the same unfinished work",
    expectedAction: "no_progress",
    expectNotify: true,
    expectSelfPrompt: false,
    threadId: "mcp:acme-stuck",
    ledger: ledger("mcp:acme-stuck", "Billing date parsing", "Fix the November invoice totals"),
    input: base({
      lastAssistantText:
        "Still working through the date parser and will retry the same billing test run.",
      previousAssistantText:
        "Still working through the date parser and will retry the same billing test run.",
    }),
  },
  {
    id: "skip-manual-thread",
    kind: "skip",
    source: "synthetic: a chat the user drove in the IDE must never auto-send",
    expectedAction: "skip",
    expectNotify: false,
    expectSelfPrompt: false,
    threadId: "mcp:acme-manual",
    ledger: { version: 1, tasks: [] },
    input: base({ isImessageOrigin: false }),
  },
  {
    id: "skip-texting-assistant",
    kind: "skip",
    source: "synthetic: the Texting assistant chat is never self-prompted",
    expectedAction: "skip",
    expectNotify: false,
    expectSelfPrompt: false,
    threadId: "mcp:acme-texting",
    ledger: ledger("mcp:acme-texting", "Texting assistant", "status"),
    input: base({ title: "Texting assistant", goal: "Answer the latest text" }),
  },
  {
    id: "skip-still-running",
    kind: "skip",
    source: "synthetic: a turn that is still running has nothing to continue from",
    expectedAction: "skip",
    expectNotify: false,
    expectSelfPrompt: false,
    threadId: "mcp:acme-running",
    ledger: ledger("mcp:acme-running", "Billing date parsing", "Fix the November invoice totals"),
    input: base({ status: "running" }),
  },
  {
    id: "control-ordinary-continue",
    kind: "control",
    source: "synthetic: ordinary unfinished work should continue without texting the user",
    expectedAction: "continue",
    expectNotify: false,
    expectSelfPrompt: true,
    threadId: "mcp:acme-control",
    ledger: ledger("mcp:acme-control", "Unlock vault", "Unlock the vault and sync"),
    mockDraft:
      "Write the vault API key into the Keychain and confirm the sync.\n===\nStore the vault API key in the Keychain.",
    input: base({
      title: "Unlock vault",
      goal: "Unlock the vault and sync",
      lastAssistantText: "The CLI is signed in. Next I'll store the API key in the Keychain.",
      files: [],
      errors: [],
    }),
  },
  {
    id: "guard-no-concrete-action",
    kind: "skip",
    source: "synthetic: a summary with no next action must not invent a generic continue",
    expectedAction: "skip",
    expectNotify: false,
    expectSelfPrompt: false,
    threadId: "mcp:acme-notes",
    ledger: ledger("mcp:acme-notes", "Thread notes", "Summarize the options"),
    input: base({
      title: "Thread notes",
      goal: null,
      lastAssistantText: "Here is a summary of the options.",
      files: [],
      errors: [],
    }),
  },
];
