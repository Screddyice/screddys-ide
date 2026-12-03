import type {
  MissionControlAgentProvider,
  MissionControlAgentRow,
  UsageProviderKind,
} from "@t3tools/contracts";

import { agentSessionList } from "@t3tools/shared/usageAgentSessions";

import { resolveSidebarThreadStatus } from "./Sidebar.logic";

export type MissionControlThreadStatus =
  | ReturnType<typeof resolveSidebarThreadStatus>
  | "settled"
  | "offline";

export function resolveMissionControlThreadStatus(
  thread: Parameters<typeof resolveSidebarThreadStatus>[0] & {
    readonly settledOverride: "settled" | "active" | null;
  },
  connected: boolean,
): MissionControlThreadStatus {
  if (thread.settledOverride === "settled") return "settled";
  return connected ? resolveSidebarThreadStatus(thread) : "offline";
}

const runningStatuses: ReadonlySet<MissionControlThreadStatus> = new Set(["preparing", "working"]);
// A finished thread stays the user's move until they settle it.
const attentionStatuses: ReadonlySet<MissionControlThreadStatus> = new Set([
  "approval",
  "input",
  "request",
  "needs_you",
  "failed",
  "limited",
  "ready",
]);

export function missionControlThreadView(
  status: MissionControlThreadStatus,
): "running" | "attention" | null {
  if (runningStatuses.has(status)) return "running";
  return attentionStatuses.has(status) ? "attention" : null;
}

/** Usage providers that report tokens for each Mission Control agent family. */
const usageProviderByAgent = {
  openai: "codex",
  claude: "claude",
  cursor: "cursor",
  grok: "grok",
} as const satisfies Partial<Record<MissionControlAgentProvider, UsageProviderKind>>;

export interface RunningAgentSummary {
  readonly provider: MissionControlAgentProvider;
  readonly running: number;
  /** Today's tokens from the same usage report as the menu bar; null when none reported. */
  readonly todayTokens: number | null;
}

export function summarizeRunningAgents(
  rows: readonly Pick<MissionControlAgentRow, "provider" | "status">[],
  todayUsage:
    | readonly { readonly provider: UsageProviderKind; readonly totalTokens: number }[]
    | null,
): RunningAgentSummary[] {
  const tokens = new Map(todayUsage?.map((entry) => [entry.provider, entry.totalTokens]));
  const providers: MissionControlAgentProvider[] = ["claude", "openai", "cursor", "grok", "nebos"];
  return providers.flatMap((provider) => {
    const running = rows.filter(
      (row) => row.provider === provider && row.status === "running",
    ).length;
    const kind = provider === "nebos" ? undefined : usageProviderByAgent[provider];
    const todayTokens = kind && todayUsage ? (tokens.get(kind) ?? 0) : null;
    return running > 0 || (todayTokens ?? 0) > 0 ? [{ provider, running, todayTokens }] : [];
  });
}

export interface TokenSample {
  readonly tokens: number;
  readonly atMs: number;
}

/** Tokens added per minute between two reads of today's total; null when the pair cannot say. */
export function tokensPerMinute(
  previous: TokenSample | null,
  current: TokenSample | null,
): number | null {
  if (!previous || !current) return null;
  const minutes = (current.atMs - previous.atMs) / 60_000;
  // Today's total drops at midnight, so a smaller reading is a new day, not a negative rate.
  if (minutes <= 0 || current.tokens < previous.tokens) return null;
  return Math.round((current.tokens - previous.tokens) / minutes);
}

const MIN_THROUGHPUT_GAP_MS = 45_000;
const KEEP_SAMPLES_MS = 5 * 60_000;

/**
 * Adds a read of today's total, keeping the last five minutes. A smaller total is a new day.
 * A read older than the newest one is ignored, so a dropped environment cannot erase the series.
 */
export function addTokenSample(
  samples: readonly TokenSample[],
  sample: TokenSample,
): readonly TokenSample[] {
  const latest = samples.at(-1);
  if (latest !== undefined && sample.atMs < latest.atMs) return samples;
  if (latest !== undefined && sample.tokens < latest.tokens) return [sample];
  return [
    ...samples.filter(({ atMs }) => atMs < sample.atMs && sample.atMs - atMs <= KEEP_SAMPLES_MS),
    sample,
  ];
}

/**
 * Tokens per minute since the newest read at least 45 seconds old. Reads seconds apart stay
 * out of the rate, so a burst of refreshes cannot show 0/min.
 */
export function throughputFromSamples(samples: readonly TokenSample[]): number | null {
  const current = samples.at(-1);
  if (current === undefined) return null;
  const baseline = samples.findLast(({ atMs }) => current.atMs - atMs >= MIN_THROUGHPUT_GAP_MS);
  return tokensPerMinute(baseline ?? null, current);
}

