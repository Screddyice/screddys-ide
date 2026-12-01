import { agentSessionList } from "@t3tools/shared/usageAgentSessions";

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

/**
 * Tokens per minute from the shared series of today's totals.
 * Null until a minute of settled reads; 0 when agent sessions are reported and none are working.
 */
export function observeTokenThroughput(
  environments: readonly EnvironmentUsageStatus[],
  todayTokens: number | null,
): number | null {
  const refreshing = environments.some((environment) =>
    environment.summary?.sources.some((source) => source.refreshing === true),
  );
  const samples =
    todayTokens === null
      ? retainedThroughputSamples()
      : // Client time, so a reread whose server readAt did not move still counts.
        retainThroughputSample({ tokens: todayTokens, atMs: Date.now() }, { refreshing });
  return resolveThroughput(samples, throughputActivity(environments));
}
