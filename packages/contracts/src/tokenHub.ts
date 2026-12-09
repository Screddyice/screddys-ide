import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Trimmed view of one Token Monitor hub device, as served by `GET /api/devices`. */
export const TokenHubPeriod = Schema.Struct({
  totalTokens: Schema.optional(Schema.Number),
  costUsd: Schema.optional(Schema.Number),
  cacheReadTokens: Schema.optional(Schema.Number),
  cacheWriteTokens: Schema.optional(Schema.Number),
  outputTokens: Schema.optional(Schema.Number),
  /** Token totals keyed by tracked client id (claude, codex, cursor, devin, ...). */
  clients: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  clientCosts: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
});
export type TokenHubPeriod = typeof TokenHubPeriod.Type;

export const TokenHubLimitWindow = Schema.Struct({
  kind: Schema.String,
  label: Schema.optional(Schema.String),
  usedPercent: Schema.optional(Schema.NullOr(Schema.Number)),
  remainingPercent: Schema.optional(Schema.NullOr(Schema.Number)),
  resetsAt: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TokenHubLimitWindow = typeof TokenHubLimitWindow.Type;

export const TokenHubLimitProvider = Schema.Struct({
  provider: Schema.String,
  accountLabel: Schema.optional(Schema.String),
  accountName: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  windows: Schema.optional(Schema.Array(TokenHubLimitWindow)),
});
export type TokenHubLimitProvider = typeof TokenHubLimitProvider.Type;

export const TokenHubDevice = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  hostname: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  deviceKind: Schema.optional(Schema.String),
  osName: Schema.optional(Schema.String),
  agentVersion: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
  receivedAt: Schema.optional(Schema.String),
  today: Schema.optional(TokenHubPeriod),
  month: Schema.optional(TokenHubPeriod),
  allTime: Schema.optional(TokenHubPeriod),
  limitsProviders: Schema.optional(Schema.Array(TokenHubLimitProvider)),
});
export type TokenHubDevice = typeof TokenHubDevice.Type;

export const TokenHubSnapshot = Schema.Struct({
  /** When this server last fetched the hub successfully. */
  fetchedAt: TrimmedNonEmptyString,
  hubUrl: TrimmedNonEmptyString,
  devices: Schema.Array(TokenHubDevice),
});
export type TokenHubSnapshot = typeof TokenHubSnapshot.Type;

export class TokenHubReadError extends Schema.TaggedError<TokenHubReadError>()(
  "TokenHubReadError",
  {
    reason: Schema.Literals(["notConfigured", "requestFailed", "invalidResponse"]),
    detail: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Token hub read failed (${this.reason}): ${this.detail}`;
  }
}
