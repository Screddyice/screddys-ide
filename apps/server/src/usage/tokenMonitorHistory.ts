import type { UsageProviderKind } from "@t3tools/contracts";
import { tokenCount, type UsageRecord } from "@t3tools/provider-core/server/usage";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Token Monitor's per-day totals for every tool it knows, below its own data directory. */
export const TOKEN_MONITOR_HISTORY_FILE = "daily-history-calendars.json";

/**
 * Tools whose usage lives in an account, not in local transcripts. The rest are read from folders
 * a user can switch off, so filling those in would undo that choice.
 */
export const TOKEN_MONITOR_PROVIDERS = ["cursor", "devin"] as const satisfies UsageProviderKind[];
type TokenMonitorProvider = (typeof TOKEN_MONITOR_PROVIDERS)[number];

export interface TokenMonitorDay {
  readonly provider: TokenMonitorProvider;
  readonly day: string;
  readonly records: readonly UsageRecord[];
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const child = (value: unknown, key: string): Record<string, unknown> => {
  const found = isRecord(value) ? value[key] : undefined;
  return isRecord(found) ? found : {};
};

function dayRecords(
  day: unknown,
  provider: TokenMonitorProvider,
  timestampMs: number,
): UsageRecord[] {
  return Object.entries(child(day, "observations")).flatMap(([key, entry]) => {
    if (!isRecord(entry) || entry.client !== provider || typeof entry.modelId !== "string")
      return [];
    const tokens = tokenCount(entry.tokens);
    if (tokens === 0) return [];
    const cachedInputTokens = tokenCount(entry.cacheReadTokens);
    const cacheCreationTokens = tokenCount(entry.cacheWriteTokens);
    const outputTokens = tokenCount(entry.outputTokens);
    return {
      provider,
      timestampMs,
      model: entry.modelId,
      sessionId: "",
      totals: {
        uncachedInputTokens: Math.max(
          0,
          tokens - cachedInputTokens - cacheCreationTokens - outputTokens,
        ),
        cachedInputTokens,
        cacheCreationTokens,
        outputTokens,
        reasoningTokens: Math.min(outputTokens, tokenCount(entry.reasoningTokens)),
      },
      // Token Monitor writes 0 for a model it has no price for.
      reportedCostUsd: typeof entry.cost === "number" && entry.cost > 0 ? entry.cost : null,
      speed: "standard" as const,
      dedupeKey: `token-monitor:${timestampMs}:${key}`,
    };
  });
}

const dayTokens = (day: unknown, provider: TokenMonitorProvider) =>
  Object.values(child(day, "observations")).reduce<number>(
    (sum, entry) =>
      isRecord(entry) && entry.client === provider ? sum + tokenCount(entry.tokens) : sum,
    0,
  );

/** Existing day buckets cannot be shifted between time zones without request timestamps. */
export function tokenMonitorCalendarMismatch(text: string, timeZone: string): string | null {
  const file = Option.getOrUndefined(decodeJson(text));
  if (!isRecord(file) || typeof file.activeCalendar !== "string") return null;
  if (isRecord(child(file, "calendars")[timeZone])) return null;
  return file.activeCalendar === timeZone ? null : file.activeCalendar;
}

/** The days Token Monitor actually counted in the requested zone. */
export function parseTokenMonitorHistory(text: string, timeZone: string): TokenMonitorDay[] {
  const file = Option.getOrUndefined(decodeJson(text));
  if (!isRecord(file)) return [];
  const calendar = child(child(file, "calendars"), timeZone);
  const settled = child(calendar, "days");
  const live = child(calendar, "liveDays");
  return [...new Set([...Object.keys(settled), ...Object.keys(live)])].flatMap((day) => {
    // Noon stays inside the local day across daylight-saving changes.
    const noon = DateTime.makeZoned(`${day}T12:00:00Z`, { timeZone, adjustForTimeZone: true });
    if (Option.isNone(noon)) return [];
    const timestampMs = DateTime.toEpochMillis(noon.value);
    return TOKEN_MONITOR_PROVIDERS.map((provider) => {
      // Today's live copy can run ahead of the settled one, which alone has the token split.
      const source =
        dayTokens(live[day], provider) > dayTokens(settled[day], provider) ? live : settled;
      return { provider, day, records: dayRecords(source[day], provider, timestampMs) };
    });
  });
}
