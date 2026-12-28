/**
 * The file the Token Speedometer plug-in writes
 * (`integrations/token-monitor-speedometer/activity.cjs`) so Screddy's menu bar
 * and Agent Swarm can show Token Monitor's own live rate.
 */
/** How often the menu bar and the Agent Swarm re-read this snapshot. Both use this interval. */
export const ACTIVE_THROUGHPUT_REFRESH_MS = 2_000;
export const TOKEN_MONITOR_RATE_MAX_AGE_MS = 15_000;
/**
 * Token Monitor reports idle whenever no output arrived in the last few seconds, which happens
 * between tool calls while agents are still working; remember (but never display as current) the last rate.
 */
export const TOKEN_MONITOR_IDLE_HOLD_MS = 30_000;
/** Today's totals stay on the menu longer than the rate; a rate this old is not "now". */
export const TOKEN_MONITOR_TOTALS_MAX_AGE_MS = 10 * 60_000;

const STOPPED =
  "The speedometer stopped updating. Allow it to run in the background, or restart it from Token Monitor's plug-ins.";
export const TOKEN_MONITOR_AWAITING_APPROVAL =
  "Token Monitor is waiting for you to approve the new speedometer version. Approve it in Token Monitor's plug-ins.";

export interface TokenMonitorPresentOptions {
  /** The installed speedometer is not the revision Token Monitor's user approved. */
  readonly awaitingApproval?: boolean;
  /** The caller's memory of the last live rate, updated in place; see holdLiveRateThroughIdle. */
  readonly liveRateMemory?: { current: TokenMonitorLiveRateMemory | null };
}

/** The live rate is too old to show, so the caller may check whether the plug-in is blocked. */
const tokenMonitorRateIsStale = (snapshot: TokenMonitorSnapshot | null, now: number) =>
  snapshot === null ||
  !(metricObservedAt(snapshot, "rateObservedAt") <= now) ||
  now - metricObservedAt(snapshot, "rateObservedAt") > TOKEN_MONITOR_RATE_MAX_AGE_MS;

export interface TokenMonitorToday {
  readonly totalTokens: number;
  readonly knownUsd: number | null;
  readonly costComplete: boolean;
}

export interface TokenMonitorLimit {
  readonly label: string;
  readonly windows: readonly { readonly label: string; readonly remainingPercent: number }[];
}

export interface TokenMonitorLiveRate {
  readonly state: "live" | "idle" | "unavailable";
  readonly reason: string | null;
  /** Output tok/s. Idle is a measured 0, not Token Monitor's retained last speed. */
  readonly speed: number | null;
  /** Matched tokens per minute. Idle is 0. */
  readonly burn: number | null;
  readonly activeAgents: number | null;
}

export interface TokenMonitorSnapshot {
  readonly version: 1;
  readonly writtenAt: number;
  readonly todayObservedAt?: number | null;
  readonly limitsObservedAt?: number | null;
  readonly rateObservedAt?: number | null;
  readonly trayIcon: boolean;
  readonly today: TokenMonitorToday | null;
  readonly limits: readonly TokenMonitorLimit[];
  readonly liveRate: TokenMonitorLiveRate | null;
  readonly error: string | null;
}

// Legacy snapshots cannot attest to freshness after a failed read.
export function metricObservedAt(
  snapshot: TokenMonitorSnapshot,
  metric: "todayObservedAt" | "limitsObservedAt" | "rateObservedAt",
): number {
  const observed = snapshot[metric];
  return observed === undefined
    ? metric === "rateObservedAt" || !snapshot.error
      ? snapshot.writtenAt
      : Number.NEGATIVE_INFINITY
    : (observed ?? Number.NEGATIVE_INFINITY);
}

export type PresentedTokenRate =
  | {
      readonly status: "measured";
      readonly tokensPerSecond: number;
      readonly burnTokensPerSecond: number | null;
    }
  | { readonly status: "sampling" }
  | { readonly status: "unavailable"; readonly detail: string | null };

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parseToday(value: unknown): TokenMonitorToday | null | undefined {
  if (value === null) return null;
  if (!isRecord(value) || finite(value.totalTokens) === null) return undefined;
  if (value.knownUsd !== null && finite(value.knownUsd) === null) return undefined;
  if (typeof value.costComplete !== "boolean") return undefined;
  return {
    totalTokens: value.totalTokens as number,
    knownUsd: value.knownUsd as number | null,
    costComplete: value.costComplete,
  };
}

