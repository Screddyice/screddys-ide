// @effect-diagnostics nodeBuiltinImport:off -- Reads the iMessage task ledger.
// @effect-diagnostics globalFetch:off -- Loopback notify POST shared with browsingFallbackLive.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  chooseFollowUp,
  extractErrorLines,
  extractMentionedFiles,
  isGenericFollowUp,
} from "@t3tools/shared/followUpSuggestion";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { readBrowsingFallbackConfig, isLoopbackUrl } from "../preview/browsingFallbackLive.ts";
import { forkParked } from "../serverActivation.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as FollowUpDraft from "./FollowUpDraft.ts";
import * as SelfPromptJudge from "./SelfPromptJudge.ts";
import { selfPromptGoal, sha } from "./SelfPromptCore.ts";
import {
  countTrailingSelfPrompts,
  decideContinuation,
  isSelfPromptMessageId,
  parseImessageLedgerOrigins,
  selfPromptCommandId,
  selfPromptMode,
  type ImessageLedgerOrigin,
} from "./threadSelfPrompt.ts";

const LEDGER_NAME = "imessage-task-ledger.json";
const TERMINAL = new Set(["completed", "failed", "waiting", "interrupted"]);

const affectsContinuation = (
  event: OrchestrationV2DomainEvent,
): event is Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }> =>
  event.type === "run.updated" && TERMINAL.has(event.payload.status);

let ledgerCache: { readonly mtimeMs: number; readonly origins: ImessageLedgerOrigin } | null = null;

function readLedgerOrigins(baseDir: string): ImessageLedgerOrigin {
  const path = NodePath.join(baseDir, LEDGER_NAME);
  try {
    const stat = NodeFS.statSync(path);
    if (ledgerCache && ledgerCache.mtimeMs === stat.mtimeMs) return ledgerCache.origins;
    const raw: unknown = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    const origins = parseImessageLedgerOrigins(raw);
    ledgerCache = { mtimeMs: stat.mtimeMs, origins };
    return origins;
  } catch {
    ledgerCache = null;
    return parseImessageLedgerOrigins(null);
  }
}

async function postPlainNotify(notifyUrl: string, text: string, urgent = false): Promise<void> {
  if (!isLoopbackUrl(notifyUrl) || !text.trim()) return;
  const response = await fetch(notifyUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: text.trim().slice(0, 480),
      source: "self-prompt",
      ...(urgent ? { urgent: true } : {}),
    }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok && response.status !== 202) {
    throw new Error(`notify failed: ${response.status}`);
  }
}

class SelfPromptNotifyError extends Schema.TaggedError<SelfPromptNotifyError>()(
  "SelfPromptNotifyError",
  { cause: Schema.Defect() },
) {}

const actedRuns = new Set<string>();

interface TerminalRun {
  readonly id: RunId;
  readonly threadId: ThreadId;
  readonly status: string;
}

