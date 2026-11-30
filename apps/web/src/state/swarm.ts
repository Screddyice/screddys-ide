import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, SwarmSnapshot } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect } from "react";

import { subscribeDocumentReturn } from "../lib/documentActivity";
import { serverEnvironment } from "./server";

type SwarmSnapshotAtom = ReturnType<typeof serverEnvironment.swarmSnapshot>;

const NO_SWARM_ATOM = Atom.make(AsyncResult.initial()).pipe(
  Atom.withLabel("web-swarm:none"),
) as unknown as SwarmSnapshotAtom;

export interface SwarmSnapshotState {
  readonly snapshot: SwarmSnapshot | null;
  readonly failed: boolean;
}

export function useSwarmSnapshot(environmentId: EnvironmentId | null): SwarmSnapshotState {
  const atom =
    environmentId === null
      ? NO_SWARM_ATOM
      : serverEnvironment.swarmSnapshot({ environmentId, input: {} });
  const registry = useContext(RegistryContext);
  // A hidden or occluded window throttles the 2 s poll and stops painting, so the pill would show
  // the rate from when it was last seen. Re-read the moment the window comes back instead.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a focus/visibility listener that refreshes the swarm query atom while mounted
  useEffect(() => {
    if (environmentId === null) return;
    return subscribeDocumentReturn(() => registry.refresh(atom));
  }, [atom, environmentId, registry]);
  const result = useAtomValue(atom);
  return {
    snapshot: AsyncResult.getOrElse(result, (): SwarmSnapshot | null => null),
    failed: result._tag === "Failure",
  };
}
