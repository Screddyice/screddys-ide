import { describe, expect, it } from "vite-plus/test";

import {
  extractNextAction,
  followUpSuggestion,
  looksLikeGoalComplete,
  looksLikeUserQuestion,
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