const considerRun = Effect.fn("ThreadSelfPromptWorker.consider")(function* (run: TerminalRun) {
  if (!TERMINAL.has(run.status) || actedRuns.has(run.id)) return;
  const config = yield* ServerConfig.ServerConfig;
  const origins = readLedgerOrigins(config.baseDir);
  const isImessageOrigin = origins.threadIds.has(run.threadId);
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const shell = yield* projections.getThreadShell(run.threadId);
  if (shell === null) return;
  const mode = selfPromptMode(shell.promptMode, isImessageOrigin);
  if (mode === "standard") return;
  const records = yield* projections.getThreadRecords(run.threadId, ["messages"]);
  const userMessages = records.messages.filter((message) => message.role === "user");
  const assistantMessages = records.messages.filter((message) => message.role === "assistant");
  const lastAssistant = assistantMessages.at(-1)?.text ?? shell.latestVisibleMessage?.text ?? null;
  const previousAssistant = assistantMessages.at(-2)?.text ?? null;
  const recentShas = userMessages
    .filter((message) => isSelfPromptMessageId(message.id))
    .slice(-4)
    .map((message) => sha(message.text));
  const lastUser = userMessages.at(-1)?.text ?? null;
  const files = [...extractMentionedFiles(lastAssistant), ...extractMentionedFiles(lastUser)];
  const errors = extractErrorLines(lastAssistant ?? "");
  const goal =
    origins.goals.get(run.threadId) ??
    shell.goal?.objective ??
    selfPromptGoal(shell.title, userMessages[0]?.text);
  const snoozed =
    shell.snoozedUntil != null &&
    DateTime.toEpochMillis(shell.snoozedUntil) > (yield* Clock.currentTimeMillis);
  const pending = shell.pendingRuntimeRequest;
  const waitingOnUser =
    (pending != null && pending.blocking !== false) || shell.status === "waiting";
  const draftInput = {
    goal,
    title: shell.title,
    lastAssistant,
    lastUserPrompt: lastUser,
    hasActivePlan: shell.hasActionableProposedPlan,
    files,
    errors,
    waitingOnUser,
    runFailed: run.status === "failed" || run.status === "interrupted",
  };
  const decision = decideContinuation({
    title: shell.title,
    goal,
    status: shell.status,
    pendingBlockingRequest: pending != null && pending.blocking !== false,
    settled: shell.settledOverride === "settled",
    snoozed,
    archived: shell.archivedAt !== null,
    mode,
    ledgerTaskDone: origins.doneIds.has(run.threadId),
    providerGoalComplete: shell.goal?.status === "complete",
    lastAssistantText: lastAssistant,
    previousAssistantText: previousAssistant,
    lastUserPrompt: lastUser,
    consecutiveSelfPrompts: countTrailingSelfPrompts(userMessages.map((message) => message.id)),
    recentSelfPromptShas: recentShas,
    hasActivePlan: shell.hasActionableProposedPlan,
    files,
    errors,
    changedFiles: files.length > 0,
  });
  if (decision.action === "skip" || decision.action === "done") {
    actedRuns.add(run.id);
    return;
  }
  if (
    decision.action === "blocked" ||
    decision.action === "cap" ||
    decision.action === "no_progress"
  ) {
    actedRuns.add(run.id);
    const notifyUrl = readBrowsingFallbackConfig(config.baseDir)?.notifyUrl;
    if (isImessageOrigin && notifyUrl && decision.notify) {
      yield* Effect.tryPromise({
        try: () => postPlainNotify(notifyUrl, decision.notify ?? "", decision.action === "blocked"),
        catch: (cause) => new SelfPromptNotifyError({ cause }),
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("self-prompt.notify-failed", { cause: error.cause }),
        ),
      );
    }
    return;
  }
  if (decision.action !== "continue" || !decision.baseline) return;
  const followUpDraft = yield* FollowUpDraft.FollowUpDraft;
  const suggested = yield* followUpDraft.suggest(draftInput);
  const baseline = suggested ?? decision.baseline;
  if (!baseline || recentShas.includes(sha(baseline))) return;
  const selfPrompt = yield* SelfPromptJudge.SelfPromptJudge;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const choice = yield* selfPrompt.choose({
    site: "thread_continuation",
    goal,
    baseline,
    route: {
      instanceId: shell.providerInstanceId,
      model: shell.modelSelection.model,
      source: "thread",
    },
    threadId: run.threadId,
  });
  const text = chooseFollowUp(draftInput, choice.text) ?? baseline;
  if (!text || isGenericFollowUp(text)) return;
  // Drafting takes seconds; the user may have chosen Standard or prompted the thread meanwhile.
  const latest = yield* projections.getThreadShell(run.threadId);
  if (
    latest === null ||
    latest.latestRunId !== shell.latestRunId ||
    selfPromptMode(latest.promptMode, isImessageOrigin) === "standard"
  )
    return;
  const identity = selfPromptCommandId(run.threadId, run.id);
  actedRuns.add(run.id);
  if (latest.promptMode === undefined) {
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`${identity}:mode`),
      threadId: run.threadId,
      promptMode: "auto",
    });
  }
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId: run.threadId,
    text,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  });
});

const makeSweep = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const pending = new Map<string, TerminalRun>();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
      if (!affectsContinuation(event)) return Effect.void;
      pending.set(event.payload.id, {
        id: event.payload.id,
        threadId: event.payload.threadId,
        status: event.payload.status,
      });
      return Effect.void;
    }),
  );
  return Effect.fn("ThreadSelfPromptWorker.sweep")(function* () {
    if (pending.size === 0) return;
    const runs = [...pending.values()];
    pending.clear();
    for (const run of runs) {
      yield* considerRun(run).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("self-prompt.continuation-failed", {
            threadId: run.threadId,
            cause,
          }),
        ),
      );
    }
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("thread-self-prompt", sweep());
  }),
);
