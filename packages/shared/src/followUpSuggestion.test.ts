import { describe, expect, it } from "vite-plus/test";

import {
  extractNextAction,
  followUpSuggestion,
  looksLikeGoalComplete,
  looksLikeUserQuestion,
  threadHasAssistantAnswer,
  threadNeedsYou,
} from "./followUpSuggestion.ts";

describe("followUpSuggestion", () => {
  it("prefers an active plan over the latest reply", () => {
    expect(
      followUpSuggestion({
        hasActivePlan: true,
        goal: "Ship the billing fix",
        lastAssistant: "I opened the PR. Next I'll run tests.",
      }),
    ).toBe("Walk me through the first step of the plan.");
  });

  it("builds a prompt from the goal and a stated next step", () => {
    expect(
      followUpSuggestion({
        goal: "Unlock Bitwarden on this Mac",
        lastAssistant: "The CLI is signed in. Next I'll store the API key in the Keychain.",
      }),
    ).toBe(
      "Continue toward this goal: Unlock Bitwarden on this Mac. Next, store the API key in the Keychain.",
    );
  });

  it("falls back to the goal when the reply has no next step", () => {
    expect(
      followUpSuggestion({
        title: "Bitwarden setup",
        lastAssistant: "The official CLI is installed and signed in.",
      }),
    ).toMatch(/^Continue toward this goal: Bitwarden setup\./);
  });

  it("does not invent an answer when the assistant is asking the user", () => {
    expect(
      followUpSuggestion({
        goal: "Rotate the leaked key",
        lastAssistant: "Do you want me to revoke the old key now?",
      }),
    ).toBeNull();
    expect(looksLikeUserQuestion("Which option should I take?")).toBe(true);
  });

  it("offers nothing when the goal already looks complete", () => {
    expect(
      followUpSuggestion({
        goal: "Install 1Password",
        lastAssistant: "This completes the task. 1Password is installed and signed in.",
      }),
    ).toBeNull();
    expect(looksLikeGoalComplete("I finished the first step and will keep going.")).toBe(false);
  });

  it("uses the file-change and generic fallbacks when there is no goal", () => {
    expect(followUpSuggestion({ changedFiles: true, lastAssistant: "Edited two files." })).toBe(
      "Review the changes and verify that they work.",
    );
    expect(followUpSuggestion({ lastAssistant: "Here is a summary of the options." })).toBe(
      "What should I do next based on this?",
    );
    expect(followUpSuggestion({})).toBeNull();
  });
});

describe("extractNextAction", () => {
  it("reads a clearly marked next step", () => {
    expect(extractNextAction("All set for now.\nNext step: run the desktop install.")).toBe(
      "run the desktop install",
    );
  });
});

describe("looksLikeUserQuestion", () => {
  it("treats a trailing question or a request for approval as waiting on the user", () => {
    expect(looksLikeUserQuestion("Want me to merge it?")).toBe(true);
    expect(looksLikeUserQuestion("Please approve the deploy.")).toBe(true);
    expect(looksLikeUserQuestion("This is waiting on you to sign in.")).toBe(true);
    expect(looksLikeUserQuestion("Need you to paste the token.")).toBe(true);
  });

  it("ignores a question mark that only appears in code, and an earlier question followed by a statement", () => {
    expect(looksLikeUserQuestion("Done.\n```ts\nx ?? y\n```")).toBe(false);
    expect(looksLikeUserQuestion("Use `a?.b` now.")).toBe(false);
    expect(looksLikeUserQuestion("Why did it fail? A stale lockfile. Fixed.")).toBe(false);
    expect(looksLikeUserQuestion("All checks pass. The PR is merged.")).toBe(false);
  });
});

describe("threadNeedsYou", () => {
  it("is true when the last reply asks a question or is blocked on the user", () => {
    expect(threadNeedsYou({ lastAssistantText: "Should I open a PR?" })).toBe(true);
    expect(threadNeedsYou({ lastAssistantText: "Please sign in so I can continue." })).toBe(true);
    expect(threadNeedsYou({ pendingBlockingRequest: true, lastAssistantText: "Working." })).toBe(
      true,
    );
    expect(threadNeedsYou({ status: "waiting", lastAssistantText: "Working." })).toBe(true);
    expect(
      threadNeedsYou({ hasActionableProposedPlan: true, lastAssistantText: "Here is a plan." }),
    ).toBe(true);
  });

  it("is true when a finished turn never produced an answer, and false when work is still running or the goal is done", () => {
    expect(threadNeedsYou({ runFinished: true, lastAssistantText: null })).toBe(true);
    expect(threadNeedsYou({ runFinished: true, lastAssistantText: "   " })).toBe(true);
    expect(threadNeedsYou({ runFinished: true })).toBe(false);
    expect(threadNeedsYou({ runFinished: false, lastAssistantText: null })).toBe(false);
    expect(threadHasAssistantAnswer("The task is done.")).toBe(true);
    expect(threadNeedsYou({ lastAssistantText: "The task is done." })).toBe(false);
    expect(looksLikeGoalComplete("The task is done.")).toBe(true);
  });
});
