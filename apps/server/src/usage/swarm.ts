import type { SwarmRoute, UsageProviderKind } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { isPeerReviewFolder, type AgentSyncEvent } from "./agentSync.ts";

/** Rates cover this much of the recent past; long enough to span a reply, short enough to feel live. */
export const SWARM_WINDOW_MS = 30_000;
/** A session mid-turn with no hook event and no transcript write for this long has most likely died. */
export const SWARM_LIVE_ACTIVITY_MS = 10 * 60_000;
/** A subagent transcript untouched this long has finished. */
export const SWARM_SUBAGENT_LIVE_MS = 90_000;
/** Agent Sync keeps a working session listed this long; the swarm narrows it with transcript writes. */
const WORKING_PREFILTER_MS = 6 * 60 * 60_000;
const ROUTE_WINDOW_MS = 15 * 60_000;
const MAX_ROUTES = 8;

export interface SwarmCandidate {
  readonly provider: UsageProviderKind;
  readonly sessionId: string;
  readonly startedAtMs: number;
  readonly lastEventMs: number;
  readonly cwd: string | null;
  readonly model: string | null;
  readonly transcriptPath: string | null;
  readonly state: "running" | "finishing";
}

const nonEmpty = (value: string | undefined) => (value?.trim() ? value.trim() : null);

/**
 * Grok Build reuses Claude Code's hooks, so Agent Sync records its sessions as `claude`; its
 * transcripts live under `.grok`.
 */
function swarmProvider(event: Pick<AgentSyncEvent, "provider" | "transcriptPath">) {
  const path = event.transcriptPath ?? "";
  if (/[/\\]\.grok[/\\]/u.test(path)) return "grok" as const;
  return event.provider;
}

/**
 * Agent Sync sessions whose latest turn started and has not stopped, plus sessions whose turn
 * ended inside the rate window (`finishing`), newest first.
 */
export function workingSwarmSessions(
  events: readonly AgentSyncEvent[],
  nowMs: number,
): SwarmCandidate[] {
  const bySession = new Map<string, AgentSyncEvent[]>();
  for (const event of events) {
    const key = `${event.provider}\0${event.sessionId}`;
    const list = bySession.get(key);
    if (list === undefined) bySession.set(key, [event]);
    else list.push(event);
  }
  const working: SwarmCandidate[] = [];
  for (const list of bySession.values()) {
    list.sort((a, b) => a.at - b.at);
    const last = list.at(-1)!;
    const age = nowMs - last.at;
    const state =
      last.event === "promptSubmit"
        ? age <= WORKING_PREFILTER_MS
          ? "running"
          : null
        : age <= SWARM_WINDOW_MS && list.some((event) => event.event === "promptSubmit")
          ? "finishing"
          : null;
    if (state === null) continue;
    let cwd: string | null = null;
    let model: string | null = null;
    let transcriptPath: string | null = null;
    for (const event of list) {
      cwd = nonEmpty(event.cwd) ?? cwd;
      model = nonEmpty(event.model) ?? model;
      transcriptPath = nonEmpty(event.transcriptPath) ?? transcriptPath;
    }
    if (isPeerReviewFolder(cwd)) continue;
    working.push({
      provider: swarmProvider({ provider: last.provider, transcriptPath: transcriptPath ?? "" }),
      sessionId: last.sessionId,
      startedAtMs: list[0]!.at,
      lastEventMs: last.at,
      cwd,
      model,
      transcriptPath,
      state,
    });
  }
  return working.sort((a, b) => b.lastEventMs - a.lastEventMs);
}

/** Still running: a hook fired or the transcript grew recently. */
export function isSwarmSessionLive(
  candidate: Pick<SwarmCandidate, "lastEventMs">,
  transcriptMtimeMs: number | null,
  nowMs: number,
): boolean {
  return nowMs - Math.max(candidate.lastEventMs, transcriptMtimeMs ?? 0) <= SWARM_LIVE_ACTIVITY_MS;
}