function parseLimits(value: unknown): TokenMonitorLimit[] | null {
  if (!Array.isArray(value)) return null;
  const limits: TokenMonitorLimit[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.label !== "string" || !Array.isArray(entry.windows)) {
      return null;
    }
    const windows: { label: string; remainingPercent: number }[] = [];
    for (const window of entry.windows) {
      if (!isRecord(window) || typeof window.label !== "string") return null;
      const remainingPercent = finite(window.remainingPercent);
      if (remainingPercent === null) return null;
      windows.push({ label: window.label, remainingPercent });
    }
    limits.push({ label: entry.label, windows });
  }
  return limits;
}

/** `undefined` rejects the file; `null` means the field was absent. */
function parseLiveRate(value: unknown): TokenMonitorLiveRate | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return undefined;
  if (value.state !== "live" && value.state !== "idle" && value.state !== "unavailable") {
    return undefined;
  }
  if (value.reason !== null && typeof value.reason !== "string") return undefined;
  if (value.speed !== null && finite(value.speed) === null) return undefined;
  if (value.burn !== null && finite(value.burn) === null) return undefined;
  const activeAgents = value.activeAgents;
  if (
    activeAgents !== null &&
    (typeof activeAgents !== "number" || !Number.isInteger(activeAgents) || activeAgents < 0)
  ) {
    return undefined;
  }
  return {
    state: value.state,
    reason: value.reason,
    speed: value.speed as number | null,
    burn: value.burn as number | null,
    activeAgents,
  };
}

function parseError(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export function parseTokenMonitorSnapshot(text: string): TokenMonitorSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || typeof parsed.trayIcon !== "boolean") {
    return null;
  }
  const writtenAt = finite(parsed.writtenAt);
  const today = parseToday(parsed.today);
  const limits = parseLimits(parsed.limits);
  const liveRate = parseLiveRate("liveRate" in parsed ? parsed.liveRate : undefined);
  const error = parseError("error" in parsed ? parsed.error : undefined);
  if (writtenAt === null || today === undefined || limits === null) return null;
  if (liveRate === undefined || error === undefined) return null;
  const times: {
    todayObservedAt?: number | null;
    limitsObservedAt?: number | null;
    rateObservedAt?: number | null;
  } = {};
  for (const key of ["todayObservedAt", "limitsObservedAt", "rateObservedAt"] as const) {
    if (parsed[key] === undefined) continue;
    if (parsed[key] !== null && finite(parsed[key]) === null) return null;
    times[key] = finite(parsed[key]);
  }
  return {
    version: 1,
    writtenAt,
    trayIcon: parsed.trayIcon,
    today,
    limits,
    liveRate,
    error,
    ...times,
  };
}

/**
 * The number the speedometer shows: output tok/s while live, 0 while idle, and
 * nothing that looks like a measurement while Token Monitor is still sampling
 * or has stopped writing.
 */
export function presentTokenMonitorRate(
  snapshot: TokenMonitorSnapshot | null,
  now: number,
  options: TokenMonitorPresentOptions = {},
): PresentedTokenRate {
  if (options.awaitingApproval && tokenMonitorRateIsStale(snapshot, now)) {
    return { status: "unavailable", detail: TOKEN_MONITOR_AWAITING_APPROVAL };
  }
  if (snapshot === null) return { status: "unavailable", detail: null };
  if (tokenMonitorRateIsStale(snapshot, now)) {
    return { status: "unavailable", detail: STOPPED };
  }
  const rate = snapshot.liveRate;
  if (rate === null) {
    return { status: "unavailable", detail: snapshot.error ?? "Token Monitor has no live rate." };
  }
  if (rate.state === "idle") {
    return { status: "measured", tokensPerSecond: 0, burnTokensPerSecond: 0 };
  }
  if (rate.state === "live" && rate.speed !== null && rate.speed >= 0) {
    return {
      status: "measured",
      tokensPerSecond: rate.speed,
      burnTokensPerSecond: rate.burn === null || rate.burn < 0 ? null : rate.burn / 60,
    };
  }
  if (rate.reason === "waitingForSample") return { status: "sampling" };
  return {
    status: "unavailable",
    detail: snapshot.error ?? "Token Monitor has no measured tok/s.",
  };
}

