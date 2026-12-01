import * as Schema from "effect/Schema";

import { ForwardCompatibleArray, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { UsageProviderKind } from "./usage.ts";

/** The model maker an agent's icon shows; `other` when the model name says nothing known. */
export const SwarmModelFamily = Schema.Literals([
  "claude",
  "openai",
  "cursor",
  "grok",
  "gemini",
  "devin",
  "other",
]);
export type SwarmModelFamily = typeof SwarmModelFamily.Type;

/**
 * An agent working right now outside this IDE's own threads: a Claude Code, Codex, Cursor or
 * Grok session the Agent Sync hooks saw start a turn, or a Claude subagent writing its transcript.
 */
export const SwarmAgent = Schema.Struct({
  key: TrimmedNonEmptyString,
  kind: Schema.Literals(["session", "subagent"]),
  /**
   * `finishing` ended its turn inside the rate window. Its last reply, often the largest, is
   * written just before the stop, so it still counts toward the burn rate but not as running.
   */
  state: Schema.Literals(["running", "finishing"]),
  provider: UsageProviderKind,
  sessionId: TrimmedNonEmptyString,
  /** The session a subagent works for. */
  parentSessionId: Schema.NullOr(TrimmedNonEmptyString),
  model: Schema.NullOr(TrimmedNonEmptyString),
  cwd: Schema.NullOr(TrimmedNonEmptyString),
  startedAt: Schema.String,
  lastActivityAt: Schema.String,
  /** Output tokens per second over the live window; null when this agent's transcript has no token counts. */
  outputTokensPerSecond: Schema.NullOr(Schema.Number),
  /** Every token (input, cache and output) per second over the live window; null as above. */
  burnTokensPerSecond: Schema.NullOr(Schema.Number),
  /** Every token this session used since it started; null as above. */
  sessionTokens: Schema.NullOr(NonNegativeInt),
});
export type SwarmAgent = typeof SwarmAgent.Type;

/** A model-routing decision from ~/.local/state/model-routing/routing.jsonl. */
export const SwarmRoute = Schema.Struct({
  at: Schema.String,
  model: TrimmedNonEmptyString,
  taskClass: Schema.NullOr(TrimmedNonEmptyString),
  decidedBy: Schema.NullOr(TrimmedNonEmptyString),
  exitCode: Schema.NullOr(Schema.Number),
});
export type SwarmRoute = typeof SwarmRoute.Type;

/** Token Monitor's live output rate, the same reading as the speedometer. */
export const SwarmLiveRate = Schema.Struct({
  status: Schema.Literals(["measured", "sampling", "unavailable"]),
  /** Output tok/s. Present only while `measured`, including a measured 0. */
  tokensPerSecond: Schema.NullOr(Schema.Number),
  /** Every matched token per second. Null when Token Monitor did not report a burn. */
  burnTokensPerSecond: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
});
export type SwarmLiveRate = typeof SwarmLiveRate.Type;

export const SwarmSourceId = Schema.Literals([
  "agentSync",
  "claude",
  "codex",
  "grok",
  "routing",
  "tokenMonitor",
]);
export type SwarmSourceId = typeof SwarmSourceId.Type;

export const SwarmSource = Schema.Struct({
  id: SwarmSourceId,
  status: Schema.Literals(["ok", "unavailable"]),
  detail: Schema.NullOr(TrimmedNonEmptyString),
});
export type SwarmSource = typeof SwarmSource.Type;

export const SwarmSnapshot = Schema.Struct({
  readAt: Schema.String,
  /** The span rates are measured over. */
  windowMs: NonNegativeInt,
  agents: ForwardCompatibleArray(SwarmAgent),
  /** Routing decisions from the last few minutes, newest first. */
  routes: ForwardCompatibleArray(SwarmRoute),
  sources: ForwardCompatibleArray(SwarmSource),
  /**
   * Null when Token Monitor has not written a snapshot, so the view may sum
   * transcripts. Any other status is Token Monitor's own reading.
   */
  liveRate: Schema.NullOr(SwarmLiveRate),
});
export type SwarmSnapshot = typeof SwarmSnapshot.Type;
