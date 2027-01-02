import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  type EnvironmentId as EnvironmentIdType,
  type ServerConfig,
  sessionGrantsScope,
} from "@t3tools/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import * as EnvironmentRegistry from "../connection/registry.ts";
import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import {
  PullRequestRoutingPermissions,
  type PullRequestRoutingPermission,
  type StoredPullRequestRoutingPermission,
} from "../connection/pullRequestRoutingPermissions.ts";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
  environmentSessionGenerationAtom,
  followStreamInEnvironment,
} from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

const PROBE_GRACE = "2 seconds";
// A remote socket can stall for a few seconds and still be alive, so a silent probe waits
// this long for an answer or a frame before the socket is given up.
const PROBE_PATIENCE = "8 seconds";
const REPLACEMENT_TIMEOUT = "10 seconds";
const RECONNECT_TIMEOUT = "10 seconds";
const SESSION_GRANTS_TIMEOUT = "6 seconds";

const firstState = (
  supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"],
  matches: (state: SupervisorConnectionState) => boolean,
) =>
  SubscriptionRef.changes(supervisor.state).pipe(
    Stream.filter(matches),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

/** Connects now instead of waiting out the retry backoff, and reports how that attempt ended. */
export const reconnectEnvironment = Effect.fn("EnvironmentCatalog.reconnectEnvironment")(function* (
  timeout: Duration.Input = RECONNECT_TIMEOUT,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const start = yield* SubscriptionRef.get(supervisor.state);
  if (start.phase === "connected") return true;
  if (!start.desired || start.phase === "available") return false;
  // A retry would restart an attempt that is already under way.
  if (start.phase !== "connecting") yield* supervisor.retryNow;
  const settled = yield* firstState(
    supervisor,
    (state) => state.phase === "connected" || (state !== start && state.phase !== "connecting"),
  ).pipe(Effect.timeoutOption(timeout));
  return Option.isSome(settled) && settled.value.phase === "connected";
});

/**
 * Whether the host answers on its socket now. A socket can look connected for many seconds
 * after its host went away, so a silent one is replaced before this gives up.
 */
export const confirmEnvironmentReachable = Effect.fn(
  "EnvironmentCatalog.confirmEnvironmentReachable",
)(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const start = yield* SubscriptionRef.get(supervisor.state);
  const current = yield* SubscriptionRef.get(supervisor.session);
  if (start.phase !== "connected" || Option.isNone(current)) {
    return yield* reconnectEnvironment(REPLACEMENT_TIMEOUT);
  }
  const session = current.value;
  const framesBefore = yield* session.inboundFrames;
  const probe = yield* Effect.forkScoped(
    session.probe.pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false)),
    ),
  );
  const answered = yield* Fiber.join(probe).pipe(Effect.timeoutOption(PROBE_GRACE));
  if (Option.isSome(answered) && answered.value) return true;
  const sameSession = SubscriptionRef.get(supervisor.session).pipe(
    Effect.map((now) => Option.exists(now, (value) => value === session)),
  );
  const receivedFrame = session.inboundFrames.pipe(Effect.map((frames) => frames !== framesBefore));
  const lateAnswer = Fiber.join(probe).pipe(
    Effect.flatMap((ok) => (ok ? Effect.succeed(true) : Effect.never)),
  );
  const lateFrame = Effect.sleep("100 millis").pipe(
    Effect.andThen(receivedFrame),
    Effect.repeat({ while: (received) => !received }),
    Effect.andThen(sameSession),
    Effect.flatMap((same) => (same ? Effect.succeed(true) : Effect.never)),
  );
  const sessionLost = firstState(
    supervisor,
    (state) => state !== start && state.phase !== "connected",
  );
  if (Option.isNone(answered)) {
    // Asking the supervisor to retry would hold a slow host to its 3 second health check.
    const patient = yield* Effect.raceAllFirst([
      lateAnswer,
      lateFrame,
      sessionLost.pipe(Effect.as("lost" as const)),
    ]).pipe(Effect.timeoutOption(PROBE_PATIENCE));
    if (Option.isSome(patient) && patient.value !== "lost") return patient.value;
  }
  // The supervisor may already be replacing a socket it found silent.
  if (!(yield* sameSession)) return yield* reconnectEnvironment(REPLACEMENT_TIMEOUT);
  yield* supervisor.retryNow;
  const replaced = sessionLost.pipe(Effect.andThen(reconnectEnvironment(REPLACEMENT_TIMEOUT)));
  // The supervisor keeps a socket whose own health check answers, and then nothing changes.
  const kept = Effect.sleep("4 seconds").pipe(
    Effect.andThen(sameSession),
    Effect.flatMap((same) => (same ? Effect.succeed(true) : Effect.never)),
  );
  const outcome = yield* Effect.raceAllFirst([lateAnswer, lateFrame, kept, replaced]).pipe(
    Effect.timeoutOption(REPLACEMENT_TIMEOUT),
  );
  return Option.getOrElse(outcome, () => false);
}, Effect.scoped);