export interface SwarmTokenMonitorReading {
  readonly liveRate: {
    readonly status: "measured" | "sampling" | "unavailable";
    readonly tokensPerSecond: number | null;
    readonly burnTokensPerSecond: number | null;
    readonly reason: string | null;
  } | null;
  readonly source: {
    readonly id: "tokenMonitor";
    readonly status: "unavailable";
    readonly detail: string;
  } | null;
}

/**
 * `text === null` means the snapshot file is not there, so the swarm may use
 * its own transcripts. A file that exists but cannot be read, or a rate that
 * is not a measurement, does not fall back to a second number.
 */
export function interpretTokenMonitorForSwarm(
  text: string | null,
  nowMs: number,
  options: TokenMonitorPresentOptions = {},
): SwarmTokenMonitorReading {
  if (text === null) return { liveRate: null, source: null };
  const parsed = parseTokenMonitorSnapshot(text);
  const held = options.liveRateMemory
    ? holdLiveRateThroughIdle(parsed, options.liveRateMemory.current)
    : { snapshot: parsed, memory: null };
  if (options.liveRateMemory) options.liveRateMemory.current = held.memory;
  const snapshot = held.snapshot;
  if (snapshot === null) {
    const detail = "Token Monitor's snapshot could not be read.";
    return {
      liveRate: {
        status: "unavailable",
        tokensPerSecond: null,
        burnTokensPerSecond: null,
        reason: detail,
      },
      source: { id: "tokenMonitor", status: "unavailable", detail },
    };
  }
  const presented = presentTokenMonitorRate(snapshot, nowMs, options);
  if (presented.status === "measured") {
    return {
      liveRate: {
        status: "measured",
        tokensPerSecond: presented.tokensPerSecond,
        burnTokensPerSecond: presented.burnTokensPerSecond,
        reason: null,
      },
      source: options.awaitingApproval
        ? { id: "tokenMonitor", status: "unavailable", detail: TOKEN_MONITOR_AWAITING_APPROVAL }
        : snapshot.error
          ? { id: "tokenMonitor", status: "unavailable", detail: snapshot.error }
          : null,
    };
  }
  if (presented.status === "sampling") {
    return {
      liveRate: {
        status: "sampling",
        tokensPerSecond: null,
        burnTokensPerSecond: null,
        reason: null,
      },
      source: null,
    };
  }
  const detail = presented.detail ?? "Token Monitor has no measured tok/s.";
  return {
    liveRate: {
      status: "unavailable",
      tokensPerSecond: null,
      burnTokensPerSecond: null,
      reason: detail,
    },
    source: { id: "tokenMonitor", status: "unavailable", detail },
  };
}

/** The last measured live rate, retained independently of the current measurement. */
export interface TokenMonitorLiveRateMemory {
  readonly speed: number;
  readonly burn: number | null;
  readonly writtenAt: number;
}

/**
 * Retains the last live rate separately during an idle gap, without changing the current measurement.
 */
export function holdLiveRateThroughIdle(
  snapshot: TokenMonitorSnapshot | null,
  memory: TokenMonitorLiveRateMemory | null,
): {
  readonly snapshot: TokenMonitorSnapshot | null;
  readonly memory: TokenMonitorLiveRateMemory | null;
} {
  const rate = snapshot?.liveRate;
  if (!snapshot || !rate) return { snapshot, memory };
  if (rate.state === "live" && rate.speed !== null) {
    return {
      snapshot,
      memory: { speed: rate.speed, burn: rate.burn, writtenAt: snapshot.writtenAt },
    };
  }
  if (rate.state !== "idle") return { snapshot, memory };
  const holding =
    memory !== null &&
    (rate.activeAgents ?? 0) > 0 &&
    snapshot.writtenAt >= memory.writtenAt &&
    snapshot.writtenAt - memory.writtenAt <= TOKEN_MONITOR_IDLE_HOLD_MS;
  if (!holding) return { snapshot, memory: null };
  return { snapshot, memory };
}
