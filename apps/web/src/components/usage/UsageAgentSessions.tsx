import { agentSessionCounts, agentSessionList } from "@t3tools/shared/usageAgentSessions";

import type { EnvironmentUsageStatus } from "../../state/usage";
import { Badge } from "../ui/badge";
import { PROVIDER_PRESENTATION } from "./usageProviders";

/** Claude Code, Codex and Cursor sessions the Agent Sync hooks reported, newest first. */
export function UsageAgentSessions({
  environments,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
}) {
  const list = agentSessionList(environments);
  if (list === null) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-xs font-medium text-foreground">Agent sessions</h3>
        <span className="text-xs text-muted-foreground">{agentSessionCounts(list)}</span>
      </div>
      {list.rows.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border text-xs">
          {list.rows.map((row) => (
            <li key={row.key} className="flex min-w-0 items-center gap-2 py-1.5">
              <Badge size="sm" variant={row.state === "working" ? "success" : "outline"}>
                {row.state === "working" ? "Working" : "Idle"}
              </Badge>
              <span className="shrink-0 text-foreground">
                {PROVIDER_PRESENTATION[row.provider].label}
              </span>
              <span className="min-w-0 truncate text-muted-foreground">
                {row.project}
                {row.model ? ` · ${row.model}` : ""}
                {list.multipleEnvironments ? ` · ${row.environment}` : ""}
              </span>
              <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
                {row.turns} {row.turns === 1 ? "turn" : "turns"} · {row.lastSeen}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