export interface SwarmTokenSample {
  readonly timestampMs: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly model: string;
}

export interface SwarmTokenRates {
  /** Null when the window has no sample. A sample of zero is a measured 0, not an empty window. */
  readonly outputTokensPerSecond: number | null;
  readonly burnTokensPerSecond: number | null;
  readonly sessionTokens: number;
  /** The model of the newest sample, which names what the agent runs right now. */
  readonly latestModel: string | null;
}

/**
 * One agent's own rate over the window. The swarm total adds these per agent, as Token Monitor's
 * live rate does since #6, so two agents generating at once read as their combined throughput
 * rather than an average of the two.
 */
export function swarmTokenRates(
  samples: readonly SwarmTokenSample[],
  nowMs: number,
  sinceMs: number,
  windowMs: number = SWARM_WINDOW_MS,
): SwarmTokenRates {
  let windowOutput = 0;
  let windowTotal = 0;
  let sessionTokens = 0;
  let measured = false;
  let latest: SwarmTokenSample | null = null;
  for (const sample of samples) {
    if (sample.timestampMs > nowMs) continue;
    if (sample.timestampMs >= sinceMs) sessionTokens += sample.totalTokens;
    if (sample.timestampMs > nowMs - windowMs) {
      measured = true;
      windowOutput += sample.outputTokens;
      windowTotal += sample.totalTokens;
    }
    if (latest === null || sample.timestampMs >= latest.timestampMs) latest = sample;
  }
  const seconds = windowMs / 1000;
  return {
    outputTokensPerSecond: measured ? windowOutput / seconds : null,
    burnTokensPerSecond: measured ? windowTotal / seconds : null,
    sessionTokens,
    latestModel: latest?.model ?? null,
  };
}

/** Where Claude Code writes a session's subagent transcripts: `<session>/subagents/` beside it. */
export function claudeSubagentDirectory(transcriptPath: string, separator: string): string | null {
  if (!transcriptPath.endsWith(".jsonl")) return null;
  return `${transcriptPath.slice(0, -".jsonl".length)}${separator}subagents`;
}

export const isClaudeSubagentTranscript = (name: string) => /^agent-[\w-]+\.jsonl$/u.test(name);

/** Codex keeps rollouts in local-date folders; a session started today or yesterday is in one of these. */
export function codexRolloutDayFolders(
  nowMs: number,
  timeZone: DateTime.TimeZone | string = DateTime.zoneMakeLocal(),
): string[] {
  const folders: string[] = [];
  for (const offset of [0, 1]) {
    const parts = DateTime.toParts(
      DateTime.makeZonedUnsafe(nowMs - offset * 86_400_000, { timeZone }),
    );
    folders.push(
      [
        String(parts.year),
        String(parts.month).padStart(2, "0"),
        String(parts.day).padStart(2, "0"),
      ].join("/"),
    );
  }
  return folders;
}

const stringField = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/** Routing decisions from the tail of routing.jsonl in the last few minutes, newest first. */
export function parseRoutingTail(text: string, nowMs: number): SwarmRoute[] {
  const routes: Array<SwarmRoute & { readonly atMs: number }> = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const at = stringField(record["ts"]);
    const model = stringField(record["model"]);
    const atMs = at === null ? Number.NaN : Date.parse(at);
    if (model === null || !Number.isFinite(atMs) || nowMs - atMs > ROUTE_WINDOW_MS) continue;
    const exit = record["exit"];
    routes.push({
      at: DateTime.formatIso(DateTime.makeUnsafe(atMs)),
      atMs,
      model,
      taskClass: stringField(record["task_class"]),
      decidedBy: stringField(record["decided_by"]),
      exitCode: typeof exit === "number" && Number.isFinite(exit) ? exit : null,
    });
  }
  return routes
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, MAX_ROUTES)
    .map(({ atMs: _, ...route }) => route);
}
