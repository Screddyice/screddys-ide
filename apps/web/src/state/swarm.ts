import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, SwarmSnapshot } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "./server";

type SwarmSnapshotAtom = ReturnType<typeof serverEnvironment.swarmSnapshot>;

// No environment yet reads as "still loading", the same as a request in flight.
const NO_SWARM_ATOM = Atom.make(AsyncResult.initial()).pipe(
  Atom.withLabel("web-swarm:none"),
) as unknown as SwarmSnapshotAtom;

export interface SwarmSnapshotState {
  readonly snapshot: SwarmSnapshot | null;
  /** The server could not be asked or refused; distinct from "nothing is running". */
  readonly failed: boolean;
}

/** The local server's live swarm read, re-read every two seconds while a caller is mounted. */
export function useSwarmSnapshot(environmentId: EnvironmentId | null): SwarmSnapshotState {
  const result = useAtomValue(
    environmentId === null
      ? NO_SWARM_ATOM
      : serverEnvironment.swarmSnapshot({ environmentId, input: {} }),
  );
  return {
    snapshot: AsyncResult.getOrElse(result, (): SwarmSnapshot | null => null),
    failed: result._tag === "Failure",
  };
}
