import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const DEVIN_WEBAPP = "https://app.devin.ai";

export interface DevinUsageReading {
  readonly usageLimits: ServerProviderUsageLimits;
  readonly planLabel: string | null;
}

type Fields = Readonly<Record<string, unknown>>;

const isoOrUndefined = (value: unknown) =>
  typeof value === "string"
    ? Option.getOrUndefined(Option.map(DateTime.make(value), DateTime.formatIso))
    : undefined;

function quotaWindow(
  id: "daily" | "weekly",
  percentage: unknown,
  resetAt: unknown,
): ServerProviderUsageWindow | null {
  if (typeof percentage !== "number") return null;
  const resetsAt = isoOrUndefined(resetAt);
  return {
    id,
    // Token Monitor relabels "session" windows, which would hide that this one is daily.
    kind: id === "daily" ? "other" : "weekly",
    label: id === "daily" ? "Daily" : "Weekly",
    usedPercent: clampPercent(percentage),
    ...(resetsAt ? { resetsAt } : {}),
    windowDurationMins: id === "daily" ? 1440 : 10080,
  };
}

/** Maps Devin's web-app quota and subscription answers onto Screddy's limit windows. */
export function devinUsageReading(input: {
  readonly checkedAt: string;
  readonly quota: Fields;
  readonly subscription: Fields;
}): DevinUsageReading {
  const { quota, subscription, checkedAt } = input;
  const slug = typeof subscription.slug === "string" ? subscription.slug.trim() : "";
  const planLabel = slug
    ? `Devin ${slug
        .split(/[-_\s]+/)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ")}`
    : null;
  if (quota.is_quota_plan !== true) {
    return {
      planLabel,
      usageLimits: makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: "This Devin plan has no daily or weekly quota.",
      }),
    };
  }
  const windows = [
    quota.hide_daily_quota === true
      ? null
      : quotaWindow("daily", quota.daily_percentage, quota.daily_reset_at),
    quotaWindow("weekly", quota.weekly_percentage, quota.weekly_reset_at),
  ].filter((window) => window !== null);
  return { planLabel, usageLimits: makeUsageLimits({ checkedAt, windows }) };
}

/** The Devin CLI's API key and organization, as `devin auth login` stores them. */
export function devinCredentials(
  credentialsToml: string,
  configJson: string,
): { readonly apiKey: string; readonly orgId: string } | null {
  const apiKey = /^\s*windsurf_api_key\s*=\s*"([^"]+)"/m.exec(credentialsToml)?.[1];
  let orgId: unknown;
  try {
    orgId = (JSON.parse(configJson) as { devin?: { org_id?: unknown } }).devin?.org_id;
  } catch {
    return null;
  }
  return apiKey && typeof orgId === "string" && orgId ? { apiKey, orgId } : null;
}

const fieldsOf = (value: unknown): Fields =>
  value !== null && typeof value === "object" ? (value as Fields) : {};

/** Reads the signed-in Devin CLI account's plan and quota; a failure is reported, never empty. */
export const readDevinUsage = Effect.fn("AcpRegistryDevinUsage.read")(function* (
  checkedAt: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const httpClient = yield* HttpClient.HttpClient;
  const dataHome = env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const configHome = env.XDG_CONFIG_HOME || path.join(home, ".config");
  const read = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
  const credentials = devinCredentials(
    yield* read(path.join(dataHome, "devin", "credentials.toml")),
    yield* read(path.join(configHome, "devin", "config.json")),
  );
  if (credentials === null) {
    return {
      planLabel: null,
      usageLimits: makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Sign in with `devin auth login` so Screddy can read Devin's plan limits.",
      }),
    } satisfies DevinUsageReading;
  }
  const getJson = (url: string) =>
    httpClient
      .execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.bearerToken(credentials.apiKey),
          HttpClientRequest.setHeader("x-cog-org-id", credentials.orgId),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.map(fieldsOf),
        Effect.timeout("15 seconds"),
      );
  return yield* Effect.all(
    {
      quota: getJson(
        `${DEVIN_WEBAPP}/api/${encodeURIComponent(credentials.orgId)}/billing/quota/usage`,
      ),
      subscription: getJson(`${DEVIN_WEBAPP}/api/billing/subscription`),
    },
    { concurrency: 2 },
  ).pipe(
    Effect.map(({ quota, subscription }) => devinUsageReading({ checkedAt, quota, subscription })),
    Effect.catch((cause) =>
      Effect.succeed({
        planLabel: null,
        usageLimits: makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: `Could not read Devin's plan limits: ${String(cause).slice(0, 200)}`,
        }),
      } satisfies DevinUsageReading),
    ),
  );
});