/** Waits for the grants a fresh connection fetches, and reports whether it may run threads. */
export const awaitThreadGrants = Effect.fn("EnvironmentCatalog.awaitThreadGrants")(function* (
  registry: AtomRegistry.AtomRegistry,
  sessionAtom: Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>,
  configAtom: Atom.Atom<ServerConfig | null>,
) {
  const grants = (result: AsyncResult.AsyncResult<AuthSessionState, unknown>) =>
    result._tag === "Success" &&
    sessionGrantsScope(result.value, AuthOrchestrationReadScope) &&
    sessionGrantsScope(result.value, AuthOrchestrationOperateScope);
  yield* AtomRegistry.mount(registry, sessionAtom);
  const initial = registry.get(sessionAtom);
  if (grants(initial) && !initial.waiting) {
    // Current grants are enough; the config check below still waits for this connection.
  } else {
    // Anything else may belong to the connection that just ended, including a denial.
    if (!initial.waiting) registry.refresh(sessionAtom);
  }
  const settled =
    grants(initial) && !initial.waiting
      ? Option.some(initial)
      : yield* AtomRegistry.toStream(registry, sessionAtom).pipe(
          Stream.filter(
            (result) =>
              grants(result) ||
              (result !== initial && !AsyncResult.isInitial(result) && !result.waiting),
          ),
          Stream.runHead,
          Effect.timeoutOption(SESSION_GRANTS_TIMEOUT),
          Effect.map(Option.flatten),
        );
  if (!Option.exists(settled, grants)) return false;
  const config = yield* AtomRegistry.toStream(registry, configAtom).pipe(
    Stream.filter((value) => value !== null),
    Stream.runHead,
    Effect.timeoutOption(SESSION_GRANTS_TIMEOUT),
  );
  return Option.isSome(Option.flatten(config));
}, Effect.scoped);

export interface EnvironmentCatalogState {
  readonly isReady: boolean;
  readonly entries: ReadonlyMap<EnvironmentIdType, ConnectionCatalogEntry>;
}

export function* enabledEnvironmentIds(
  catalog: EnvironmentCatalogState,
): Generator<EnvironmentIdType> {
  for (const [environmentId, entry] of catalog.entries) {
    if (entry.enabled && entry.unsupportedReason === undefined) {
      yield environmentId;
    }
  }
}

const EMPTY_ENVIRONMENT_CATALOG_STATE: EnvironmentCatalogState = Object.freeze({
  isReady: false,
  entries: new Map(),
});