// Desktop feeds for tools the Agent Sync hooks already report; their sessions come from the hooks.
const AGENT_SYNC_COVERED = ["claude:", "codex-local:", "cursor-local:"];
const agentSyncProviders: Partial<
  Record<UsageProviderKind, readonly [MissionControlAgentProvider, string]>
> = {
  claude: ["claude", "Claude Code"],
  codex: ["openai", "Codex"],
  cursor: ["cursor", "Cursor"],
  grok: ["grok", "Grok Build"],
};

/**
 * Agents working outside Screddy. Claude Code, Codex, Cursor and Grok Build are the Agent Sync
 * sessions the Usage page lists, minus those running Screddy's own threads. Desktop feeds add
 * sources no hook covers. A Grok session the hooks already reported is not listed again from
 * its local history.
 */
export function outsideAgentRows(
  desktopRows: readonly MissionControlAgentRow[],
  environments: Parameters<typeof agentSessionList>[0],
): MissionControlAgentRow[] {
  const syncedRows = agentSessionList(environments)?.rows ?? [];
  const syncedGrokIds = new Set(
    syncedRows.filter((row) => row.provider === "grok").map((row) => row.sessionId),
  );
  const synced = syncedRows.flatMap((row): MissionControlAgentRow[] => {
    const provider = agentSyncProviders[row.provider];
    if (!provider || row.screddyThread) return [];
    return [
      {
        id: `agent-sync:${row.key}`,
        provider: provider[0],
        source: `${provider[1]} · ${row.environment}`,
        title: row.project,
        detail: [row.model, `${row.turns} ${row.turns === 1 ? "turn" : "turns"}`]
          .filter(Boolean)
          .join(" · "),
        status: row.state === "working" ? "running" : "recent",
        updatedAt: row.lastEventAt,
        url: null,
      },
    ];
  });
  const uncovered = desktopRows.filter((row) => {
    if (AGENT_SYNC_COVERED.some((prefix) => row.id.startsWith(prefix))) return false;
    if (!row.id.startsWith("grok-local:")) return true;
    return !syncedGrokIds.has(row.id.slice("grok-local:".length));
  });
  return [...uncovered, ...synced];
}

export type ThroughputActivity = "working" | "idle" | "unknown";

/** One observation of today's total. A refreshing read is not settled, so it is not recorded. */
export function noteThroughputSample(
  samples: readonly TokenSample[],
  sample: TokenSample,
  options?: { readonly refreshing?: boolean },
): readonly TokenSample[] {
  if (options?.refreshing === true || !(sample.atMs > 0) || !Number.isFinite(sample.tokens)) {
    return samples;
  }
  const latest = samples.at(-1);
  if (latest !== undefined && sample.atMs < latest.atMs) return samples;
  if (latest !== undefined && sample.atMs === latest.atMs) {
    if (sample.tokens <= latest.tokens) return samples;
    return addTokenSample(samples.slice(0, -1), sample);
  }
  if (
    latest !== undefined &&
    sample.tokens === latest.tokens &&
    sample.atMs - latest.atMs < MIN_THROUGHPUT_GAP_MS
  ) {
    return samples;
  }
  return addTokenSample(samples, sample);
}

/** The measured rate, or 0 when nothing is running. Active work stays unmeasured until a minute of reads. */
export function resolveThroughput(
  samples: readonly TokenSample[],
  activity: ThroughputActivity,
): number | null {
  const measured = throughputFromSamples(samples);
  if (measured !== null) return measured;
  return activity === "idle" ? 0 : null;
}

let retainedThroughput: readonly TokenSample[] = [];

export function retainedThroughputSamples(): readonly TokenSample[] {
  return retainedThroughput;
}

/** The one series behind every throughput reader, so closing the Usage page does not start over. */
export function retainThroughputSample(
  sample: TokenSample,
  options?: { readonly refreshing?: boolean },
): readonly TokenSample[] {
  const next = noteThroughputSample(retainedThroughput, sample, options);
  if (next !== retainedThroughput) retainedThroughput = next;
  return retainedThroughput;
}

export function clearRetainedThroughputSamples(): void {
  retainedThroughput = [];
}

const GOOGLE_TASKS_BELOW = 10;

/**
 * Google Tasks that the ranked priority rows left out, to list under them: tasks rarely outrank
 * dated work from other sources, so without this they would stay hidden behind "See more".
 */
export function googleTasksBelow<Item extends { readonly id: string; readonly source: string }>(
  items: ReadonlyArray<Item>,
  shown: ReadonlyArray<Item>,
): Item[] {
  // When the rows above are all tasks already, "See more" reaches the rest; a second list would repeat it.
  if (shown.every((item) => item.source === "tasks")) return [];
  const onScreen = new Set(shown.map((item) => item.id));
  return items
    .filter((item) => item.source === "tasks" && !onScreen.has(item.id))
    .slice(0, GOOGLE_TASKS_BELOW);
}
