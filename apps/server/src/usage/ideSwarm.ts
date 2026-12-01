import type { SwarmAgent, UsageProviderKind } from "@t3tools/contracts";
import * as NodeSqlite from "node:sqlite";

import { SWARM_WINDOW_MS, type SwarmTokenSample } from "./swarm.ts";

/**
 * A running Screddy provider turn. `usedTokens` is the latest cumulative context
 * size (turn tokenUsage, otherwise the provider thread's contextUsage).
 * `outputTokens` is that turn's cumulative output when the provider reports it.
 */
export interface IdeSwarmTurn {
  readonly providerThreadId: string;
  readonly nativeId: string | null;
  readonly driver: string;
  readonly model: string | null;
  readonly usedTokens: number | null;
  readonly outputTokens: number | null;
  readonly updatedAtMs: number;
}

export interface IdeLevelSample {
  readonly timestampMs: number;
  readonly usedTokens: number;
  readonly outputTokens: number | null;
}

export interface LevelTokenReading {
  readonly outputTokensPerSecond: number | null;
  readonly burnTokensPerSecond: number | null;
  readonly sessionTokens: number;
  readonly latestModel: string | null;
}

const DRIVER_PROVIDER = new Map<string, UsageProviderKind>([
  ["claudeAgent", "claude"],
  ["claude", "claude"],
  ["cursor", "cursor"],
  ["grok", "grok"],
  ["codex", "codex"],
]);

const LEVEL_RETAIN_MS = SWARM_WINDOW_MS + 5_000;

const RUNNING_TURNS_SQL = `
SELECT
  t.active_provider_thread_id AS provider_thread_id,
  json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS native_id,
  pt.driver AS driver,
  json_extract(pt.payload_json, '$.contextUsage.usedTokens') AS thread_used,
  json_extract(turn.payload_json, '$.tokenUsage.usedTokens') AS turn_used,
  json_extract(turn.payload_json, '$.tokenUsage.outputTokens') AS turn_output,
  json_extract(turn.payload_json, '$.tokenUsage.updatedAt') AS turn_updated,
  json_extract(turn.payload_json, '$.model') AS model
FROM orchestration_v2_projection_threads t
JOIN orchestration_v2_projection_provider_threads pt
  ON pt.provider_thread_id = t.active_provider_thread_id
LEFT JOIN orchestration_v2_projection_provider_turns turn
  ON turn.provider_turn_id = (
    SELECT provider_turn_id
    FROM orchestration_v2_projection_provider_turns x
    WHERE x.provider_thread_id = t.active_provider_thread_id
    ORDER BY x.ordinal DESC
    LIMIT 1
  )
WHERE t.deleted_at IS NULL
  AND t.archived_at IS NULL
  AND t.active_provider_thread_id IS NOT NULL
  AND turn.status = 'running'
`;

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveInt(value: number | null): number | null {
  if (value === null || value <= 0) return null;
  return Math.trunc(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function rowToTurn(row: Record<string, unknown>): IdeSwarmTurn | null {
  const providerThreadId = text(row["provider_thread_id"]);
  const driver = text(row["driver"]);
  if (providerThreadId === null || driver === null) return null;
  const turnUsed = positiveInt(finiteNumber(row["turn_used"]));
  const threadUsed = positiveInt(finiteNumber(row["thread_used"]));
  const usedTokens = turnUsed ?? threadUsed;
  const turnOutput = finiteNumber(row["turn_output"]);
  const updatedAtMs = Date.parse(text(row["turn_updated"]) ?? "");
  return {
    providerThreadId,
    nativeId: text(row["native_id"]),
    driver,
    model: text(row["model"]),
    usedTokens,
    outputTokens:
      turnUsed === null || turnOutput === null ? null : Math.max(0, Math.trunc(turnOutput)),
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
  };
}

const NATIVE_SESSIONS_SQL = `
SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id
FROM orchestration_v2_projection_provider_threads
WHERE updated_at >= ?
`;

/** Provider session ids of Screddy's own threads active since `sinceIso`; none when unreadable. */
export function readIdeNativeSessionIds(dbPath: string, sinceIso: string): Set<string> {
  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = database.prepare(NATIVE_SESSIONS_SQL).all(sinceIso) as Record<string, unknown>[];
    return new Set(rows.flatMap((row) => text(row["native_id"]) ?? []));
  } catch {
    return new Set();
  } finally {
    database?.close();
  }
}

/** Running IDE turns. A missing or locked database reads as no turns. */
export function readIdeSwarmTurns(dbPath: string): IdeSwarmTurn[] {
  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = database.prepare(RUNNING_TURNS_SQL).all() as Record<string, unknown>[];
    return rows.flatMap((row) => {
      const turn = rowToTurn(row);
      return turn === null ? [] : [turn];
    });
  } catch {
    return [];
  } finally {
    database?.close();
  }
}

/** Keep a level from each poll, including one just before the rate window. */
export function rememberIdeLevel(
  previous: readonly IdeLevelSample[],
  turn: IdeSwarmTurn,
  nowMs: number,
): IdeLevelSample[] {
  if (turn.usedTokens === null) return [...previous];
  return [
    ...previous,
    {
      timestampMs: nowMs,
      usedTokens: turn.usedTokens,
      outputTokens: turn.outputTokens,
    },
  ].filter((sample) => nowMs - sample.timestampMs <= LEVEL_RETAIN_MS);
}

