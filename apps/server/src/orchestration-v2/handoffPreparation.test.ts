import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { HANDOFF_PREPARE_TIMEOUT_MS } from "@t3tools/provider-core/server/handoffBudget";

import {
  armHandoffControl,
  raceHandoffPreparation,
  requestHandoffControl,
  resetHandoffControlForTests,
} from "./handoffPreparation.ts";

const full = Effect.sleep(Duration.seconds(30)).pipe(Effect.as("full" as const));

const idle = Effect.gen(function* () {
  const gate = yield* Deferred.make<void>();
  return Deferred.await(gate);
});

it.effect("finishes with the full transcript when preparation is fast", () =>
  Effect.gen(function* () {
    const waiting = yield* idle;
    const result = yield* raceHandoffPreparation({
      prepare: Effect.succeed("full" as const),
      fallback: () => Effect.succeed("trimmed" as const),
      skip: waiting,
      cancel: waiting,
      onCancel: "abort",
      timeout: Duration.millis(HANDOFF_PREPARE_TIMEOUT_MS),
    });
    assert.equal(result, "full");
  }),
);

it.effect("falls back to the trimmed transcript when preparation exceeds the deadline", () =>
  Effect.gen(function* () {
    const fiber = yield* raceHandoffPreparation({
      prepare: full,
      fallback: (reason) => Effect.succeed(reason),
      skip: yield* idle,
      cancel: yield* idle,
      onCancel: "abort",
      timeout: Duration.millis(HANDOFF_PREPARE_TIMEOUT_MS),
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.millis(HANDOFF_PREPARE_TIMEOUT_MS));
    assert.equal(yield* Fiber.join(fiber), "timed_out");
  }),
);

it.effect("skip starts the trimmed transcript without waiting for preparation", () =>
  Effect.gen(function* () {
    const skip = yield* Deferred.make<void>();
    const fiber = yield* raceHandoffPreparation({
      prepare: full,
      fallback: (reason) => Effect.succeed(reason),
      skip: Deferred.await(skip),
      cancel: yield* idle,
      onCancel: "abort",
      timeout: Duration.seconds(30),
    }).pipe(Effect.forkChild);
    yield* Deferred.succeed(skip, undefined);
    assert.equal(yield* Fiber.join(fiber), "skipped");
  }),
);

it.effect("cancel aborts preparation instead of starting the new model", () =>
  Effect.gen(function* () {
    const cancel = yield* Deferred.make<void>();
    const fiber = yield* raceHandoffPreparation({
      prepare: full,
      fallback: () => Effect.succeed("trimmed" as const),
      skip: yield* idle,
      cancel: Deferred.await(cancel),
      onCancel: "abort",
      timeout: Duration.seconds(30),
    }).pipe(Effect.forkChild);
    yield* Deferred.succeed(cancel, undefined);
    const error = yield* Fiber.join(fiber).pipe(Effect.flip);
    assert.equal(error._tag, "ContextHandoffCancelled");
  }),
);

it.effect("a skip requested before preparation starts is still honored", () =>
  Effect.gen(function* () {
    resetHandoffControlForTests();
    const threadId = ThreadId.make("thread:handoff-skip-latch");
    assert.equal(yield* requestHandoffControl(threadId, "skip"), false);
    const control = yield* armHandoffControl(threadId);
    const fiber = yield* raceHandoffPreparation({
      prepare: full,
      fallback: (reason) => Effect.succeed(reason),
      skip: control.skip,
      cancel: control.cancel,
      onCancel: "abort",
      timeout: Duration.seconds(30),
    }).pipe(Effect.forkChild);
    assert.equal(yield* Fiber.join(fiber), "skipped");
    yield* control.release;
  }),
);

it.effect("cancel requested while preparation is armed aborts it", () =>
  Effect.gen(function* () {
    resetHandoffControlForTests();
    const threadId = ThreadId.make("thread:handoff-cancel-armed");
    const control = yield* armHandoffControl(threadId);
    const fiber = yield* raceHandoffPreparation({
      prepare: full,
      fallback: () => Effect.succeed("trimmed" as const),
      skip: control.skip,
      cancel: control.cancel,
      onCancel: "abort",
      timeout: Duration.seconds(30),
    }).pipe(Effect.forkChild);
    assert.equal(yield* requestHandoffControl(threadId, "cancel"), true);
    const error = yield* Fiber.join(fiber).pipe(Effect.flip);
    assert.equal(error._tag, "ContextHandoffCancelled");
    yield* control.release;
  }),
);
