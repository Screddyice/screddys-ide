import { resolveUsageAccess } from "@t3tools/client-runtime/state/usage-access";
import type { EnvironmentId } from "@t3tools/contracts";

import { useAppActive } from "../../lib/appState";
import { useServerConfigs } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useEnvironmentQuery } from "../../state/query";
import { selectedHandoffPair } from "../../state/screddy-handoff-pair";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import type { ContextInput } from "./buildMissionContext";
import { useAtomValueWhileVisible, useHomeRouteVisible } from "./home-route-visibility";

export function useMissionSwarm(
  connected: ContextInput["environments"],
  selected: EnvironmentId | null,
) {
  const active = useAppActive();
  const visible = useHomeRouteVisible() && active;
  const threads = useAtomValueWhileVisible(environmentThreadShells.threadShellsAtom, visible);
  const preferences = useEnvironmentQuery(mobilePreferencesAtom);
  const configs = useServerConfigs();
  const saved = preferences.data;
  const pair = saved && selectedHandoffPair(saved);
  const macs = connected.filter(
    (host) => configs.get(host.environmentId)?.environment.platform.os === "darwin",
  );
  // Match the Mac sidebar's primary inventory. Never guess between several Macs.
  const environmentId =
    selected ??
    saved?.machineSwitch?.mac ??
    pair?.mac ??
    (connected.length === 1 ? connected[0]?.environmentId : null) ??
    (!pair && macs.length === 1 ? macs[0]?.environmentId : null) ??
    null;
  const reachable = connected.some((host) => host.environmentId === environmentId);
  const session = useEnvironmentQuery(
    visible && reachable && environmentId !== null
      ? environmentSession.sessionStateAtom(environmentId)
      : null,
  );
  const access = resolveUsageAccess({
    connectionPhase: reachable ? "connected" : "offline",
    session: session.data,
    hasSessionError: session.error !== null,
  });
  const enabled = visible && reachable && access.canReadDiagnostics && preferences.isSuccess;
  const inventory = useEnvironmentQuery(
    enabled && environmentId !== null
      ? serverEnvironment.swarmSnapshot({ environmentId, input: {} })
      : null,
  );
  const snapshot = inventory.isSuccess ? inventory.data : null;
  // Token and routing gaps do not affect which agents are visible.
  const incomplete = snapshot?.sources.some(
    (source) => source.id === "agentSync" && source.status === "unavailable",
  );
  const loading =
    (!saved && !preferences.error) || access.isPending || (enabled && !inventory.error);
  const status = incomplete ? "partial" : snapshot ? "ready" : loading ? "loading" : "unavailable";
  return { environmentId, threads, snapshot, status } as const;
}
