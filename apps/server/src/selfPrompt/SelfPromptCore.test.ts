import { describe, expect, it } from "@effect/vitest";

import {
  applyLessons,
  buildCandidates,
  buildDraftPrompt,
  buildJevRequest,
  ensureMustKeep,
  heuristicConsultLessons,
  parseDrafts,
  parseLessons,
  readJevVerdict,
  type SelfPromptRequest,
  selfPromptGoal,
} from "./SelfPromptCore.ts";

const request: SelfPromptRequest = {
  site: "delegated_task",
  goal: "Ship the billing page",
  baseline: "Fix the billing page",
  route: { instanceId: "claudeAgent", model: "claude-sonnet-4-6", source: "delegate-target" },
};

const receipt = (answers: Record<string, unknown>) => ({
  id: "gen-dec-1",
  model: "typesafe/jev-1.13",
  answers,
  usage: { cost: 0.00002 },
});
const choice = (picked: string, probabilities: Record<string, number>) => ({
  type: "choice",
  choice: picked,
  confidence: probabilities[picked],
  probabilities,
});

describe("drafts", () => {
  it("asks for alternatives sized to the routed model and keeps required text", () => {
    const prompt = buildDraftPrompt({ ...request, mustKeep: "Do not repeat state changes." });
    expect(prompt).toContain("claudeAgent / claude-sonnet-4-6");
    expect(prompt).toContain("<must_keep>\nDo not repeat state changes.");
    expect(prompt).toContain("Fix the billing page");
  });

  it("splits drafts on === lines, drops duplicates of the baseline and caps at three", () => {
    const drafts = parseDrafts(
      "Version 1: Fix the billing page totals and run its tests\n===\nFix the billing page\n===\nThird draft prompt here\n===\nFourth draft prompt\n===\nFifth draft prompt",
      "Fix the billing page",
    );
    expect(drafts).toEqual([
      "Fix the billing page totals and run its tests",
      "Third draft prompt here",
      "Fourth draft prompt",
    ]);
  });

  it("re-appends safety text a draft dropped", () => {
    expect(ensureMustKeep("Resume", "Check first.")).toBe("Resume\n\nCheck first.");
    expect(ensureMustKeep("Resume. Check first.", "Check first.")).toBe("Resume. Check first.");
    const candidates = buildCandidates({ ...request, mustKeep: "Check first." }, ["Draft A"]);
    expect(candidates.map((c) => [c.id, c.origin])).toEqual([
      ["c1", "baseline"],
      ["c2", "model_draft"],
    ]);
    expect(candidates[1]!.text).toBe("Draft A\n\nCheck first.");
  });
});

describe("JEV request", () => {
  it("asks for the best prompt, each rubric line and the Smart Agents gate in one call", () => {
    const payload = buildJevRequest(request, buildCandidates(request, ["Draft A", "Draft B"]));
    expect(Object.keys(payload.questions)).toEqual([
      "best_prompt",
      "specific",
      "grounded",
      "testable",
      "model_fit",
      "consult_lessons",
    ]);
    expect(Object.keys((payload.questions.best_prompt as { criteria: object }).criteria)).toEqual([
      "c1",
      "c2",
      "c3",
      "needs_review",
    ]);
    expect(payload.state.text).toContain("<c2>\nDraft A\n</c2>");
  });

  it("only asks the gate when there is nothing to compare", () => {
    const payload = buildJevRequest(request, buildCandidates(request, []));
    expect(Object.keys(payload.questions)).toEqual(["consult_lessons"]);
  });
});

