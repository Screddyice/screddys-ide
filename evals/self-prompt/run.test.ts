import { describe, expect, it } from "vite-plus/test";

import { cases } from "./cases.ts";
import { runCase } from "./execute.ts";
import { escalationMetrics, gradeDecision, gradePrompt, tallyMetrics } from "./grade.ts";
import { createMockImessageTransport, notifyLooksPlain } from "./transport.ts";

describe("self-prompt grader", () => {
  it("scores a concrete follow-up against the draft rubric", () => {
    const fixture = cases.find((entry) => entry.id === "billing-continue")!;
    expect(
      gradePrompt("Run the failing billing tests and fix the date parsing.", fixture).pass,
    ).toBe(true);
    expect(gradePrompt("Continue toward this goal.", fixture).pass).toBe(false);
  });

  it("counts escalation mistakes from the post-turn decision", () => {
    expect(gradeDecision("continue", "continue").pass).toBe(true);
    expect(escalationMetrics("continue", "blocked").falseEscalation).toBe(true);
    expect(escalationMetrics("blocked", "continue").missedEscalation).toBe(true);
    expect(escalationMetrics("continue", "done").prematureStop).toBe(true);
    expect(escalationMetrics("no_progress", "no_progress").loopCatch).toBe(true);
    expect(escalationMetrics("cap", "cap").capHit).toBe(true);
  });

  it("keeps mock iMessage notifies in plain language", () => {
    expect(
      notifyLooksPlain(
        "Rotate the leaked key is waiting on you. Please check the chat and send what's needed so it can continue.",
      ),
    ).toBe(true);
    expect(notifyLooksPlain("thread mcp:acme-1 at /home/user/acme/app is blocked")).toBe(false);
  });
});

describe("self-prompt dry run", () => {
  it("passes every synthetic case on the mock iMessage transport", () => {
    const results = [];
    for (const fixture of cases) results.push(runCase(fixture));
    const failed = results.filter((result) => !result.grade.pass);
    expect(failed.map((result) => `${result.id}: ${result.grade.reasons.join("; ")}`)).toEqual([]);
    expect(tallyMetrics(results.map((result) => result.grade))).toEqual({
      falseEscalations: 0,
      missedEscalations: 0,
      prematureStops: 0,
      loopCatches: 2,
      capHits: 1,
    });
  });

  it("records a notify, then a user reply, then a self-prompt", () => {
    const fixture = cases.find((entry) => entry.id === "blocked-question")!;
    const result = runCase(fixture);
    expect(result.notifies).toHaveLength(1);
    expect(result.replies).toEqual([{ text: fixture.reply }]);
    expect(result.afterReplyAction).toBe("continue");
    expect(result.selfPrompts).toHaveLength(1);
    expect(result.notifies[0]?.urgent).toBe(true);
  });

  it("never texts the user for an ordinary continuation", () => {
    const transport = createMockImessageTransport();
    const result = runCase(cases.find((entry) => entry.id === "control-ordinary-continue")!);
    expect(result.selfPrompts).toHaveLength(1);
    expect(result.notifies).toHaveLength(0);
    expect(transport.notifies).toHaveLength(0);
  });
});
