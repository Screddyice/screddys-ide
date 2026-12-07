import { assert, describe, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitFallbackCommand, limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as SelfPromptJudge from "../selfPrompt/SelfPromptJudge.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({}),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
              fallbackModelSelection: null,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("arms a reset that is exactly 24 hours overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("does not arm a reset that is 24 hours and 1ms overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS + 1);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
  });
});

it.effect("the sweep moves a limited thread to the fallback with the plain resume text", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const fallbackSelection = { instanceId: ProviderInstanceId.make("grok"), model: "grok-4.7" };
    const dispatched = yield* Queue.unbounded<unknown>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: (options) =>
              Effect.succeed(options.fallback === true ? [failedThread(60_000, -3_600_000)] : []),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) => Queue.offer(dispatched, command).pipe(Effect.as({} as never)),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                instanceId: fallbackSelection.instanceId,
                driver: "grok",
                enabled: true,
                installed: true,
                auth: { status: "authenticated" },
              } as ServerProvider,
            ]),
          }),
          // A rewritten prompt would fail the text assertion below.
          Layer.mock(SelfPromptJudge.SelfPromptJudge)({
            choose: () => Effect.succeed({ text: "rewritten" } as never),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: false,
              snoozeLimitedThreads: false,
              fallbackModelSelection: fallbackSelection,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const command = (yield* Queue.take(dispatched)) as {
        readonly text: string;
        readonly modelSelection: unknown;
      };
      assert.equal(command.text, "Continue where you left off.");
      assert.deepEqual(command.modelSelection, fallbackSelection);
    }).pipe(Effect.provide(layer));
  }),
);

describe("limitFallbackCommand", () => {
  const fallback = { instanceId: ProviderInstanceId.make("grok"), model: "grok-4.7" };
  const provider = (overrides: Partial<ServerProvider> = {}) =>
    ({
      instanceId: fallback.instanceId,
      driver: "grok",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      ...overrides,
    }) as ServerProvider;
  // Failed a minute ago; the limit resets in an hour.
  const limited = () => failedThread(60_000, -60 * 60_000);

  it("continues the same thread on the fallback model while the limit is still in force", () => {
    const command = limitFallbackCommand(limited(), fallback, [provider()], nowMs);
    assert.equal(command?.type, "message.dispatch");
    if (command?.type !== "message.dispatch") return;
    assert.equal(command.threadId, "thread:limited");
    assert.deepEqual(command.modelSelection, fallback);
    assert.equal(command.commandId, "limit-fallback:thread:limited:run:limited");
    // A switch is an ordinary turn on the new model, not a resume of the limited run.
    assert.equal(command.usageLimitContinuationOfRunId, undefined);
  });

  it("does nothing without a saved fallback model", () => {
    assert.equal(limitFallbackCommand(limited(), null, [provider()], nowMs), null);
  });

  it("does not switch a thread that is already on the fallback provider", () => {
    const thread = { ...limited(), providerInstanceId: fallback.instanceId };
    assert.equal(limitFallbackCommand(thread, fallback, [provider()], nowMs), null);
  });

  it("waits when the fallback provider is out of usage too", () => {
    const exhausted = provider({
      usageLimits: {
        windows: [{ id: "weekly", usedPercent: 100, resetsAt: "2099-01-01T00:00:00.000Z" }],
      },
    } as never);
    assert.equal(limitFallbackCommand(limited(), fallback, [exhausted], nowMs), null);
  });

  it("waits when the fallback provider is signed out, disabled or missing", () => {
    const signedOut = provider({ auth: { status: "unauthenticated" } } as never);
    assert.equal(limitFallbackCommand(limited(), fallback, [signedOut], nowMs), null);
    assert.equal(
      limitFallbackCommand(limited(), fallback, [provider({ enabled: false })], nowMs),
      null,
    );
    assert.equal(limitFallbackCommand(limited(), fallback, [], nowMs), null);
  });

  it("keeps the user's choice to wait for the reset", () => {
    const thread = limited();
    const armed = {
      ...thread,
      limitRecovery: {
        runId: thread.latestRunId!,
        resetAt: thread.usageLimitResetAt!,
        autoResume: true,
        snooze: false,
      },
    };
    assert.equal(limitFallbackCommand(armed, fallback, [provider()], nowMs), null);
  });

  it("leaves a thread whose limit already reset to the normal resume", () => {
    assert.equal(
      limitFallbackCommand(failedThread(60_000, 1_000), fallback, [provider()], nowMs),
      null,
    );
  });
});