describe("verdict", () => {
  const candidates = buildCandidates(request, ["Draft A", "Draft B"]);
  const p = { c1: 0.05, c2: 0.9, c3: 0.05, needs_review: 0 };

  it("takes a confident pick with its score, rubric wins and lessons yes", () => {
    const verdict = readJevVerdict(
      receipt({
        best_prompt: choice("c2", p),
        specific: choice("c2", p),
        grounded: choice("c1", { c1: 0.6, c2: 0.3, c3: 0.1 }),
        testable: choice("c2", p),
        model_fit: choice("c3", { c1: 0.1, c2: 0.2, c3: 0.7 }),
        consult_lessons: choice("yes", { yes: 0.93, no: 0.07 }),
      }),
      candidates,
    );
    expect(verdict).toMatchObject({
      winner: "c2",
      decidedBy: "jev",
      score: 0.9,
      rubricWins: ["specific", "testable"],
      consultLessons: true,
      receipt: "gen-dec-1",
      costUsd: 0.00002,
    });
    expect(verdict.reason).toContain("lessons yes (0.93)");
  });

  it("keeps the baseline when JEV is unsure and the rubric votes are split", () => {
    const split = { c1: 0.4, c2: 0.35, c3: 0.25, needs_review: 0 };
    const verdict = readJevVerdict(
      receipt({
        best_prompt: choice("c1", split),
        specific: choice("c2", { c1: 0.3, c2: 0.4, c3: 0.3 }),
        grounded: choice("c1", split),
        testable: choice("c3", { c1: 0.3, c2: 0.3, c3: 0.4 }),
        model_fit: choice("c2", { c1: 0.3, c2: 0.4, c3: 0.3 }),
        consult_lessons: choice("no", { yes: 0.1, no: 0.9 }),
      }),
      candidates,
    );
    expect(verdict.winner).toBe("c1");
    expect(verdict.decidedBy).toBe("jev-uncertain-baseline");
    expect(verdict.consultLessons).toBe(false);
  });

  it("uses the rubric votes when the overall pick is unsure but one candidate leads", () => {
    const lead = { c1: 0.1, c2: 0.75, c3: 0.15, needs_review: 0 };
    const verdict = readJevVerdict(
      receipt({
        best_prompt: choice("c2", { c1: 0.3, c2: 0.55, c3: 0.15 }),
        specific: choice("c2", lead),
        grounded: choice("c2", lead),
        testable: choice("c2", lead),
        model_fit: choice("c2", lead),
        consult_lessons: choice("no", { yes: 0.2, no: 0.8 }),
      }),
      candidates,
    );
    expect(verdict.winner).toBe("c2");
    expect(verdict.decidedBy).toBe("jev-aggregate");
  });

  it("rejects a receipt without the gate answer", () => {
    expect(() => readJevVerdict(receipt({ best_prompt: choice("c2", p) }), candidates)).toThrow();
  });
});

describe("Smart Agents lessons", () => {
  it("parses corpus_search blocks into ids and text", () => {
    const lessons = parseLessons(
      "#8210 [new_info relevance 0.68]\nUse scripts/bootstrap-db.ts for prod migrations.\n\n#5204 [new_info relevance 0.72]\nSeparate migration credentials from the app.",
    );
    expect(lessons).toEqual([
      { id: "8210", text: "Use scripts/bootstrap-db.ts for prod migrations." },
      { id: "5204", text: "Separate migration credentials from the app." },
    ]);
    const text = applyLessons("Run the migration", lessons);
    expect(text).toContain("Lessons from past work (Smart Agents). Check");
    expect(text).toContain("- [#8210] Use scripts/bootstrap-db.ts");
    expect(applyLessons("Same", [])).toBe("Same");
  });

  it("falls back to risk keywords and repeated failures when JEV is unreachable", () => {
    expect(
      heuristicConsultLessons({ ...request, baseline: "Deploy the API to production" }).consult,
    ).toBe(true);
    expect(
      heuristicConsultLessons({ ...request, goal: "Tidy names", baseline: "Rename a variable" })
        .consult,
    ).toBe(false);
    expect(
      heuristicConsultLessons({
        ...request,
        goal: "Tidy names",
        baseline: "Rename",
        priorFailures: 2,
      }).consult,
    ).toBe(true);
  });

  it("builds a goal from the thread title and request", () => {
    expect(selfPromptGoal("Billing", "Fix   totals")).toBe(
      "Thread: Billing. Original request: Fix totals",
    );
    expect(selfPromptGoal(undefined, undefined)).toBe(
      "Continue the interrupted work in this thread",
    );
  });
});