export function createEnvironmentCatalogAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const serial = { mode: "serial" as const, key: () => "environment-catalog" };
  const catalogAtom = runtime.atom(
    Stream.unwrap(
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.map((registry) =>
          SubscriptionRef.changes(registry.entries).pipe(
            Stream.map((entries) => ({
              isReady: true,
              entries,
            })),
          ),
        ),
      ),
    ),
    { initialValue: EMPTY_ENVIRONMENT_CATALOG_STATE },
  );

  const catalogValueAtom = Atom.make((get) =>
    AsyncResult.getOrElse(get(catalogAtom), () => EMPTY_ENVIRONMENT_CATALOG_STATE),
  ).pipe(Atom.withLabel("environment-catalog-value"));

  const pullRequestRoutingPermissionsAtom = runtime.atom(
    Stream.unwrap(
      PullRequestRoutingPermissions.pipe(Effect.map((permissions) => permissions.changes)),
    ),
    { initialValue: [] as ReadonlyArray<StoredPullRequestRoutingPermission> },
  );
  const pullRequestRoutingPermissionsValueAtom = Atom.make((get) =>
    AsyncResult.getOrElse(get(pullRequestRoutingPermissionsAtom), () => []),
  ).pipe(Atom.withLabel("environment-pull-request-routing-permissions"));
  const setPullRequestRoutingPermission = createRuntimeCommand(runtime, {
    label: "environment-catalog:pull-request-routing-permission",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: Effect.fn(function* (input: {
      readonly environmentId: EnvironmentIdType;
      readonly permission: PullRequestRoutingPermission;
    }) {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const entry = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
      if (entry === undefined)
        return yield* new EnvironmentRegistry.EnvironmentNotRegisteredError({
          environmentId: input.environmentId,
        });
      const permissions = yield* PullRequestRoutingPermissions;
      yield* permissions.set(entry, input.permission);
    }),
  });

  const networkStatusAtom = runtime.atom(
    Stream.unwrap(
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.map((registry) => SubscriptionRef.changes(registry.networkStatus)),
      ),
    ),
    { initialValue: "unknown" as const },
  );

  const networkStatusValueAtom = Atom.make((get) =>
    AsyncResult.getOrElse(get(networkStatusAtom), () => "unknown" as const),
  ).pipe(Atom.withLabel("environment-network-status-value"));

  const stateAtom = Atom.family((environmentId: EnvironmentIdType) =>
    runtime.atom(
      followStreamInEnvironment(
        environmentId,
        Stream.unwrap(
          EnvironmentSupervisor.EnvironmentSupervisor.pipe(
            Effect.map((supervisor) => SubscriptionRef.changes(supervisor.state)),
          ),
        ),
      ),
      { initialValue: AVAILABLE_CONNECTION_STATE },
    ),
  );

  const sessionGenerationAtom = (environmentId: EnvironmentIdType) =>
    environmentSessionGenerationAtom(runtime, environmentId);

  const register = createRuntimeCommand(runtime, {
    label: "environment-catalog:register",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: (
      target: Parameters<EnvironmentRegistry.EnvironmentRegistry["Service"]["register"]>[0],
    ) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.register(target)),
      ),
  });
  const remove = createRuntimeCommand(runtime, {
    label: "environment-catalog:remove",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: (environmentId: EnvironmentIdType) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.remove(environmentId)),
      ),
  });
  const removeRelayEnvironments = createRuntimeCommand(runtime, {
    label: "environment-catalog:remove-relay-environments",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: (_input: void) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.removeRelayEnvironments()),
      ),
  });
  const setEnabled = createRuntimeCommand(runtime, {
    label: "environment-catalog:set-enabled",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: (input: { readonly environmentId: EnvironmentIdType; readonly enabled: boolean }) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.setEnabled(input.environmentId, input.enabled)),
      ),
  });
  const removeRoute = createRuntimeCommand(runtime, {
    label: "environment-catalog:remove-route",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: (input: { readonly environmentId: EnvironmentIdType; readonly routeId: string }) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.removeRoute(input.environmentId, input.routeId)),
      ),
  });
  const reorderRoutes = createRuntimeCommand(runtime, {
    label: "environment-catalog:reorder-routes",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: (input: {
      readonly environmentId: EnvironmentIdType;
      readonly routeIds: ReadonlyArray<string>;
    }) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.reorderRoutes(input.environmentId, input.routeIds)),
      ),
  });
  const retryNow = createRuntimeCommand(runtime, {
    label: "environment-catalog:retry-now",
    scheduler: commandScheduler,
    concurrency: serial,
    execute: (environmentId: EnvironmentIdType) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.retryNow(environmentId)),
      ),
  });

  const confirmReachable = createRuntimeCommand(runtime, {
    label: "environment-catalog:confirm-reachable",
    scheduler: commandScheduler,
    execute: (environmentId: EnvironmentIdType) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.run(environmentId, confirmEnvironmentReachable())),
      ),
  });
  const sessions = createEnvironmentSessionAtoms(runtime);
  const reconnectForThread = createRuntimeCommand(runtime, {
    label: "environment-catalog:reconnect-for-thread",
    scheduler: commandScheduler,
    execute: (environmentId: EnvironmentIdType, atoms) =>
      EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.flatMap((registry) => registry.run(environmentId, reconnectEnvironment())),
        Effect.flatMap((connected) =>
          connected
            ? awaitThreadGrants(
                atoms,
                sessions.sessionStateAtom(environmentId),
                sessions.initialConfigValueAtom(environmentId),
              )
            : Effect.succeed(false),
        ),
      ),
  });

  return {
    catalogAtom,
    catalogValueAtom,
    pullRequestRoutingPermissionsValueAtom,
    setPullRequestRoutingPermission,
    networkStatusAtom,
    networkStatusValueAtom,
    stateAtom,
    sessionGenerationAtom,
    register,
    remove,
    removeRoute,
    reorderRoutes,
    removeRelayEnvironments,
    retryNow,
    confirmReachable,
    reconnectForThread,
    setEnabled,
  };
}
