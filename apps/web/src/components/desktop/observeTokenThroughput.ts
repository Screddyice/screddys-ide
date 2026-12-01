import { agentSessionList } from "@t3tools/shared/usageAgentSessions";
import { useEffect, useSyncExternalStore } from "react";

import type { EnvironmentUsageStatus } from "../../state/usage";
import {
  resolveThroughput,
  retainThroughputSample,
  retainedThroughputSamples,
  type ThroughputActivity,
} from "../MissionControl.logic";

function throughputActivity(environments: readonly EnvironmentUsageStatus[]): ThroughputActivity {
  const sessions = agentSessionList(environments);
  if (sessions === null) return "unknown";
  return sessions.working > 0 ? "working" : "idle";
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Tokens per minute from the shared series of today's totals, recorded once per usage read.
 * Null until a minute of settled reads; 0 when agent sessions are reported and none are working.
 */
export function useTokenThroughput(
  environments: readonly EnvironmentUsageStatus[],
  todayTokens: number | null,
): number | null {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records each landed usage read into the shared series once, not on every render
  useEffect(() => {
    if (todayTokens === null) return;
    const refreshing = environments.some((environment) =>
      environment.summary?.sources.some((source) => source.refreshing === true),
    );
    const before = retainedThroughputSamples();
    // Client time, so a reread whose server readAt did not move still counts.
    const after = retainThroughputSample({ tokens: todayTokens, atMs: Date.now() }, { refreshing });
    if (after !== before) for (const listener of listeners) listener();
  }, [environments, todayTokens]);
  const samples = useSyncExternalStore(subscribe, retainedThroughputSamples);
  return resolveThroughput(samples, throughputActivity(environments));
}
