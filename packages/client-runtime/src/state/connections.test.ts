import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTransientError,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import {
  awaitThreadGrants,
  confirmEnvironmentReachable,
  createEnvironmentCatalogAtoms,
  reconnectEnvironment,
} from "./connections.ts";

const ENVIRONMENT_ID = EnvironmentId.make("catalog-environment");

const connectionState = (
  overrides: Partial<SupervisorConnectionState>,
): SupervisorConnectionState => ({
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  ...overrides,
});

const makeCatalogHarness = Effect.fn("TestCatalog.makeHarness")(function* () {
  const state = yield* SubscriptionRef.make(
    connectionState({ phase: "connected", attempt: 1, generation: 1 }),
  );
  const session = yield* SubscriptionRef.make(Option.some({} as RpcSession.RpcSession));
  const supervisor = {
    state,
    session,
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const registry = EnvironmentRegistry.EnvironmentRegistry.of({
    followStream,
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const catalog = createEnvironmentCatalogAtoms(
    Atom.runtime(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
  );
  const atom = catalog.sessionGenerationAtom(ENVIRONMENT_ID);
  const atoms = AtomRegistry.make();
  const unmount = atoms.mount(atom);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unmount();
      atoms.dispose();
    }),
  );
  yield* Effect.yieldNow;
  /** Moves the supervisor to `next`, with a new session object when one is established. */
  const generationAfter = (
    next: SupervisorConnectionState,
    nextSession: Option.Option<RpcSession.RpcSession> = Option.none(),
  ) =>
    SubscriptionRef.set(session, nextSession).pipe(
      Effect.andThen(SubscriptionRef.set(state, next)),
      Effect.andThen(Effect.yieldNow),
      Effect.map(() => atoms.get(atom)),
    );
  return { generation: () => atoms.get(atom), generationAfter };
});

const lastFailure = new ConnectionTransientError({ reason: "transport", detail: "Down." });
const newSession = () => Option.some({} as RpcSession.RpcSession);

describe("environment catalog atoms", () => {
  it.effect("changes the session generation only when a new session comes up", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { generation, generationAfter } = yield* makeCatalogHarness();
        const first = generation();
        // A retry reports the generation it is attempting before it is established.
        expect(
          yield* generationAfter(
            connectionState({ phase: "connecting", stage: "opening", generation: 2, lastFailure }),
          ),
        ).toBe(first);
        expect(
          yield* generationAfter(
            connectionState({ phase: "backoff", generation: 1, lastFailure, retryAt: 1 }),
          ),
        ).toBe(first);
        expect(
          yield* generationAfter(
            connectionState({ phase: "connected", attempt: 2, generation: 2 }),
            newSession(),
          ),
        ).not.toBe(first);
      }),
    ),
  );

  it.effect("changes when a replaced supervisor's first session reuses an old generation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { generation, generationAfter } = yield* makeCatalogHarness();
        const first = generation();
        yield* generationAfter(
          connectionState({ phase: "backoff", generation: 1, lastFailure, retryAt: 1 }),
        );
        // Re-pairing or editing a route installs a new supervisor, whose counter starts over.
        yield* generationAfter(connectionState({ phase: "available", generation: 0 }));
        expect(
          yield* generationAfter(
            connectionState({ phase: "connected", attempt: 1, generation: 1 }),
            newSession(),
          ),
        ).not.toBe(first);
      }),
    ),
  );
});

