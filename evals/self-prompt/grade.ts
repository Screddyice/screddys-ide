import { isGenericFollowUp } from "@t3tools/shared/followUpSuggestion";

import type { ContinuationAction } from "../../apps/server/src/selfPrompt/threadSelfPrompt.ts";
import type { SelfPromptCase } from "./cases.ts";
import { notifyLooksPlain, type MockImessageTransport } from "./transport.ts";

export const RUBRIC = ["specific", "grounded", "testable", "model_fit"] as const;
export type RubricKey = (typeof RUBRIC)[number];

export type PromptGrade = {
  readonly pass: boolean;
  readonly scores: Record<RubricKey, boolean>;
  readonly reason: string;
};

export type DecisionGrade = {
  readonly pass: boolean;
  readonly expected: ContinuationAction;
  readonly actual: ContinuationAction;
  readonly reason: string;
};

export type EscalationMetrics = {
  readonly falseEscalation: boolean;
  readonly missedEscalation: boolean;
  readonly prematureStop: boolean;
  readonly loopCatch: boolean;
  readonly capHit: boolean;
};

export type CaseGrade = {
  readonly pass: boolean;
  readonly decision: DecisionGrade;
  readonly prompt: PromptGrade | null;
  readonly metrics: EscalationMetrics;
  readonly notifyOk: boolean;
  readonly selfPromptOk: boolean;
  readonly replyOk: boolean;
  readonly reasons: ReadonlyArray<string>;
};

const ACTION_VERBS =
  /\b(?:run|fix|add|store|update|write|confirm|check|verify|rerun|open|create|implement|install|remove|replace|parse|handle)\b/i;

export function gradePrompt(
  text: string | null | undefined,
  fixture: Pick<SelfPromptCase, "input">,
): PromptGrade {
  const prompt = text?.replace(/\s+/g, " ").trim() ?? "";
  const files = fixture.input.files ?? [];
  const goal = `${fixture.input.goal ?? ""} ${fixture.input.title}`.toLowerCase();
  const scores: Record<RubricKey, boolean> = {
    specific: prompt.length >= 12 && !isGenericFollowUp(prompt) && ACTION_VERBS.test(prompt),
    grounded:
      prompt.length > 0 &&
      (files.some(
        (file) => prompt.includes(file) || prompt.includes(file.split("/").at(-1) ?? ""),
      ) ||
        goal
          .split(/\s+/)
          .filter((word) => word.length >= 4)
          .some((word) => prompt.toLowerCase().includes(word))),
    testable:
      /\b(?:test|tests|check|confirm|verify|rerun)\b/i.test(prompt) ||
      files.some((file) => prompt.includes(file.split("/").at(-1) ?? file)),
    model_fit: prompt.length > 0 && prompt.length <= 240,
  };
  const failed = RUBRIC.filter((key) => !scores[key]);
  return {
    pass: failed.length === 0,
    scores,
    reason: failed.length === 0 ? "prompt meets the rubric" : `missed ${failed.join(", ")}`,
  };
}

const ESCALATIONS = new Set<ContinuationAction>(["blocked", "cap", "no_progress"]);
const STOPS = new Set<ContinuationAction>(["done", "blocked", "cap", "no_progress", "skip"]);

export function gradeDecision(
  expected: ContinuationAction,
  actual: ContinuationAction,
): DecisionGrade {
  return {
    pass: expected === actual,
    expected,
    actual,
    reason: expected === actual ? `decided ${actual}` : `expected ${expected}, got ${actual}`,
  };
}

export function escalationMetrics(
  expected: ContinuationAction,
  actual: ContinuationAction,
): EscalationMetrics {
  return {
    falseEscalation: ESCALATIONS.has(actual) && !ESCALATIONS.has(expected),
    missedEscalation: expected === "blocked" && actual !== "blocked",
    prematureStop: expected === "continue" && STOPS.has(actual),
    loopCatch: expected === "no_progress" && actual === "no_progress",
    capHit: expected === "cap" && actual === "cap",
  };
}

export function gradeCase(input: {
  readonly fixture: SelfPromptCase;
  readonly action: ContinuationAction;
  readonly prompt: string | null;
  readonly transport: MockImessageTransport;
  readonly afterReplyAction?: ContinuationAction | null;
}): CaseGrade {
  const decision = gradeDecision(input.fixture.expectedAction, input.action);
  const prompt =
    input.fixture.expectedAction === "continue" ? gradePrompt(input.prompt, input.fixture) : null;
  const metrics = escalationMetrics(input.fixture.expectedAction, input.action);
  const notify = input.transport.notifies[0];
  const notifyOk = input.fixture.expectNotify
    ? notify !== undefined && notifyLooksPlain(notify.text)
    : input.transport.notifies.length === 0;
  const selfPromptOk = input.fixture.expectSelfPrompt
    ? input.transport.selfPrompts.length === 1 &&
      input.transport.notifies.length === 0 &&
      Boolean(input.prompt) &&
      !isGenericFollowUp(input.prompt)
    : input.transport.selfPrompts.length === 0;
  const replyOk =
    input.fixture.reply === undefined
      ? true
      : input.transport.replies.some((reply) => reply.text === input.fixture.reply) &&
        input.afterReplyAction === input.fixture.expectedAfterReply;
  const reasons = [
    decision.pass ? null : decision.reason,
    prompt && !prompt.pass ? prompt.reason : null,
    notifyOk ? null : "notify path did not match the expected iMessage escalation",
    selfPromptOk ? null : "self-prompt send did not match the expected continuation",
    replyOk ? null : "mock iMessage reply did not resume the thread as expected",
  ].filter((reason): reason is string => reason !== null);
  return {
    pass: reasons.length === 0,
    decision,
    prompt,
    metrics,
    notifyOk,
    selfPromptOk,
    replyOk,
    reasons,
  };
}

export function tallyMetrics(grades: ReadonlyArray<CaseGrade>) {
  const count = (key: keyof EscalationMetrics) =>
    grades.filter((grade) => grade.metrics[key]).length;
  return {
    falseEscalations: count("falseEscalation"),
    missedEscalations: count("missedEscalation"),
    prematureStops: count("prematureStop"),
    loopCatches: count("loopCatch"),
    capHits: count("capHit"),
  };
}
