import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PromptSuggestionWorker from "./PromptSuggestionWorker.ts";

const now = DateTime.makeUnsafe(Date.parse("2026-11-30T12:00:00.000Z"));
const threadId = ThreadId.make("suggestion-thread");
const runId = RunId.make("suggestion-run");
const projectId = ProjectId.make("project");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "claude-opus-5-5" };

const thread: OrchestrationV2AppThread = {
  id: threadId,
  projectId,
  title: "Suggestion thread",
  createdBy: "user",
  creationSource: "web",
  providerInstanceId: instanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: "/tmp/suggestion-project",
  activeProviderThreadId: ProviderThreadId.make("provider-thread"),
  lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: now,
  deletedAt: null,
};

const completedRun = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: instanceId,
  modelSelection,
  providerThreadId: ProviderThreadId.make("provider-thread"),
  userMessageId: MessageId.make("message-1"),
  rootNodeId: NodeId.make("root-node"),
  activeAttemptId: null,
  status: "completed" as const,
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
};

const runWorker = (followUpSuggestionsEnabled: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const calls = { listInstances: 0, getInstance: 0, offered: 0, threadReads: 0 };
      const done = yield* Deferred.make<void>();
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (...args) => {
            end(...args);
            if (span.name === "PromptSuggestionWorker.consider") {
              Deferred.doneUnsafe(done, Effect.void);
            }
          };
          return span;
        },
      });
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.make({
            id: EventId.make("suggestion-run-completed"),
            type: "run.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: completedRun,
          }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () =>
            Effect.sync(() => {
              calls.threadReads++;
              return thread;
            }),
          getThreadShell: () => Effect.succeed(null),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          offerPromptSuggestion: () =>
            Effect.sync(() => {
              calls.offered++;
            }),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getShell: () => Effect.succeed(Option.none<OrchestrationProjectShell>()),
        }),
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          // No instances, so an enabled run stops before any model call.
          listInstances: Effect.sync(() => {
            calls.listInstances++;
            return [];
          }),
          getInstance: () =>
            Effect.sync(() => {
              calls.getInstance++;
              return undefined;
            }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, followUpSuggestionsEnabled }),
        }),
      );
      yield* Effect.gen(function* () {
        yield* Layer.build(PromptSuggestionWorker.layer);
        yield* Deferred.await(done);
      }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
      return calls;
    }),
  );

describe("PromptSuggestionWorker", () => {
  it.effect("drafts nothing and asks no provider when follow-up suggestions are off", () =>
    Effect.gen(function* () {
      const calls = yield* runWorker(false);
      expect(calls).toEqual({ listInstances: 0, getInstance: 0, offered: 0, threadReads: 0 });
    }),
  );

  it.effect("looks for a provider to draft with when follow-up suggestions are on", () =>
    Effect.gen(function* () {
      const calls = yield* runWorker(true);
      expect(calls.threadReads).toBe(1);
      expect(calls.listInstances).toBe(1);
      expect(calls.offered).toBe(0);
    }),
  );
});