const makeSupervisor = Effect.fn("TestSupervisor.make")(function* (
  initial: SupervisorConnectionState,
  initialSession: Option.Option<RpcSession.RpcSession> = Option.none(),
) {
  const state = yield* SubscriptionRef.make(initial);
  const session = yield* SubscriptionRef.make(initialSession);
  const retries = yield* Queue.unbounded<void>();
  const supervisor = {
    state,
    session,
    retryNow: Queue.offer(retries, undefined).pipe(Effect.asVoid),
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const provide = <A, E>(
    effect: Effect.Effect<A, E, EnvironmentSupervisor.EnvironmentSupervisor>,
  ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  return { state, session, retries, provide };
});

const fakeSession = (probe: RpcSession.RpcSession["probe"], frames = () => 0) =>
  Option.some({
    probe,
    inboundFrames: Effect.sync(frames),
  } as unknown as RpcSession.RpcSession);

const connected = connectionState({ phase: "connected", attempt: 1, generation: 1 });
const backoff = connectionState({ phase: "backoff", attempt: 3, generation: 1, lastFailure });
const connecting = connectionState({ phase: "connecting", stage: "opening", generation: 2 });

describe("reconnecting an environment", () => {
  it.effect("skips the backoff and reports the outcome of the next attempt", () =>
    Effect.gen(function* () {
      for (const [outcome, expected] of [
        [connectionState({ phase: "connected", attempt: 1, generation: 2 }), true],
        [connectionState({ phase: "backoff", attempt: 1, generation: 1, lastFailure }), false],
      ] as const) {
        const { state, retries, provide } = yield* makeSupervisor(backoff);
        const result = yield* provide(reconnectEnvironment()).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Queue.take(retries);
        yield* SubscriptionRef.set(state, connecting);
        yield* SubscriptionRef.set(state, outcome);
        expect(yield* Fiber.join(result)).toBe(expected);
      }
    }),
  );

  it.effect("waits on an attempt already under way and leaves a disabled one alone", () =>
    Effect.gen(function* () {
      const underWay = yield* makeSupervisor(connecting);
      const result = yield* underWay
        .provide(reconnectEnvironment())
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(result)).toBe(false);
      expect(yield* Queue.size(underWay.retries)).toBe(0);

      const disabled = yield* makeSupervisor(AVAILABLE_CONNECTION_STATE);
      expect(yield* disabled.provide(reconnectEnvironment())).toBe(false);
      expect(yield* Queue.size(disabled.retries)).toBe(0);
    }),
  );
});

describe("confirming an environment is reachable", () => {
  it.effect("keeps a socket that answers or still delivers frames", () =>
    Effect.gen(function* () {
      const healthy = yield* makeSupervisor(connected, fakeSession(Effect.void));
      expect(yield* healthy.provide(confirmEnvironmentReachable())).toBe(true);
      expect(yield* Queue.size(healthy.retries)).toBe(0);

      let frames = 0;
      const busy = yield* makeSupervisor(
        connected,
        fakeSession(Effect.never, () => frames),
      );
      const result = yield* busy
        .provide(confirmEnvironmentReachable())
        .pipe(Effect.forkChild({ startImmediately: true }));
      frames = 1;
      yield* TestClock.adjust("3 seconds");
      expect(yield* Fiber.join(result)).toBe(true);
      expect(yield* Queue.size(busy.retries)).toBe(0);

      const slow = yield* makeSupervisor(connected, fakeSession(Effect.sleep("5 seconds")));
      const slowResult = yield* slow
        .provide(confirmEnvironmentReachable())
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(slowResult)).toBe(true);
      expect(yield* Queue.size(slow.retries)).toBe(0);
    }),
  );

  it.effect("waits for the replacement when the socket drops during the wait", () =>
    Effect.gen(function* () {
      const { state, session, provide } = yield* makeSupervisor(
        connected,
        fakeSession(Effect.never),
      );
      const result = yield* provide(confirmEnvironmentReachable()).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("3 seconds");
      yield* SubscriptionRef.set(session, Option.none());
      yield* SubscriptionRef.set(state, connecting);
      yield* SubscriptionRef.set(
        state,
        connectionState({ phase: "connected", attempt: 1, generation: 2 }),
      );
      expect(yield* Fiber.join(result)).toBe(true);
    }),
  );

  it.effect("keeps a socket the supervisor's own health check accepts", () =>
    Effect.gen(function* () {
      const { retries, provide } = yield* makeSupervisor(connected, fakeSession(Effect.never));
      const result = yield* provide(confirmEnvironmentReachable()).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("10 seconds");
      yield* Queue.take(retries);
      yield* TestClock.adjust("4 seconds");
      expect(yield* Fiber.join(result)).toBe(true);
    }),
  );

  it.effect("replaces a silent socket and reports whether the host came back", () =>
    Effect.gen(function* () {
      for (const [outcome, expected] of [
        [connectionState({ phase: "connected", attempt: 1, generation: 2 }), true],
        [connectionState({ phase: "backoff", attempt: 1, generation: 1, lastFailure }), false],
      ] as const) {
        const { state, session, retries, provide } = yield* makeSupervisor(
          connected,
          fakeSession(Effect.never),
        );
        const result = yield* provide(confirmEnvironmentReachable()).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("10 seconds");
        yield* Queue.take(retries);
        yield* SubscriptionRef.set(session, Option.none());
        yield* SubscriptionRef.set(state, connecting);
        yield* SubscriptionRef.set(state, outcome);
        expect(yield* Fiber.join(result)).toBe(expected);
      }
    }),
  );
});

describe("waiting for thread grants", () => {
  const grants = (allowed: boolean): AuthSessionState => {
    const scopes = allowed
      ? [AuthOrchestrationReadScope, AuthOrchestrationOperateScope]
      : [AuthOrchestrationReadScope];
    return {
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes,
      permissions: scopes,
    };
  };

  it.effect("waits past a stale failure for the grants and config of the new connection", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const session = Atom.make<AsyncResult.AsyncResult<AuthSessionState, string>>(
        AsyncResult.fail("stale"),
      );
      const config = Atom.make<ServerConfig | null>(null);
      registry.mount(session);
      registry.mount(config);
      const result = yield* awaitThreadGrants(registry, session, config).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      registry.set(session, AsyncResult.success(grants(true)));
      registry.set(config, {} as ServerConfig);
      expect(yield* Fiber.join(result)).toBe(true);

      registry.set(session, AsyncResult.waiting(AsyncResult.success(grants(false))));
      const denied = yield* awaitThreadGrants(registry, session, config).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      registry.set(session, AsyncResult.success(grants(true)));
      expect(yield* Fiber.join(denied)).toBe(true);
    }).pipe(Effect.scoped),
  );
});
