import { useAtomValue } from "@effect/atom-react";
import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type SwarmSnapshot,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useAppActive } from "../../lib/appState";
import { environmentThreadShells } from "../../state/threads";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useMachineSwitch } from "../../state/use-machine-switch";
import { useAtomValueWhileVisible, useHomeRouteVisible } from "./home-route-visibility";
import type { ContextInput } from "./buildMissionContext";

const inactive = Atom.make(AsyncResult.initial<SwarmSnapshot>());

export function useMissionSwarm(
  environments: ContextInput["environments"],
  selected: EnvironmentId | null,
) {
  const { saved, isLoaded } = useMachineSwitch();
  const active = useAppActive();
  const visible = useHomeRouteVisible() && active;
  const threads = useAtomValueWhileVisible(environmentThreadShells.threadShellsAtom, visible);
  // Desktop joins the primary machine's inventory with native runs from all connected hosts.
  const environmentId =
    selected ??
    saved?.mac ??
    (environments.length === 1 ? environments[0]?.environmentId : null) ??
    null;
  const connected = environments.some(
    (host) => host.environmentId === environmentId && host.connectionState === "connected",
  );
  const allowed = useEnvironmentScope(connected ? environmentId : null, AuthDiagnosticsReadScope);
  const enabled = visible && connected && allowed && isLoaded;
  const result = useAtomValue(
    enabled && environmentId !== null
      ? serverEnvironment.swarmSnapshot({ environmentId, input: {} })
      : inactive,
  );
  const snapshot = enabled && AsyncResult.isSuccess(result) ? result.value : null;
  // Token and routing gaps do not affect which agents are visible.
  const incomplete = snapshot?.sources.some(
    (source) => source.id === "agentSync" && source.status === "unavailable",
  );
  const status = incomplete
    ? "partial"
    : snapshot
      ? "ready"
      : !isLoaded || (enabled && result._tag === "Initial")
        ? "loading"
        : "unavailable";
  return { environmentId, threads, snapshot, status } as const;
}
