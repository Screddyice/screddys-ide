import type { EnvironmentId, UsageModelFilter, UsageSummaryInput } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { AtomRegistry } from "effect/reactivity";

import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { createEnvironmentPresentationAtoms } from "./presentation.ts";
import { executeAtomQuery, runAtomCommand, squashAtomCommandFailure } from "./runtime.ts";
import type { createServerEnvironmentAtoms } from "./server.ts";

const isEnvironmentRpcUnavailable = Schema.is(EnvironmentRpcUnavailableError);

/** The Usage tab asks each environment with that environment's configured model filter. */
export function usageSummaryInput(
  input: UsageSummaryInput,
  modelFilter: UsageModelFilter | undefined,
): UsageSummaryInput {
  return modelFilter === undefined ? input : { ...input, modelFilter };
}

const AUTOMATIC_USAGE_REFRESH_FLOOR_MS = 30_000;
// The menu bar and Mission Control each re-read usage on their own timer; one read serves both.
const usageRefreshState = new WeakMap<
  AtomRegistry.AtomRegistry,
  Map<string, { running: number; finishedAt: number }>
>();

const limitsRefreshAfter = new Map<EnvironmentId, number>();
const limitsRefreshes = new Map<EnvironmentId, Promise<unknown>>();

export async function refreshUsageLimits<A>(
  environmentId: EnvironmentId,
  refresh: () => Promise<A>,
  automatic = false,
): Promise<A | undefined> {
  const pending = limitsRefreshes.get(environmentId);
  if (pending !== undefined) {
    return automatic ? undefined : ((await pending) as A);
  }
  const refreshAfter = limitsRefreshAfter.get(environmentId) ?? 0;
  // @effect-diagnostics-next-line globalDate:off
  if (automatic && Date.now() < refreshAfter) return;
  const current = Promise.resolve()
    .then(refresh)
    .finally(() => {
      limitsRefreshes.delete(environmentId);
      // @effect-diagnostics-next-line globalDate:off
      limitsRefreshAfter.set(environmentId, Date.now() + 5 * 60_000);
    });
  limitsRefreshes.set(environmentId, current);
  return await current;
}

export async function refreshUsage({
  registry,
  server,
  presentations,
  environmentIds,
  input,
  automatic = false,
}: {
  registry: AtomRegistry.AtomRegistry;
  server: Pick<
    ReturnType<typeof createServerEnvironmentAtoms>,
    "usageSummary" | "refreshUsageRates" | "usageModelFilterAtom"
  >;
  presentations: Pick<ReturnType<typeof createEnvironmentPresentationAtoms>, "presentationAtom">;
  environmentIds: readonly EnvironmentId[];
  input: UsageSummaryInput;
  /** A timer's refresh, skipped while another read of the same usage runs or just finished. */
  automatic?: boolean;
}): Promise<void> {
  let states = usageRefreshState.get(registry);
  if (states === undefined) {
    states = new Map();
    usageRefreshState.set(registry, states);
  }
  const refreshStates = states;
  await Promise.all(
    environmentIds.map(async (environmentId) => {
      const requestInput = usageSummaryInput(
        input,
        registry.get(server.usageModelFilterAtom(environmentId)),
      );
      const key = `${environmentId}\u0000${JSON.stringify(requestInput)}`;
      const state = refreshStates.get(key) ?? { running: 0, finishedAt: Number.NEGATIVE_INFINITY };
      refreshStates.set(key, state);
      // @effect-diagnostics-next-line globalDate:off
      const now = Date.now();
      if (
        automatic &&
        (state.running > 0 || now - state.finishedAt < AUTOMATIC_USAGE_REFRESH_FLOOR_MS)
      ) {
        return;
      }
      const query = server.usageSummary({ environmentId, input: requestInput });
      const presentation = presentations.presentationAtom(environmentId);
      const controller = new AbortController();
      const abortWhenDisconnected = () => {
        if (registry.get(presentation)?.connection.phase !== "connected") controller.abort();
      };
      const unsubscribe = registry.subscribe(presentation, abortWhenDisconnected);
      abortWhenDisconnected();
      state.running += 1;
      try {
        const ratesResult = await runAtomCommand(
          registry,
          server.refreshUsageRates,
          { environmentId, input: {} },
          { reportFailure: false },
        );
        const sessionUnavailable =
          ratesResult._tag === "Failure" &&
          isEnvironmentRpcUnavailable(squashAtomCommandFailure(ratesResult));
        registry.refresh(query);
        if (sessionUnavailable || controller.signal.aborted) return;
        await executeAtomQuery(registry, query, {
          reportFailure: false,
          signal: controller.signal,
        });
      } finally {
        unsubscribe();
        state.running -= 1;
        // @effect-diagnostics-next-line globalDate:off
        state.finishedAt = Date.now();
      }
    }),
  );
}
