import {
  TokenHubConfig,
  TokenHubReadError,
  type TokenHubDevice,
  type TokenHubLimitProvider,
  type TokenHubLimitWindow,
  type TokenHubPeriod,
  type TokenHubSnapshot,
  settingsSecretLiteral,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { resolveSettingsSecrets } from "../secrets/settingsSecretValue.ts";
import * as Settings from "../serverSettings.ts";

/** How long a fetched snapshot stays fresh; the Usage tab polls faster than the hub updates. */
const SNAPSHOT_TTL = Duration.seconds(30);
const REQUEST_TIMEOUT = Duration.seconds(15);

/** The subset of the hub's `/api/devices` payload this service reads; decoding drops the rest. */
const HubPeriodJson = Schema.Struct({
  totalTokens: Schema.optional(Schema.NullOr(Schema.Number)),
  costUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  cacheReadTokens: Schema.optional(Schema.NullOr(Schema.Number)),
  cacheWriteTokens: Schema.optional(Schema.NullOr(Schema.Number)),
  outputTokens: Schema.optional(Schema.NullOr(Schema.Number)),
  clients: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Number))),
  clientCosts: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Number))),
});

const HubLimitWindowJson = Schema.Struct({
  kind: Schema.optional(Schema.NullOr(Schema.String)),
  label: Schema.optional(Schema.NullOr(Schema.String)),
  usedPercent: Schema.optional(Schema.NullOr(Schema.Number)),
  remainingPercent: Schema.optional(Schema.NullOr(Schema.Number)),
  resetsAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const HubLimitProviderJson = Schema.Struct({
  provider: Schema.optional(Schema.NullOr(Schema.String)),
  accountLabel: Schema.optional(Schema.NullOr(Schema.String)),
  accountName: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  windows: Schema.optional(Schema.NullOr(Schema.Array(HubLimitWindowJson))),
});

const HubDeviceJson = Schema.Struct({
  deviceId: Schema.String,
  hostname: Schema.optional(Schema.NullOr(Schema.String)),
  platform: Schema.optional(Schema.NullOr(Schema.String)),
  deviceKind: Schema.optional(Schema.NullOr(Schema.String)),
  osName: Schema.optional(Schema.NullOr(Schema.String)),
  agentVersion: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  receivedAt: Schema.optional(Schema.NullOr(Schema.String)),
  periods: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        today: Schema.optional(Schema.NullOr(HubPeriodJson)),
        month: Schema.optional(Schema.NullOr(HubPeriodJson)),
        allTime: Schema.optional(Schema.NullOr(HubPeriodJson)),
      }),
    ),
  ),
  limits: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        providers: Schema.optional(Schema.NullOr(Schema.Array(HubLimitProviderJson))),
      }),
    ),
  ),
});

const HubDevicesResponse = Schema.Struct({
  devices: Schema.optional(Schema.NullOr(Schema.Array(HubDeviceJson))),
});

const decodeDevicesResponse = Schema.decodeUnknownEffect(HubDevicesResponse);

const optionalNumber = (value: number | null | undefined) =>
  value === null || value === undefined ? undefined : value;
const optionalString = (value: string | null | undefined) =>
  value === null || value === undefined || value === "" ? undefined : value;

function toPeriod(
  period: typeof HubPeriodJson.Type | null | undefined,
): TokenHubPeriod | undefined {
  if (period === null || period === undefined) return undefined;
  return {
    totalTokens: optionalNumber(period.totalTokens),
    costUsd: optionalNumber(period.costUsd),
    cacheReadTokens: optionalNumber(period.cacheReadTokens),
    cacheWriteTokens: optionalNumber(period.cacheWriteTokens),
    outputTokens: optionalNumber(period.outputTokens),
    clients: period.clients ?? undefined,
    clientCosts: period.clientCosts ?? undefined,
  };
}

function toLimitWindow(window: typeof HubLimitWindowJson.Type): TokenHubLimitWindow {
  return {
    kind: optionalString(window.kind) ?? "",
    label: optionalString(window.label),
    usedPercent: optionalNumber(window.usedPercent),
    remainingPercent: optionalNumber(window.remainingPercent),
    resetsAt: optionalString(window.resetsAt),
  };
}

