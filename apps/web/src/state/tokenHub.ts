import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, TokenHubSnapshot } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

export interface TokenHubEnvironmentStatus {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPending: boolean;
  /** Whether this environment's server settings pair a token hub at all. */
  readonly configured: boolean;
  readonly error: string | null;
  readonly snapshot: TokenHubSnapshot | null;
}

const tokenHubAtom = Atom.make((get): readonly TokenHubEnvironmentStatus[] => {
  const presentations = get(environmentPresentations.presentationsAtom);
  const statuses: TokenHubEnvironmentStatus[] = [];
  for (const [environmentId, presentation] of presentations) {
    const result = get(serverEnvironment.tokenHubStats({ environmentId, input: {} }));
    const snapshot = AsyncResult.getOrElse(result, () => null);
    const tokenHub = get(serverEnvironment.settingsValueAtom(environmentId))?.tokenHub;
    const configured = tokenHub != null && tokenHub.enabled;
    statuses.push({
      environmentId,
      label: presentation.entry.target.label,
      isPending: result.waiting,
      configured,
      error:
        configured && result._tag === "Failure"
          ? "This environment could not read its token hub."
          : null,
      snapshot,
    });
  }
  return statuses;
}).pipe(Atom.withLabel("web-token-hub:stats"));

export interface TokenHubDeviceRow {
  readonly environmentLabel: string;
  readonly device: TokenHubSnapshot["devices"][number];
}

export interface TokenHubView {
  readonly environments: readonly TokenHubEnvironmentStatus[];
  /** One row per hub device, tagged with the environment that reported it. */
  readonly devices: readonly TokenHubDeviceRow[];
  readonly isPending: boolean;
}

export function useTokenHub(): TokenHubView {
  const environments = useAtomValue(tokenHubAtom);
  const devices = environments.flatMap((environment) => {
    const snapshot = environment.snapshot;
    if (snapshot === null) return [];
    return snapshot.devices.map((device) => ({
      environmentLabel: environment.label,
      device,
    }));
  });
  const answered = environments.filter((environment) => environment.snapshot !== null).length;
  const isPending = answered === 0 && environments.some((environment) => environment.isPending);
  return { environments, devices, isPending };
}
