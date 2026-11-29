import type { UsageAgentSession, UsageSummary } from "@t3tools/contracts";

const MINUTE_MS = 60_000;

export interface AgentSessionRow extends UsageAgentSession {
  readonly key: string;
  readonly environment: string;
  /** The folder's last name, or "No folder". */
  readonly project: string;
  /** How long before the usage read the session last reported, such as "4m ago". */
  readonly lastSeen: string;
}

export interface AgentSessionList {
  readonly rows: readonly AgentSessionRow[];
  readonly working: number;
  /** More than one environment reports sessions, so rows name theirs. */
  readonly multipleEnvironments: boolean;
}

function lastSeen(at: string, readAt: string): string {
  const minutes = Math.round((Date.parse(readAt) - Date.parse(at)) / MINUTE_MS);
  if (!Number.isFinite(minutes) || minutes < 1) return "just now";
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

const projectName = (cwd: string | null) =>
  cwd
    ?.split(/[/\\]/u)
    .filter((part) => part.length > 0)
    .at(-1) ?? "No folder";

/** Agent Sync sessions across environments, newest first; null when none runs Agent Sync. */
export function agentSessionList(
  environments: readonly {
    readonly label: string;
    readonly summary: Pick<UsageSummary, "readAt" | "agentSessions"> | null;
  }[],
): AgentSessionList | null {
  const reporting = environments.filter((host) => host.summary?.agentSessions !== undefined);
  if (reporting.length === 0) return null;
  const rows = reporting
    .flatMap(({ label, summary }) =>
      (summary?.agentSessions ?? []).map((session): AgentSessionRow => ({
        ...session,
        key: `${label}\0${session.provider}\0${session.sessionId}`,
        environment: label,
        project: projectName(session.cwd),
        lastSeen: lastSeen(session.lastEventAt, summary?.readAt ?? session.lastEventAt),
      })),
    )
    // Hermes lacks toSorted.
    .sort((a, b) => b.lastEventAt.localeCompare(a.lastEventAt));
  return {
    rows,
    working: rows.filter((row) => row.state === "working").length,
    multipleEnvironments: reporting.length > 1,
  };
}

/** "2 working · 1 idle", or why the list is empty. */
export const agentSessionCounts = ({ rows, working }: AgentSessionList) =>
  rows.length === 0
    ? "None in the last hour"
    : `${working} working · ${rows.length - working} idle`;