function toLimitProvider(
  provider: typeof HubLimitProviderJson.Type,
): TokenHubLimitProvider | undefined {
  const id = optionalString(provider.provider);
  if (id === undefined) return undefined;
  return {
    provider: id,
    accountLabel: optionalString(provider.accountLabel),
    accountName: optionalString(provider.accountName),
    status: optionalString(provider.status),
    windows: provider.windows?.map(toLimitWindow),
  };
}

function toDevice(device: typeof HubDeviceJson.Type): TokenHubDevice | undefined {
  const deviceId = device.deviceId.trim();
  if (deviceId === "") return undefined;
  return {
    deviceId,
    hostname: optionalString(device.hostname),
    platform: optionalString(device.platform),
    deviceKind: optionalString(device.deviceKind),
    osName: optionalString(device.osName),
    agentVersion: optionalString(device.agentVersion),
    updatedAt: optionalString(device.updatedAt),
    receivedAt: optionalString(device.receivedAt),
    today: toPeriod(device.periods?.today),
    month: toPeriod(device.periods?.month),
    allTime: toPeriod(device.periods?.allTime),
    limitsProviders: device.limits?.providers
      ?.map(toLimitProvider)
      .filter((provider) => provider !== undefined),
  };
}

export class TokenHubService extends Context.Service<
  TokenHubService,
  {
    readonly readSnapshot: Effect.Effect<TokenHubSnapshot, TokenHubReadError>;
  }
>()("t3/usage/TokenHubService") {}

/** @public */
export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const settingsService = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const cacheRef = yield* Ref.make<{
    readonly snapshot: TokenHubSnapshot;
    readonly fetchedAtMs: number;
  } | null>(null);

  const fetchSnapshot = Effect.fn("TokenHubService.fetchSnapshot")(function* () {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError(
        () =>
          new TokenHubReadError({
            reason: "requestFailed",
            detail: "Server settings could not be read.",
          }),
      ),
    );
    const config = settings.tokenHub;
    if (config === null || !config.enabled) {
      return yield* new TokenHubReadError({
        reason: "notConfigured",
        detail: "No token hub is paired with this environment.",
      });
    }
    const resolved = yield* resolveSettingsSecrets(secrets, TokenHubConfig, config);
    const secret = settingsSecretLiteral(resolved.secret);

    const url = yield* Effect.try({
      try: () => {
        const base = new URL(config.url);
        if (!base.pathname.endsWith("/")) base.pathname += "/";
        return new URL("api/devices", base).toString();
      },
      catch: () =>
        new TokenHubReadError({ reason: "requestFailed", detail: "The hub URL is not valid." }),
    });

    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader("Authorization", `Bearer ${secret}`),
      HttpClientRequest.setHeader("Accept", "application/json"),
    );
    const response = yield* httpClient.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((res) => res.json),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(
        (error) =>
          new TokenHubReadError({
            reason: "requestFailed",
            detail: `The token hub did not answer: ${String(error)}`,
          }),
      ),
    );
    const decoded = yield* decodeDevicesResponse(response).pipe(
      Effect.mapError(
        () =>
          new TokenHubReadError({
            reason: "invalidResponse",
            detail: "The token hub returned an unexpected payload.",
          }),
      ),
    );

    const now = yield* DateTime.now;
    return {
      fetchedAt: DateTime.formatIso(now),
      hubUrl: config.url,
      devices: (decoded.devices ?? []).map(toDevice).filter((device) => device !== undefined),
    } satisfies TokenHubSnapshot;
  });

  const readSnapshot = Effect.gen(function* () {
    const cached = yield* Ref.get(cacheRef);
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (cached !== null && nowMs - cached.fetchedAtMs < Duration.toMillis(SNAPSHOT_TTL)) {
      return cached.snapshot;
    }
    const snapshot = yield* fetchSnapshot();
    yield* Ref.set(cacheRef, { snapshot, fetchedAtMs: nowMs });
    return snapshot;
  });

  return { readSnapshot } satisfies TokenHubService["Service"];
});

export const layer = Layer.effect(TokenHubService, make).pipe(
  Layer.provide(SecretResolverLayer.layer),
);