/**
 * Rates from cumulative counters. Session tokens are the latest level.
 * One sample has no rate yet. Growth is the latest level minus the level at
 * the start of the window, divided by the time between those samples.
 */
export function levelTokenRates(
  samples: readonly IdeLevelSample[],
  nowMs: number,
  windowMs: number = SWARM_WINDOW_MS,
): LevelTokenReading | null {
  const usable = samples
    .filter((sample) => sample.timestampMs <= nowMs && sample.usedTokens >= 0)
    .slice()
    .sort((a, b) => a.timestampMs - b.timestampMs);
  const latest = usable.at(-1);
  if (latest === undefined) return null;
  const sessionTokens = Math.max(0, Math.trunc(latest.usedTokens));
  const windowStart = nowMs - windowMs;
  let baseline = usable[0]!;
  for (const sample of usable) {
    if (sample.timestampMs <= windowStart) baseline = sample;
  }
  const elapsedSec = (latest.timestampMs - baseline.timestampMs) / 1000;
  if (elapsedSec <= 0) {
    return {
      outputTokensPerSecond: null,
      burnTokensPerSecond: null,
      sessionTokens,
      latestModel: null,
    };
  }
  const seconds = Math.min(windowMs / 1000, Math.max(elapsedSec, 1));
  const usedDelta = latest.usedTokens - baseline.usedTokens;
  const burnTokensPerSecond = usedDelta > 0 ? usedDelta / seconds : 0;
  const outputTokensPerSecond =
    latest.outputTokens === null || baseline.outputTokens === null
      ? burnTokensPerSecond
      : latest.outputTokens - baseline.outputTokens > 0
        ? (latest.outputTokens - baseline.outputTokens) / seconds
        : 0;
  return {
    outputTokensPerSecond,
    burnTokensPerSecond,
    sessionTokens,
    latestModel: null,
  };
}

/** Grok transcript samples store the context level on `totalTokens`, not an increment. */
export function grokContextRates(
  samples: readonly SwarmTokenSample[],
  nowMs: number,
): Omit<LevelTokenReading, "sessionTokens"> & { readonly sessionTokens: number | null } {
  const reading = levelTokenRates(
    samples.map((sample) => ({
      timestampMs: sample.timestampMs,
      usedTokens: sample.totalTokens,
      outputTokens: null,
    })),
    nowMs,
  );
  if (reading === null) {
    return {
      outputTokensPerSecond: null,
      burnTokensPerSecond: null,
      sessionTokens: null,
      latestModel: null,
    };
  }
  const latest = samples.reduce<SwarmTokenSample | null>(
    (current, sample) =>
      current === null || sample.timestampMs >= current.timestampMs ? sample : current,
    null,
  );
  return { ...reading, latestModel: latest?.model ?? null };
}

/**
 * Point an Agent Sync agent at the IDE provider thread it belongs to, and
 * synthesize one when Agent Sync never saw the session. The client joins on
 * the provider thread id, so the native session id has to move.
 */
export function mergeIdeSwarmAgents(
  agents: readonly SwarmAgent[],
  turns: readonly IdeSwarmTurn[],
  history: ReadonlyMap<string, readonly IdeLevelSample[]>,
  nowMs: number,
  isoAt: (ms: number) => string,
): SwarmAgent[] {
  const bySession = new Map(agents.map((agent) => [agent.sessionId, agent]));
  const replaced = new Set<string>();
  const produced: SwarmAgent[] = [];
  for (const turn of turns) {
    const provider = DRIVER_PROVIDER.get(turn.driver);
    if (provider === undefined) continue;
    const nativeAgent = turn.nativeId === null ? undefined : bySession.get(turn.nativeId);
    const directAgent = bySession.get(turn.providerThreadId);
    const existing = nativeAgent ?? directAgent;
    const reading =
      turn.usedTokens === null
        ? null
        : levelTokenRates(history.get(turn.providerThreadId) ?? [], nowMs);
    if (existing === undefined && (reading === null || turn.usedTokens === null)) continue;
    if (nativeAgent !== undefined) replaced.add(nativeAgent.key);
    if (directAgent !== undefined && directAgent !== nativeAgent) replaced.add(directAgent.key);
    const sessionTokens =
      existing?.sessionTokens ??
      reading?.sessionTokens ??
      (turn.usedTokens === null ? null : Math.trunc(turn.usedTokens));
    produced.push({
      key: `${existing?.provider ?? provider}:${turn.providerThreadId}`,
      kind: "session",
      state: "running",
      provider: existing?.provider ?? provider,
      sessionId: turn.providerThreadId,
      parentSessionId: null,
      model: turn.model ?? existing?.model ?? null,
      cwd: existing?.cwd ?? null,
      startedAt: existing?.startedAt ?? isoAt(turn.updatedAtMs > 0 ? turn.updatedAtMs : nowMs),
      lastActivityAt: isoAt(nowMs),
      outputTokensPerSecond:
        existing?.outputTokensPerSecond ?? reading?.outputTokensPerSecond ?? null,
      burnTokensPerSecond: existing?.burnTokensPerSecond ?? reading?.burnTokensPerSecond ?? null,
      sessionTokens,
    });
  }
  return [...agents.filter((agent) => !replaced.has(agent.key)), ...produced];
}
