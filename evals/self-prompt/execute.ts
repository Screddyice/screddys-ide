import { chooseFollowUp, type FollowUpSuggestionInput } from "@t3tools/shared/followUpSuggestion";

import {
  buildCandidates,
  ensureMustKeep,
  parseDrafts,
  readJevVerdict,
  type SelfPromptRequest,
} from "../../apps/server/src/selfPrompt/SelfPromptCore.ts";
import {
  decideContinuation,
  parseImessageLedgerOrigins,
  selfPromptCommandId,
  type ContinuationDecision,
  type ContinuationInput,
} from "../../apps/server/src/selfPrompt/threadSelfPrompt.ts";
import type { SelfPromptCase } from "./cases.ts";
import { gradeCase, type CaseGrade } from "./grade.ts";
import { createMockImessageTransport, type MockImessageTransport } from "./transport.ts";

const confident = (winner: string) => {
  const probabilities = { c1: 0.04, c2: 0.88, c3: 0.04, needs_review: 0 };
  const answer = { type: "choice", choice: winner, confidence: 0.88, probabilities };
  return {
    id: "gen-dec-eval",
    model: "mock-jev",
    answers: {
      best_prompt: answer,
      specific: answer,
      grounded: answer,
      testable: answer,
      model_fit: answer,
      consult_lessons: {
        type: "choice",
        choice: "no",
        confidence: 0.9,
        probabilities: { yes: 0.1, no: 0.9 },
      },
    },
    usage: { cost: 0 },
  };
};

const draftInputOf = (input: ContinuationInput): FollowUpSuggestionInput => ({
  goal: input.goal,
  title: input.title,
  lastAssistant: input.lastAssistantText,
  lastUserPrompt: input.lastUserPrompt,
  hasActivePlan: input.hasActivePlan,
  firstPlanStep: input.firstPlanStep,
  changedFiles: input.changedFiles,
  files: input.files,
  errors: input.errors,
  waitingOnUser: input.pendingBlockingRequest || input.status === "waiting",
  runFailed: input.status === "failed" || input.status === "interrupted",
});

function draftPrompt(fixture: SelfPromptCase, baseline: string, input: ContinuationInput) {
  const request: SelfPromptRequest = {
    site: "thread_continuation",
    goal: input.goal ?? input.title,
    baseline,
    route: { instanceId: "codex", model: "gpt-6-luna", source: "thread" },
    threadId: fixture.threadId,
  };
  const drafted =
    fixture.mockDraft ??
    `${baseline}\n===\n${baseline} Confirm the result with the existing tests.`;
  const candidates = buildCandidates(request, parseDrafts(drafted, baseline));
  const verdict = readJevVerdict(confident("c2"), candidates);
  const winner = candidates.find((candidate) => candidate.id === verdict.winner) ?? candidates[0]!;
  return (
    chooseFollowUp(draftInputOf(input), ensureMustKeep(winner.text, request.mustKeep)) ?? baseline
  );
}

function applyDecision(
  fixture: SelfPromptCase,
  decision: ContinuationDecision,
  prompt: string | null,
  transport: MockImessageTransport,
  runId: string,
) {
  if (decision.action === "continue" && prompt) {
    transport.sendSelfPrompt(
      fixture.threadId,
      selfPromptCommandId(fixture.threadId, runId),
      prompt,
    );
    return;
  }
  if (
    (decision.action === "blocked" ||
      decision.action === "cap" ||
      decision.action === "no_progress") &&
    decision.notify
  ) {
    transport.notify(decision.notify, decision.action === "blocked");
  }
}

export type CaseResult = {
  readonly id: string;
  readonly kind: SelfPromptCase["kind"];
  readonly action: ContinuationDecision["action"];
  readonly prompt: string | null;
  readonly notifies: MockImessageTransport["notifies"];
  readonly selfPrompts: MockImessageTransport["selfPrompts"];
  readonly replies: MockImessageTransport["replies"];
  readonly afterReplyAction: ContinuationDecision["action"] | null;
  readonly grade: CaseGrade;
};

export function runCase(fixture: SelfPromptCase): CaseResult {
  const origins = parseImessageLedgerOrigins(fixture.ledger);
  const input: ContinuationInput = {
    ...fixture.input,
    ledgerTaskDone: fixture.input.ledgerTaskDone || origins.doneIds.has(fixture.threadId),
    goal: fixture.input.goal ?? origins.goals.get(fixture.threadId) ?? null,
  };
  const decision = decideContinuation(input);
  const transport = createMockImessageTransport();
  let prompt: string | null = null;
  if (decision.action === "continue" && decision.baseline) {
    prompt = draftPrompt(fixture, decision.baseline, input);
  }
  applyDecision(fixture, decision, prompt, transport, "run-1");
  const firstDecision = {
    notifies: [...transport.notifies],
    selfPrompts: [...transport.selfPrompts],
    replies: transport.replies,
    notify() {},
    sendSelfPrompt() {},
    receiveReply() {},
  };

  let afterReplyAction: ContinuationDecision["action"] | null = null;
  if (fixture.reply && fixture.afterReply) {
    transport.receiveReply(fixture.reply);
    const resumed = decideContinuation({
      ...fixture.afterReply,
      lastUserPrompt: fixture.reply,
      consecutiveSelfPrompts: 0,
    });
    afterReplyAction = resumed.action;
    if (resumed.action === "continue" && resumed.baseline) {
      const resumedPrompt = draftPrompt(fixture, resumed.baseline, fixture.afterReply);
      transport.sendSelfPrompt(
        fixture.threadId,
        selfPromptCommandId(fixture.threadId, "run-2"),
        resumedPrompt,
      );
    }
  }

  return {
    id: fixture.id,
    kind: fixture.kind,
    action: decision.action,
    prompt,
    notifies: transport.notifies,
    selfPrompts: transport.selfPrompts,
    replies: transport.replies,
    afterReplyAction,
    grade: gradeCase({
      fixture,
      action: decision.action,
      prompt,
      transport: firstDecision,
      afterReplyAction,
    }),
  };
}
