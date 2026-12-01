import type { ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class ContextHandoffCancelled extends Schema.TaggedError<ContextHandoffCancelled>()(
  "ContextHandoffCancelled",
  {},
) {
  override get message(): string {
    return "Context handoff cancelled.";
  }
}

interface HandoffControlSlot {
  readonly skip: Deferred.Deferred<void>;
  readonly cancel: Deferred.Deferred<void>;
}

const slots = new Map<string, HandoffControlSlot>();
const latchedSkip = new Set<string>();

export const resetHandoffControlForTests = (): void => {
  slots.clear();
  latchedSkip.clear();
};

/**
 * The signal lives outside the thread command lock. Skip and cancel have to win while
 * preparation still holds that lock, so they cannot be ordinary orchestration commands.
 */
export const armHandoffControl = Effect.fn("handoffControl.arm")(function* (threadId: ThreadId) {
  const slot: HandoffControlSlot = {
    skip: yield* Deferred.make<void>(),
    cancel: yield* Deferred.make<void>(),
  };
  slots.set(threadId, slot);
  if (latchedSkip.delete(threadId)) {
    yield* Deferred.succeed(slot.skip, undefined).pipe(Effect.ignore);
  }
  return {
    skip: Deferred.await(slot.skip),
    cancel: Deferred.await(slot.cancel),
    release: Effect.sync(() => {
      if (slots.get(threadId) === slot) slots.delete(threadId);
    }),
  };
});

export const requestHandoffControl = Effect.fn("handoffControl.request")(function* (
  threadId: ThreadId,
  action: "skip" | "cancel",
) {
  const slot = slots.get(threadId);
  if (slot === undefined) {
    if (action === "skip") latchedSkip.add(threadId);
    else latchedSkip.delete(threadId);
    return false;
  }
  yield* Deferred.succeed(action === "skip" ? slot.skip : slot.cancel, undefined).pipe(
    Effect.ignore,
  );
  return true;
});

const raceHandoffPreparationEffect = Effect.fn("handoffControl.race")(function* (input: {
  readonly prepare: Effect.Effect<unknown, unknown>;
  readonly fallback: (reason: "timed_out" | "skipped") => Effect.Effect<unknown, unknown>;
  readonly skip: Effect.Effect<void>;
  readonly cancel: Effect.Effect<void>;
  readonly onCancel: "abort" | "trim";
  readonly timeout: Duration.Input;
}) {
  const timed = input.prepare.pipe(
    Effect.timeoutOrElse({
      duration: input.timeout,
      orElse: () => input.fallback("timed_out"),
    }),
  );
  const cancelBranch: Effect.Effect<unknown, unknown> =
    input.onCancel === "trim"
      ? input.cancel.pipe(Effect.flatMap(() => input.fallback("skipped")))
      : input.cancel.pipe(Effect.flatMap(() => Effect.fail(new ContextHandoffCancelled())));
  return yield* timed.pipe(
    Effect.raceFirst(input.skip.pipe(Effect.flatMap(() => input.fallback("skipped")))),
    Effect.raceFirst(cancelBranch),
  );
});

export const raceHandoffPreparation = <A, E>(input: {
  readonly prepare: Effect.Effect<A, E>;
  readonly fallback: (reason: "timed_out" | "skipped") => Effect.Effect<A, E>;
  readonly skip: Effect.Effect<void>;
  readonly cancel: Effect.Effect<void>;
  readonly onCancel: "abort" | "trim";
  readonly timeout: Duration.Input;
}): Effect.Effect<A, E | ContextHandoffCancelled> =>
  raceHandoffPreparationEffect(input) as Effect.Effect<A, E | ContextHandoffCancelled>;
