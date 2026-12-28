import {
  type ProviderInstanceConfig,
  ProviderInstanceId,
  USAGE_CONTRACT_VERSION,
  type ServerSettings as ServerSettingsValue,
  type UsageProviderKind,
  type UsageSource,
  type UsagePricing,
  type UsageSummary,
  type UsageSummaryInput,
  type SwarmAgent,
  type SwarmRoute,
  type SwarmSnapshot,
  type SwarmSource,
  UsageReadError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientResponse } from "effect/http";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  SPEEDOMETER_APPROVAL_CHECK_MS,
  speedometerAwaitingApproval,
  tokenMonitorDirectory,
} from "@t3tools/shared/tokenMonitorPluginApproval";
import {
  interpretTokenMonitorForSwarm,
  type TokenMonitorLiveRateMemory,
} from "@t3tools/shared/tokenMonitorSnapshot";
import { formatMalformedUsageWarning } from "@t3tools/shared/usageFormat";
import { readDashboard, readMonitor } from "./readDashboard.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { BUILT_IN_USAGE_DRIVERS, type BuiltInUsageReadersEnv } from "../provider/builtInDrivers.ts";
import type { ProviderDriver } from "@t3tools/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { grokSwarmFormat } from "@t3tools/provider-grok/server/usage";
import {
  totalTokens,
  type ProviderUsageInstance,
  type TranscriptUsageFormat,
  type UsageRecord,
} from "@t3tools/provider-core/server/usage";
import {
  AGENT_SYNC_DAY_FILE,
  AGENT_SYNC_DIRECTORY,
  agentSessions,
  parseAgentSyncLines,
  transcriptRoots,
  type AgentSyncEvent,
} from "./agentSync.ts";
import {
  grokContextRates,
  mergeIdeSwarmAgents,
  readIdeNativeSessionIds,
  readIdeSwarmTurns,
  rememberIdeLevel,
  type IdeLevelSample,
} from "./ideSwarm.ts";
import {
  parseTokenMonitorHistory,
  tokenMonitorCalendarMismatch,
  TOKEN_MONITOR_HISTORY_FILE,
  TOKEN_MONITOR_PROVIDERS,
  type TokenMonitorDay,
} from "./tokenMonitorHistory.ts";
import {
  claudeSubagentDirectory,
  codexRolloutDayFolders,
  isClaudeSubagentTranscript,
  isSwarmSessionLive,
  parseRoutingTail,
  SWARM_SUBAGENT_LIVE_MS,
  SWARM_WINDOW_MS,
  swarmTokenRates,
  workingSwarmSessions,
  type SwarmTokenSample,
} from "./swarm.ts";
import {
  canonicalModelFilter,
  makeDayFormatter,
  resolveModelAliases,
  UsageAggregator,
} from "./usageAggregation.ts";
import { createOverrideRateTable, parseRateTable, type RateTable } from "./usagePricing.ts";
import {
  listTranscriptFiles,
  readDirectoryVolumeId,
  readTranscriptRecords,
  type TranscriptParsePosition,
} from "./usageTranscriptReader.ts";
import {
  decodeScanCache,
  dedupeWithinFile,
  LEGACY_SCAN_CACHE_FILE_NAMES,
  makeScanCacheWriter,
  pruneScanCache,
  SCAN_CACHE_FILE_NAME,
  type CachedFile,
  type ScanCache,
} from "./usageScanCache.ts";

const LITELLM_RATES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const LITELLM_RATES_API_URL =
  "https://api.github.com/repos/BerriAI/litellm/contents/model_prices_and_context_window.json?ref=main";

const RATES_TTL_MS = 24 * 60 * 60 * 1000;

const RATES_REFRESH_FLOOR_MS = 60 * 1000;

// mtime slack includes writes just before local midnight on the window's first day.
const MTIME_SLACK_MS = 36 * 60 * 60 * 1000;
const MAX_HOURLY_WINDOW_MS = 24 * 60 * 60 * 1000;

const CACHE_RETENTION_DAYS = 92;
const MAX_TOKEN_MONITOR_HISTORY_BYTES = 32 * 1024 * 1024;
const STALE_TEMP_DIRECTORY_MS = 60 * 60 * 1000;
// Longer than Agent Sync lists a working session, so a long turn still matches its thread.
const SCREDDY_SESSION_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

const TRANSCRIPT_READ_CONCURRENCY = 4;
const SWARM_SHARED_READ_TTL = "1 second";

const transcriptReaders = BUILT_IN_USAGE_DRIVERS.flatMap((driver) =>
  driver.usage?.kind === "transcripts" ? [{ driver, reader: driver.usage }] : [],
);

const scanReaders = BUILT_IN_USAGE_DRIVERS.flatMap((driver) =>
  driver.usage?.kind === "scan" ? [{ driver, reader: driver.usage }] : [],
);

const transcriptFormats = new Map(
  transcriptReaders.map(({ reader }) => [reader.provider, reader.format] as const),
);

interface TranscriptSource {
  readonly provider: UsageProviderKind;
  readonly format: TranscriptUsageFormat<unknown>;
  readonly dir: string;
  readonly volumeId: string;
  readonly fileName?: string;
  readonly account?: string;
}

const RatesCacheFile = Schema.Struct({
  fetchedAtMs: Schema.Number,
  document: Schema.Unknown,
});
const decodeRatesCache = Schema.decodeUnknownEffect(Schema.fromJsonString(RatesCacheFile));
const encodeRatesCache = Schema.encodeEffect(Schema.fromJsonString(RatesCacheFile));

const ScanCacheJson = Schema.fromJsonString(Schema.Unknown);
const decodeScanCacheFile = Schema.decodeUnknownEffect(ScanCacheJson);
const encodeUsageRecordKey = Schema.encodeSync(ScanCacheJson);
const CachedSource = Schema.Struct({ dir: Schema.String, volumeId: Schema.String });

function isLaterRead(a: CachedFile, b: CachedFile): boolean {
  return a.mtimeMs > b.mtimeMs || (a.mtimeMs === b.mtimeMs && a.size > b.size);
}

const sharedSessionProviders: ReadonlySet<UsageProviderKind> = new Set(
  transcriptReaders.flatMap(({ reader }) =>
    reader.format.sharedSessionsAcrossFiles ? [reader.provider] : [],
  ),
);

// Only shared sessions need cross-file dedupe; per-file occurrence counts make other keys unique.
function sharedSessions(
  files: readonly { readonly records: readonly UsageRecord[] }[],
): ReadonlySet<string> {
  const firstFile = new Map<string, number>();
  const shared = new Set<string>();
  for (const [index, file] of files.entries()) {
    let previous = "";
    for (const { provider, sessionId } of file.records) {
      if (!sharedSessionProviders.has(provider) || sessionId === previous || sessionId.length === 0)
        continue;
      previous = sessionId;
      const first = firstFile.get(sessionId);
      if (first === undefined) firstFile.set(sessionId, index);
      else if (first !== index) shared.add(sessionId);
    }
  }
  return shared;
}
const decodeCachedSources = Schema.decodeUnknownOption(
  Schema.Struct({ sources: Schema.Record(Schema.String, CachedSource) }),
);

export class UsageService extends Context.Service<
  UsageService,
  {
    readonly readSummary: (input: UsageSummaryInput) => Effect.Effect<UsageSummary, UsageReadError>;
    readonly refreshRates: Effect.Effect<UsagePricing>;
    /** Agents working right now outside this IDE's threads, with their live token rates. */
    readonly readSwarm: Effect.Effect<SwarmSnapshot>;
  }
>()("t3/usage/UsageService") {}

export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dashboardHome = yield* HostProcess.HomeDirectory;
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const httpClient = yield* HttpClient.HttpClient;
  const hostEnvironment = yield* HostProcess.Environment;
  const hostname = yield* HostProcess.Hostname;
  const readerContext = yield* Effect.context<BuiltInUsageReadersEnv>();

  const fileCache: ScanCache = new Map();
  // Reads from concurrent windows can still hold the original record after it is corrected.
  const resolvedRecords = new WeakMap<UsageRecord, UsageRecord>();
  const correctedRecord = (record: UsageRecord) => resolvedRecords.get(record) ?? record;
  const correctedBatch = (records: readonly UsageRecord[]) =>
    records.some((record) => resolvedRecords.has(record)) ? records.map(correctedRecord) : records;
  const sourceCache = new Map<string, typeof CachedSource.Type>();
  let cacheDirty = false;
  const isWithinDirectory = (filePath: string, dir: string) => {
    const relative = path.relative(dir, filePath);
    return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  };

  const agentSyncPath = path.join(config.stateDir, AGENT_SYNC_DIRECTORY);
  const agentSyncFiles = new Map<
    string,
    { readonly size: bigint; readonly mtimeMs: number; readonly events: AgentSyncEvent[] }
  >();
  /** Every retained Agent Sync event, or null when its hooks never wrote here. */
  const readAgentSyncEvents = Effect.fn("UsageService.readAgentSyncEvents")(function* () {
    const names = yield* fileSystem.readDirectory(agentSyncPath).pipe(Effect.option);
    if (Option.isNone(names)) return null;
    const dayFiles = names.value.filter((name) => AGENT_SYNC_DAY_FILE.test(name));
    for (const name of agentSyncFiles.keys()) {
      if (!dayFiles.includes(name)) agentSyncFiles.delete(name);
    }
    const events: AgentSyncEvent[] = [];
    for (const name of dayFiles) {
      const filePath = path.join(agentSyncPath, name);
      const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      const mtimeMs = Option.match(info.value.mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      });
      let cached = agentSyncFiles.get(name);
      if (cached?.size !== info.value.size || cached.mtimeMs !== mtimeMs) {
        const text = yield* fileSystem.readFileString(filePath).pipe(Effect.option);
        if (Option.isNone(text)) continue;
        cached = { size: info.value.size, mtimeMs, events: parseAgentSyncLines(text.value) };
        agentSyncFiles.set(name, cached);
      }
      events.push(...cached.events);
    }
    return events;
  });

  const tokenMonitorDir = tokenMonitorDirectory({
    platform: yield* HostProcess.Platform,
    homeDirectory: yield* HostProcess.HomeDirectory,
    env: hostEnvironment,
  });
  let tokenMonitorHistory: {
    readonly key: string;
    readonly days: TokenMonitorDay[];
    readonly calendarMismatch: string | null;
  } | null = null;
  /** Token Monitor's days in this zone, parsed again only when its file changes. */
  const readTokenMonitorDays = Effect.fn("UsageService.readTokenMonitorDays")(function* (
    timeZone: string,
  ) {
    const filePath = path.join(tokenMonitorDir, TOKEN_MONITOR_HISTORY_FILE);
    const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
    if (Option.isNone(info) || info.value.size > MAX_TOKEN_MONITOR_HISTORY_BYTES)
      return { days: [], calendarMismatch: null };
    const mtimeMs = Option.getOrUndefined(info.value.mtime)?.getTime() ?? 0;
    const key = `${timeZone}:${info.value.size}:${mtimeMs}`;
    if (tokenMonitorHistory?.key !== key) {
      const text = yield* fileSystem.readFileString(filePath).pipe(Effect.option);
      if (Option.isNone(text)) return { days: [], calendarMismatch: null };
      tokenMonitorHistory = {
        key,
        days: parseTokenMonitorHistory(text.value, timeZone),
        calendarMismatch: tokenMonitorCalendarMismatch(text.value, timeZone),
      };
    }
    return tokenMonitorHistory;
  });

  const ratesCachePath = path.join(config.stateDir, "usage-model-rates.json");
  const scanCachePath = path.join(config.stateDir, SCAN_CACHE_FILE_NAME);
  const writeCacheFile = (filePath: string, contents: string | Iterable<string>) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  const hostIdPath = path.join(config.baseDir, "usage-host-id");
  const explicitHostId = hostEnvironment["T3CODE_HOST_ID"]?.trim();
  const hostId =
    explicitHostId ||
    (yield* fileSystem.readFileString(hostIdPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              yield* fileSystem.makeDirectory(config.baseDir, { recursive: true });
              const tempDirectory = yield* fileSystem.makeTempDirectoryScoped({
                directory: config.baseDir,
                prefix: "usage-host-id.",
              });
              const tempFile = path.join(tempDirectory, "identity");
              yield* fileSystem.writeFileString(tempFile, `${hostname}\n`);
              // Publish complete contents without replacing another initializer's identity.
              yield* fileSystem.link(tempFile, hostIdPath).pipe(
                Effect.catchIf(
                  (error) => error.reason._tag === "AlreadyExists",
                  () => Effect.void,
                ),
              );
              return yield* fileSystem.readFileString(hostIdPath);
            }),
          ),
      ),
      Effect.map((value) => value.trim() || hostname),
      Effect.orElseSucceed(() => hostname),
    ));
  let rates: RateTable = new Map();
  let ratesFetchedAtMs: number | null = null;
  let ratesLastFailedAtMs: number | null = null;
  let ratesStatus: UsagePricing["status"] = "unavailable";
  const ratesLock = yield* Semaphore.make(1);

  const pricing = (): UsagePricing => ({
    status: ratesStatus,
    source: LITELLM_RATES_URL,
    fetchedAt:
      ratesFetchedAtMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(ratesFetchedAtMs)),
    knownModels: rates.size,
  });

  const fetchRates = (url: string, accept = "application/json") =>
    httpClient.get(url, { headers: { accept } }).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.map((document) => {
        const parsed = parseRateTable(document);
        return parsed.size > 0 ? { document, parsed } : null;
      }),
      Effect.timeout(10_000),
      Effect.catchCause(() => Effect.succeed(null)),
    );

  const loadRates = Effect.fn("UsageService.loadRates")(function* (force: boolean) {
    const now = yield* Clock.currentTimeMillis;
    const maxAgeMs = force ? RATES_REFRESH_FLOOR_MS : RATES_TTL_MS;
    if (ratesFetchedAtMs !== null && now - ratesFetchedAtMs < maxAgeMs) return;

    if (ratesFetchedAtMs === null) {
      const fromDisk = yield* fileSystem.readFileString(ratesCachePath).pipe(
        Effect.flatMap((raw) => decodeRatesCache(raw)),
        Effect.catchCause(() => Effect.succeed(null)),
      );
      if (fromDisk !== null) {
        const parsed = parseRateTable(fromDisk.document);
        if (parsed.size > 0) {
          rates = parsed;
          ratesFetchedAtMs = fromDisk.fetchedAtMs;
          ratesStatus = "cached";
          if (now - fromDisk.fetchedAtMs < maxAgeMs) return;
        }
      }
    }

    if (ratesLastFailedAtMs !== null && now - ratesLastFailedAtMs < RATES_REFRESH_FLOOR_MS) return;

    let fetched = yield* fetchRates(LITELLM_RATES_URL);
    if (fetched === null) {
      fetched = yield* fetchRates(LITELLM_RATES_API_URL, "application/vnd.github.raw+json");
    }
    if (fetched === null) {
      ratesLastFailedAtMs = yield* Clock.currentTimeMillis;
      if (rates.size > 0) ratesStatus = "cached";
      return;
    }

    rates = fetched.parsed;
    ratesFetchedAtMs = now;
    ratesLastFailedAtMs = null;
    ratesStatus = "fresh";

    yield* encodeRatesCache({ fetchedAtMs: now, document: fetched.document }).pipe(
      Effect.flatMap((contents) => writeCacheFile(ratesCachePath, contents)),
      Effect.ignoreCause,
    );
  });

  const ensureRates = (force: boolean) => ratesLock.withPermit(loadRates(force));

  const refreshRates = ensureRates(true).pipe(
    Effect.map(pricing),
    Effect.withSpan("UsageService.refreshRates"),
  );

  const readSettings = settingsService.getSettings.pipe(
    Effect.catchCause(
      (cause) =>
        new UsageReadError({
          reason: "scanFailed",
          detail: "Server settings could not be read.",
          cause: Cause.squash(cause),
        }),
    ),
  );

  const usageInstances = Effect.fn("UsageService.usageInstances")(function* <Config>(
    driver: ProviderDriver<Config, unknown, unknown>,
    settings: ServerSettingsValue,
  ) {
    const entries: Array<
      readonly [ProviderInstanceId, Pick<ProviderInstanceConfig, "config" | "environment">, boolean]
    > = Object.entries(settings.providerInstances)
      .filter(([, instance]) => instance.driver === driver.driverKind)
      .map(([id, instance]) => [ProviderInstanceId.make(id), instance, true] as const);
    if (!Object.hasOwn(settings.providerInstances, driver.driverKind)) {
      entries.push([ProviderInstanceId.make(driver.driverKind), {}, false]);
    }
    const decodeConfig = Schema.decodeUnknownOption(driver.configSchema);
    return yield* Effect.forEach(
      entries,
      Effect.fnUntraced(function* ([instanceId, instance, configured]) {
        const instanceConfig: ProviderUsageInstance<Config> = {
          instanceId,
          config: Option.getOrUndefined(decodeConfig(instance.config ?? {})),
          environment: yield* mergeProviderInstanceEnvironment(
            instance.environment,
            hostEnvironment,
          ),
          configured,
        };
        return instanceConfig;
      }),
    );
  });

  const resolveTranscriptDirs = Effect.fn("UsageService.resolveTranscriptDirs")(function* (
    settings: ServerSettingsValue,
    retentionCutoffMs: number,
    agentSyncEvents: readonly AgentSyncEvent[],
  ) {
    const dirs: Array<TranscriptSource> = [];
    const seen = new Set<string>();
    const accountLabels = new Map<string, string>();
    const homeDirectory = yield* HostProcess.HomeDirectory;
    for (const { driver, reader } of transcriptReaders) {
      const { provider, format, accountFolder } = reader;
      const directories: Array<{ dir: string; fileName?: string; account?: string }> =
        (yield* Effect.forEach(yield* usageInstances(driver, settings), (instance) =>
          reader.directories(instance),
        )).flat();
      // A turned-off account's folder stays out of the totals, even one read by default.
      const excluded = new Set<string>();
      for (const account of Object.values(settings.usageAccounts)) {
        if (account.provider !== provider || accountFolder === undefined) continue;
        const dir = path.resolve(
          expandHomePath(account.homePath, homeDirectory),
          accountFolder.dir,
        );
        if (!account.enabled) {
          excluded.add(yield* fileSystem.realPath(dir).pipe(Effect.orElseSucceed(() => dir)));
          continue;
        }
        directories.push({
          dir,
          ...(accountFolder.fileName === undefined ? {} : { fileName: accountFolder.fileName }),
          account: account.label,
        });
      }
      // Agent Sync names the folders of profiles no instance or account points at.
      if (accountFolder !== undefined) {
        for (const dir of transcriptRoots(agentSyncEvents, provider, accountFolder.dir, path.sep)) {
          directories.push({
            dir,
            ...(accountFolder.fileName === undefined ? {} : { fileName: accountFolder.fileName }),
          });
        }
      }
      for (const { dir: directory, fileName, account } of directories) {
        if (excluded.has(directory)) continue;
        const sourceKey = provider + "\0" + directory;
        const previous = sourceCache.get(sourceKey);
        const dir = yield* fileSystem
          .realPath(directory)
          .pipe(Effect.orElseSucceed(() => previous?.dir ?? directory));
        const currentVolumeId = yield* Effect.promise(() => readDirectoryVolumeId(dir));
        const hasRetainedHistory = fileCache
          .entries()
          .some(
            ([filePath, entry]) =>
              entry.provider === provider &&
              entry.mtimeMs >= retentionCutoffMs &&
              (entry.records.length + entry.tailRecords.length > 0 || entry.malformedRecords > 0) &&
              isWithinDirectory(filePath, dir),
          );
        const volumeId =
          previous?.dir === dir && (hasRetainedHistory || !currentVolumeId)
            ? previous.volumeId || currentVolumeId
            : currentVolumeId;
        if (previous?.dir !== dir || previous.volumeId !== volumeId) {
          sourceCache.set(sourceKey, { dir, volumeId });
          cacheDirty = true;
        }
        if (excluded.has(dir)) continue;
        const key = `${provider}\0${dir}`;
        if (account !== undefined && !accountLabels.has(key)) accountLabels.set(key, account);
        if (seen.has(key)) continue;
        seen.add(key);
        dirs.push({
          provider,
          format,
          dir,
          volumeId,
          ...(fileName === undefined ? {} : { fileName }),
        });
      }
    }
    // A folder an instance already reads keeps its first scan; adding it as an account only names it.
    return dirs.map((source) => {
      const account = accountLabels.get(`${source.provider}\0${source.dir}`);
      return account === undefined ? source : { ...source, account };
    });
  });

  // Share first loads so concurrent readers cannot scan against a still-empty cache.
  const ensureScanCacheLoaded = yield* Effect.cached(
    Effect.gen(function* () {
      const readDocument = (filePath: string) =>
        fileSystem.readFileString(filePath).pipe(
          Effect.flatMap((raw) => decodeScanCacheFile(raw)),
          Effect.catchCause(() => Effect.succeed(null)),
        );
      let document = yield* readDocument(scanCachePath);
      for (const fileName of LEGACY_SCAN_CACHE_FILE_NAMES) {
        if (document !== null) break;
        document = yield* readDocument(path.join(config.stateDir, fileName));
        cacheDirty = document !== null;
      }
      if (document === null) return;
      for (const [path, entry] of decodeScanCache(document, transcriptFormats)) {
        fileCache.set(path, entry);
      }
      const sources = decodeCachedSources(document);
      if (Option.isSome(sources)) {
        for (const [key, source] of Object.entries(sources.value.sources))
          sourceCache.set(key, source);
      }
    }),
  );

  const writeScanCache = makeScanCacheWriter();
  // Serialize writes so concurrently finished window scans cannot overwrite newer snapshots.
  const persistLock = yield* Semaphore.make(1);

  // The saved cache supersedes older versions. Temp folders an aborted write left behind are
  // removed once idle for an hour, so a write in progress from another server survives.
  let supersededFilesRemoved = false;
  const removeSupersededCacheFiles = Effect.gen(function* () {
    for (const fileName of LEGACY_SCAN_CACHE_FILE_NAMES) {
      yield* fileSystem.remove(path.join(config.stateDir, fileName)).pipe(Effect.ignore);
    }
    const tempPrefixes = [SCAN_CACHE_FILE_NAME, ...LEGACY_SCAN_CACHE_FILE_NAMES].map(
      (fileName) => `${fileName}.`,
    );
    const staleBeforeMs = (yield* Clock.currentTimeMillis) - STALE_TEMP_DIRECTORY_MS;
    for (const name of yield* fileSystem.readDirectory(config.stateDir)) {
      if (!tempPrefixes.some((prefix) => name.startsWith(prefix))) continue;
      const tempPath = path.join(config.stateDir, name);
      yield* fileSystem.stat(tempPath).pipe(
        Effect.flatMap((info) => {
          const mtimeMs = Option.getOrUndefined(info.mtime)?.getTime();
          return info.type === "Directory" && mtimeMs !== undefined && mtimeMs <= staleBeforeMs
            ? fileSystem.remove(tempPath, { recursive: true })
            : Effect.void;
        }),
        Effect.ignore,
      );
    }
  }).pipe(Effect.ignore);

  // Clear dirty before encoding to retain concurrent changes; restore it on failure for retry.
  const persistCaches = Effect.gen(function* () {
    if (cacheDirty) {
      cacheDirty = false;
      yield* Effect.sync(() =>
        writeScanCache(fileCache, { sources: Object.fromEntries(sourceCache) }),
      ).pipe(
        Effect.flatMap((contents) => writeCacheFile(scanCachePath, contents)),
        Effect.andThen(
          Effect.suspend(() => {
            if (supersededFilesRemoved) return Effect.void;
            supersededFilesRemoved = true;
            return removeSupersededCacheFiles;
          }),
        ),
        Effect.catchCause(() =>
          Effect.sync(() => {
            cacheDirty = true;
          }),
        ),
      );
    }
  }).pipe(persistLock.withPermit, Effect.withSpan("UsageService.persistCaches"));

  const pendingPersists = new Set<Fiber.Fiber<void>>();
  const schedulePersist = Effect.forkDetach(persistCaches).pipe(
    Effect.map((fiber) => {
      pendingPersists.add(fiber);
      fiber.addObserver(() => pendingPersists.delete(fiber));
    }),
  );
  const awaitPersisted = Effect.suspend(() => Fiber.awaitAll([...pendingPersists])).pipe(
    Effect.asVoid,
  );
  yield* Effect.addFinalizer(() => awaitPersisted);

  /**
   * Reads run concurrently, and the caller stores updates in walk order rather
   * than completion order: saved records of deleted transcripts aggregate in
   * cache order, where the first copy of a duplicate wins. Untraced: a scan
   * reads thousands of files, so scanTranscriptDir records the counts instead.
   */
  const readFileRecords = Effect.fnUntraced(function* (
    filePath: string,
    size: number,
    mtimeMs: number,
    provider: UsageProviderKind,
    format: TranscriptUsageFormat<unknown>,
  ): Effect.fn.Return<{
    readonly records: readonly UsageRecord[];
    readonly malformedRecords: number;
    readonly failed?: true;
    readonly update?: { readonly entry: CachedFile; readonly replaces: CachedFile | undefined };
  }> {
    const cached = fileCache.get(filePath);
    // Provider is part of the identity: if both providers were ever pointed
    // at one directory, a hit parsed by the other parser must not be reused.
    if (
      cached &&
      cached.size === size &&
      cached.mtimeMs === mtimeMs &&
      cached.provider === provider
    ) {
      return {
        records:
          cached.tailRecords.length === 0
            ? cached.records
            : [...cached.records, ...cached.tailRecords],
        malformedRecords: cached.malformedRecords,
      };
    }

    // Only a strictly grown file may resume. Same size with a new mtime, or
    // a shrunken file, means rewritten content; re-parse it whole.
    const resumeFrom =
      cached !== undefined && cached.provider === provider && size > cached.size
        ? cached.position
        : undefined;

    const parsed = yield* Effect.promise(() => readTranscriptRecords(filePath, format, resumeFrom));
    // A read failure is not an empty transcript: caching it under this
    // (size, mtime) would silently drop the file's usage until it changes.
    if (parsed === null)
      return {
        records: cached?.provider === provider ? [...cached.records, ...cached.tailRecords] : [],
        malformedRecords: cached?.provider === provider ? cached.malformedRecords : 0,
        failed: true,
      };

    if (parsed.resumed && cached !== undefined && cached.tailRecords.length > 0) {
      // Completing a tentative line reparses it. Reuse its saved correction only when the
      // same usage is emitted again, without putting inferred tiers in the parser state.
      const reparsed = [...parsed.records, ...parsed.tailRecords];
      const identity = (record: UsageRecord) =>
        encodeUsageRecordKey([
          record.provider,
          record.sessionId,
          record.timestampMs,
          record.model,
          record.rateModel,
          record.totals,
          record.reportedCostUsd,
          record.dedupeKey,
        ]);
      for (const [index, previous] of cached.tailRecords.entries()) {
        const record = reparsed[index];
        const corrected = correctedRecord(previous);
        if (
          record?.unresolvedServiceTierTurnId !== undefined &&
          corrected.unresolvedServiceTierTurnId === undefined &&
          identity(record) === identity(corrected)
        ) {
          resolvedRecords.set(record, corrected);
        }
      }
    }
    const base = parsed.resumed && cached !== undefined ? cached.records : [];
    const seen = new Set<string>();
    const records = dedupeWithinFile([...base, ...parsed.records], seen);
    const tailRecords = dedupeWithinFile(parsed.tailRecords, seen);

    return {
      records: tailRecords.length === 0 ? records : [...records, ...tailRecords],
      malformedRecords: parsed.malformedRecords,
      update: {
        entry: {
          size,
          mtimeMs,
          provider,
          records,
          tailRecords,
          malformedRecords: parsed.malformedRecords,
          position: parsed.position,
        },
        replaces: cached,
      },
    };
  });

  interface ScannedDir {
    readonly provider: UsageProviderKind;
    readonly dir: string;
    readonly volumeId: string;
    readonly hostId?: string;
    readonly status?: UsageSource["status"];
    readonly message?: string;
    readonly files:
      | readonly {
          readonly path: string;
          readonly records: readonly UsageRecord[];
          readonly malformedRecords: number;
        }[]
      | null;
    readonly refreshing?: true;
    readonly account?: string;
  }

  const scanTranscriptDir = Effect.fn("UsageService.scanTranscriptDir")(function* (
    source: TranscriptSource,
    windowStartMs: number,
  ) {
    const { provider, format, dir, volumeId, fileName } = source;
    const exists = yield* fileSystem
      .exists(dir)
      .pipe(Effect.catchCause(() => Effect.succeed(false)));
    if (!exists) return { provider, dir, volumeId, files: null } satisfies ScannedDir;
    const { files, failedPaths } = yield* Effect.promise(() =>
      listTranscriptFiles(dir, windowStartMs, fileName === undefined ? undefined : { fileName }),
    );
    const read = yield* Effect.forEach(
      files,
      (file) =>
        readFileRecords(file.path, file.size, file.mtimeMs, provider, format).pipe(
          Effect.map((result) => ({ path: file.path, ...result })),
        ),
      { concurrency: TRANSCRIPT_READ_CONCURRENCY },
    );
    const parsedFiles = read.map(({ path, records, malformedRecords, update }) => {
      if (update === undefined) return { path, records, malformedRecords };
      // A scan of another window may have cached its own read of this file
      // meanwhile. Then keep whichever read saw the later file, so a slower
      // scan never replaces newer usage with older.
      const current = fileCache.get(path);
      if (
        current === update.replaces ||
        current === undefined ||
        isLaterRead(update.entry, current)
      ) {
        fileCache.set(path, {
          ...update.entry,
          records: correctedBatch(update.entry.records),
          tailRecords: correctedBatch(update.entry.tailRecords),
        });
        cacheDirty = true;
      }
      return { path, records, malformedRecords };
    });
    const unread = failedPaths + read.filter((file) => file.failed).length;
    yield* Effect.annotateCurrentSpan({
      "usage.files": files.length,
      "usage.files_parsed": read.filter((file) => file.update !== undefined).length,
    });
    return {
      provider,
      dir,
      volumeId,
      files: parsedFiles,
      ...(unread > 0
        ? {
            status: "partial",
            message: `${unread} transcript path(s) could not be read; usage may be incomplete.`,
          }
        : {}),
    } satisfies ScannedDir;
  });

  const collectDirs = Effect.fn("UsageService.collectDirs")(function* (
    windowStartMs: number,
    settings: ServerSettingsValue,
    retentionCutoffMs: number,
    awaitRefresh: boolean,
    agentSyncEvents: readonly AgentSyncEvent[],
  ) {
    const dirs = yield* resolveTranscriptDirs(settings, retentionCutoffMs, agentSyncEvents).pipe(
      Effect.provideContext(readerContext),
    );

    const scans = Effect.forEach(
      scanReaders,
      ({ driver, reader }) =>
        usageInstances(driver, settings).pipe(
          Effect.flatMap((instances) =>
            reader.scan({ instances, settings, windowStartMs, retentionCutoffMs, awaitRefresh }),
          ),
          Effect.flatMap((sources) =>
            Effect.forEach(sources, ({ volumeId, ...source }) =>
              Effect.map(
                volumeId === undefined
                  ? Effect.promise(() => readDirectoryVolumeId(source.dir))
                  : Effect.succeed(volumeId),
                (resolved): ScannedDir => ({
                  ...source,
                  files: source.files?.map((file) => ({ ...file, malformedRecords: 0 })) ?? null,
                  provider: reader.provider,
                  volumeId: resolved,
                }),
              ),
            ),
          ),
          Effect.provideContext(readerContext),
        ),
      { concurrency: "unbounded" },
    );

    // Scan independent sources together, directories sequentially to bound open files; preserve order for first-copy dedupe.
    const [transcripts, scanDirs] = yield* Effect.all(
      [
        Effect.forEach(dirs, (dir) =>
          scanTranscriptDir(dir, windowStartMs).pipe(
            Effect.map((scanned): ScannedDir =>
              dir.account === undefined ? scanned : { ...scanned, account: dir.account },
            ),
          ),
        ),
        scans,
      ],
      { concurrency: "unbounded" },
    );
    const scanned: readonly ScannedDir[] = [...transcripts, ...scanDirs.flat()];
    return scanned;
  });

  const scanSummary = Effect.fn("UsageService.scanSummary")(function* (
    input: UsageSummaryInput,
    settings: ServerSettingsValue,
  ) {
    if (input.sinceDay > input.untilDay) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: `sinceDay '${input.sinceDay}' is after untilDay '${input.untilDay}'`,
      });
    }

    let hourlyWindow: { readonly sinceTimeMs: number; readonly untilTimeMs: number } | null = null;
    if (input.resolution === "hour") {
      const sinceTime =
        input.sinceTime === undefined ? Option.none() : DateTime.make(input.sinceTime);
      const untilTime =
        input.untilTime === undefined ? Option.none() : DateTime.make(input.untilTime);
      if (Option.isNone(sinceTime) || Option.isNone(untilTime)) {
        return yield* new UsageReadError({
          reason: "invalidWindow",
          detail: "Hourly usage requires valid sinceTime and untilTime instants",
        });
      }
      const sinceTimeMs = DateTime.toEpochMillis(sinceTime.value);
      const untilTimeMs = DateTime.toEpochMillis(untilTime.value);
      const durationMs = untilTimeMs - sinceTimeMs;
      if (durationMs <= 0 || durationMs > MAX_HOURLY_WINDOW_MS) {
        return yield* new UsageReadError({
          reason: "invalidWindow",
          detail: "Hourly usage window must be greater than zero and at most 24 hours",
        });
      }
      hourlyWindow = { sinceTimeMs, untilTimeMs };
    }

    const startedAtMs = yield* Clock.currentTimeMillis;
    yield* ensureScanCacheLoaded;

    const windowStart = DateTime.make(`${input.sinceDay}T00:00:00Z`);
    if (Option.isNone(windowStart)) {
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: `sinceDay '${input.sinceDay}' is not a valid date`,
      });
    }
    const windowStartMs =
      (hourlyWindow?.sinceTimeMs ?? DateTime.toEpochMillis(windowStart.value)) - MTIME_SLACK_MS;

    const retentionCutoffMs = startedAtMs - CACHE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

    const agentSyncEvents = yield* readAgentSyncEvents();
    const [, scannedDirs] = yield* Effect.all(
      [
        ensureRates(false),
        collectDirs(
          windowStartMs,
          settings,
          retentionCutoffMs,
          input.awaitRefresh === true,
          agentSyncEvents ?? [],
        ),
      ],
      { concurrency: 2 },
    );

    const aggregator = new UsageAggregator({
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      resolution: input.resolution ?? "day",
      ...hourlyWindow,
      rates,
      priceOverrides: createOverrideRateTable(settings.usagePriceOverrides),
      modelAliases: resolveModelAliases(settings.usageModelAliases),
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
    });

    const sources: UsageSource[] = [];

    // Deleted transcripts' saved usage still aggregates and deduplicates normally.
    const retainedSinceMs = Math.max(windowStartMs, retentionCutoffMs);
    const filesByDir = scannedDirs.map(({ provider, dir, files }) => {
      const retainedFiles = [...(files ?? [])];
      const livePaths = new Set(retainedFiles.map((file) => file.path));
      for (const [filePath, entry] of fileCache) {
        if (
          entry.provider !== provider ||
          entry.mtimeMs < retainedSinceMs ||
          livePaths.has(filePath) ||
          !isWithinDirectory(filePath, dir)
        )
          continue;
        retainedFiles.push({
          path: filePath,
          records: [...entry.records, ...entry.tailRecords],
          malformedRecords: entry.malformedRecords,
        });
      }
      return retainedFiles;
    });
    const windowEndMs =
      hourlyWindow?.untilTimeMs ??
      Date.parse(`${input.untilDay}T00:00:00Z`) + 86400000 + MTIME_SLACK_MS;
    let resolvedAny = false;
    for (const { reader } of transcriptReaders) {
      if (reader.resolveServiceTiers === undefined) continue;
      const pending = new Set<UsageRecord>();
      for (const [index, files] of filesByDir.entries()) {
        if (scannedDirs[index]?.provider !== reader.provider) continue;
        for (const file of files) {
          for (const raw of file.records) {
            const record = correctedRecord(raw);
            if (
              record.provider === reader.provider &&
              record.unresolvedServiceTierTurnId !== undefined &&
              record.timestampMs >= windowStartMs &&
              record.timestampMs < windowEndMs
            ) {
              pending.add(record);
            }
          }
        }
      }
      if (pending.size === 0) continue;
      const resolved = yield* reader
        .resolveServiceTiers([...pending])
        .pipe(Effect.provideContext(readerContext));
      for (const [record, speed] of resolved) {
        const { unresolvedServiceTierTurnId: _turnId, ...rest } = record;
        resolvedRecords.set(record, { ...rest, speed });
        resolvedAny = true;
      }
    }
    if (resolvedAny) {
      for (const [filePath, entry] of fileCache) {
        const records = correctedBatch(entry.records);
        const tailRecords = correctedBatch(entry.tailRecords);
        if (records === entry.records && tailRecords === entry.tailRecords) continue;
        // Update the current entry by identity; a slow resolver cannot restore an older file.
        fileCache.set(filePath, { ...entry, records, tailRecords });
        cacheDirty = true;
      }
    }
    const crossFileSessions = sharedSessions(filesByDir.flat());

    const toDay = makeDayFormatter(input.timeZone);
    const ownDays = new Map<string, number>();
    const coverageSeen = new Set<string>();
    for (const [
      index,
      {
        provider,
        dir,
        volumeId,
        files,
        status,
        message,
        refreshing,
        account,
        hostId: sourceHostId,
      },
    ] of scannedDirs.entries()) {
      let scannedFiles = 0;
      let skippedFiles = 0;
      let malformedRecords = 0;
      // Distinct per directory. Buckets carry per-cell session counts, but a
      // session spans days and models, so clients total this figure instead.
      const sessionIds = new Set<string>();

      for (const file of filesByDir[index] ?? []) {
        malformedRecords += file.malformedRecords;
        if (file.records.length === 0) {
          skippedFiles += 1;
          continue;
        }
        scannedFiles += 1;
        const eventOccurrences = new Map<string, number>();
        for (const rawRecord of file.records) {
          const record = correctedRecord(rawRecord);
          let usageRecord = record;
          if (
            sharedSessionProviders.has(record.provider) &&
            crossFileSessions.has(record.sessionId)
          ) {
            // Dedupe moved copies but retain repeated equal events within a file, including second-precision timestamps.
            const key = encodeUsageRecordKey([
              record.provider,
              record.sessionId,
              record.timestampMs,
              record.model,
              record.totals,
            ]);
            const occurrence = (eventOccurrences.get(key) ?? 0) + 1;
            eventOccurrences.set(key, occurrence);
            usageRecord = { ...record, dedupeKey: key + ":" + occurrence };
          }
          // Coverage is independent of the dashboard's model filter, but not of deduplication.
          if (
            hourlyWindow === null &&
            TOKEN_MONITOR_PROVIDERS.some((kind) => kind === record.provider) &&
            (usageRecord.dedupeKey === null || !coverageSeen.has(usageRecord.dedupeKey))
          ) {
            if (usageRecord.dedupeKey !== null) coverageSeen.add(usageRecord.dedupeKey);
            const key = `${record.provider}:${toDay(record.timestampMs)}`;
            ownDays.set(key, (ownDays.get(key) ?? 0) + totalTokens(record.totals));
          }
          if (aggregator.add(usageRecord, dir) && record.sessionId.length > 0) {
            sessionIds.add(record.sessionId);
          }
        }
      }

      const sourceMessage =
        message ?? (files === null ? "No transcript directory on this environment." : null);
      sources.push({
        fingerprint: { hostId: sourceHostId ?? hostId, provider, resolvedHomePath: dir, volumeId },
        status:
          files === null && scannedFiles === 0
            ? "missing"
            : malformedRecords > 0
              ? status === undefined || status === "ok"
                ? "partial"
                : status
              : (status ?? "ok"),
        scannedFiles,
        skippedFiles,
        malformedRecords,
        distinctSessions: sessionIds.size,
        message:
          malformedRecords > 0
            ? [sourceMessage, formatMalformedUsageWarning(malformedRecords)]
                .filter(Boolean)
                .join(" ")
            : sourceMessage,
        ...(account === undefined ? {} : { account }),
        ...(refreshing ? { refreshing } : {}),
      });
    }

    if (hourlyWindow === null) {
      const filled = new Set<UsageProviderKind>();
      const overlap = new Map<
        UsageProviderKind,
        { days: number; native: number; monitor: number }
      >();
      const history = yield* readTokenMonitorDays(input.timeZone);
      for (const { provider, day, records } of history.days) {
        if (day < input.sinceDay || day > input.untilDay || records.length === 0) continue;
        const native = ownDays.get(`${provider}:${day}`);
        if (native !== undefined) {
          const counts = overlap.get(provider) ?? { days: 0, native: 0, monitor: 0 };
          counts.days += 1;
          counts.native += native;
          counts.monitor += records.reduce((sum, record) => sum + totalTokens(record.totals), 0);
          overlap.set(provider, counts);
          continue;
        }
        for (const record of records) {
          if (aggregator.add(record, tokenMonitorDir)) filled.add(provider);
        }
      }
      for (const provider of TOKEN_MONITOR_PROVIDERS) {
        const counts = overlap.get(provider);
        if (!filled.has(provider) && counts === undefined && history.calendarMismatch === null)
          continue;
        const message =
          history.calendarMismatch !== null
            ? `Token Monitor ${provider} history is in time zone ${history.calendarMismatch}; it cannot be converted to ${input.timeZone} without request timestamps. Totals may be incomplete.`
            : counts === undefined
              ? "Daily totals from Token Monitor, for days Screddy could not read itself."
              : `Token Monitor ${provider} coverage overlap on ${counts.days} day(s): Screddy observed ${counts.native} tokens; Token Monitor observed ${counts.monitor} tokens. The overlapping archive total is not added without request identities. Combined totals may be incomplete.`;
        sources.push({
          fingerprint: { hostId, provider, resolvedHomePath: tokenMonitorDir, volumeId: "" },
          status: counts !== undefined || history.calendarMismatch !== null ? "partial" : "ok",
          scannedFiles: 1,
          skippedFiles: 0,
          malformedRecords: 0,
          distinctSessions: 0,
          message,
          account: "Token Monitor",
        });
      }
    }

    const pruned = pruneScanCache(fileCache, retentionCutoffMs);
    if (pruned > 0) cacheDirty = true;

    const aggregated = aggregator.finish();
    const readAt = yield* DateTime.now;
    const finishedAtMs = yield* Clock.currentTimeMillis;

    return {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: DateTime.formatIso(readAt),
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      buckets: aggregated.buckets,
      sources,
      pricing: pricing(),
      scanDurationMs: Math.max(0, finishedAtMs - startedAtMs),
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
      ...(agentSyncEvents === null
        ? {}
        : {
            agentSessions: agentSessions(
              agentSyncEvents,
              finishedAtMs,
              readIdeNativeSessionIds(
                config.dbPath,
                DateTime.formatIso(DateTime.makeUnsafe(finishedAtMs - SCREDDY_SESSION_LOOKBACK_MS)),
              ),
            ),
          }),
    } satisfies UsageSummary;
  });

  const inflightScans = new Map<string, Deferred.Deferred<UsageSummary, UsageReadError>>();

  const scanKey = (input: UsageSummaryInput, settings: ServerSettingsValue): string =>
    JSON.stringify([
      input.timeZone,
      input.sinceDay,
      input.untilDay,
      input.resolution ?? "day",
      input.sinceTime ?? null,
      input.untilTime ?? null,
      settings,
      input.awaitRefresh === true,
      input.modelFilter ?? null,
    ]);

  const readSummary = Effect.fn("UsageService.readSummary")(function* (
    requested: UsageSummaryInput,
  ) {
    if (requested.dashboardOnly) {
      const monitor = yield* readMonitor(dashboardHome, fileSystem, path);
      return {
        contractVersion: USAGE_CONTRACT_VERSION,
        readAt: DateTime.formatIso(yield* DateTime.now),
        timeZone: requested.timeZone,
        sinceDay: requested.sinceDay,
        untilDay: requested.untilDay,
        buckets: [],
        sources: [],
        pricing: pricing(),
        scanDurationMs: 0,
        dashboard: yield* readDashboard(dashboardHome, fileSystem, path),
        ...(monitor ? { monitor } : {}),
      } satisfies UsageSummary;
    }
    const { modelFilter: requestedFilter, ...unfiltered } = requested;
    const modelFilter = canonicalModelFilter(requestedFilter);
    const input = modelFilter === undefined ? unfiltered : { ...unfiltered, modelFilter };
    const settings = yield* readSettings;
    const key = scanKey(input, settings);
    const deferred = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const existing = inflightScans.get(key);
        if (existing !== undefined) return existing;

        // Register and fork atomically so cancellation cannot leave a Deferred without a scan.
        const created = Deferred.makeUnsafe<UsageSummary, UsageReadError>();
        inflightScans.set(key, created);
        // Detach so caller departure cannot cancel shared scans; finished scans warm the cache.
        // Register writes before releasing waiters, but start writing after delivering their summary.
        yield* scanSummary(input, settings).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => inflightScans.delete(key)).pipe(
              Effect.andThen(Exit.isSuccess(exit) ? schedulePersist : Effect.void),
              Effect.andThen(Deferred.done(created, exit)),
            ),
          ),
          Effect.forkDetach,
        );
        return created;
      }),
    );
    return yield* Deferred.await(deferred);
  });

  // Live agent swarm: Agent Sync sessions mid-turn, their Claude subagents, and the routing log.
  interface SwarmFile {
    readonly size: bigint;
    readonly mtimeMs: number;
    readonly position: TranscriptParsePosition;
    readonly samples: SwarmTokenSample[];
    readonly seen: Set<string>;
  }
  const MAX_SWARM_SAMPLES = 20_000;
  const MAX_SWARM_SESSIONS = 40;
  const ROUTING_TAIL_BYTES = 64 * 1024;
  const swarmFiles = new Map<string, SwarmFile>();
  const ideLevels = new Map<string, IdeLevelSample[]>();
  // Reads resume from cached offsets, so two at once would count the same records twice.
  const swarmLock = yield* Semaphore.make(1);
  const codexRollouts = new Map<string, string>();
  const swarmHome = hostEnvironment["HOME"]?.trim() || null;
  const codexHome =
    hostEnvironment["CODEX_HOME"]?.trim() ||
    (swarmHome === null ? null : path.join(swarmHome, ".codex"));
  const routingLogPath =
    swarmHome === null
      ? null
      : path.join(swarmHome, ".local", "state", "model-routing", "routing.jsonl");
  const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

  const statSwarmFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.option,
      Effect.map((info) =>
        Option.isSome(info) && info.value.type === "File"
          ? {
              size: info.value.size,
              mtimeMs: Option.match(info.value.mtime, {
                onNone: () => 0,
                onSome: (date) => date.getTime(),
              }),
            }
          : null,
      ),
    );

  /** Every usage record in a live transcript, read from where the last read stopped. */
  const readSwarmSamples = Effect.fn("UsageService.readSwarmSamples")(function* (
    filePath: string,
    format: TranscriptUsageFormat<unknown>,
    info: { readonly size: bigint; readonly mtimeMs: number },
  ) {
    let cached = swarmFiles.get(filePath);
    if (cached !== undefined && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return cached.samples;
    }
    if (cached !== undefined && info.size < cached.size) cached = undefined;
    const result = yield* Effect.promise(() =>
      readTranscriptRecords(filePath, format, cached?.position),
    );
    if (result === null) return cached?.samples ?? null;
    const base =
      result.resumed && cached !== undefined
        ? cached
        : { samples: [] as SwarmTokenSample[], seen: new Set<string>() };
    for (const record of result.records) {
      if (record.dedupeKey !== null) {
        if (base.seen.has(record.dedupeKey)) continue;
        base.seen.add(record.dedupeKey);
      }
      base.samples.push({
        timestampMs: record.timestampMs,
        outputTokens: record.totals.outputTokens,
        totalTokens: totalTokens(record.totals),
        model: record.model,
      });
    }
    if (base.samples.length > MAX_SWARM_SAMPLES) {
      base.samples.splice(0, base.samples.length - MAX_SWARM_SAMPLES);
    }
    swarmFiles.set(filePath, {
      size: info.size,
      mtimeMs: info.mtimeMs,
      position: result.position,
      samples: base.samples,
      seen: base.seen,
    });
    return base.samples;
  });

  /** Codex sessions run with `codex exec` report no transcript path; their rollout names the id. */
  const findCodexRollout = Effect.fn("UsageService.findCodexRollout")(function* (
    sessionId: string,
    nowMs: number,
  ) {
    const known = codexRollouts.get(sessionId);
    if (known !== undefined) return known;
    if (codexHome === null) return null;
    for (const folder of codexRolloutDayFolders(nowMs)) {
      const dir = path.join(codexHome, "sessions", ...folder.split("/"));
      const names = yield* fileSystem.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
      const name = names.find((entry) => entry.endsWith(`-${sessionId}.jsonl`));
      if (name !== undefined) {
        const found = path.join(dir, name);
        codexRollouts.set(sessionId, found);
        return found;
      }
    }
    return null;
  });

  const readRoutes = Effect.fn("UsageService.readSwarmRoutes")(function* (nowMs: number) {
    if (routingLogPath === null) return null;
    const info = yield* statSwarmFile(routingLogPath);
    if (info === null) return null;
    const text = yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(routingLogPath, { flag: "r" });
        const tail =
          info.size > BigInt(ROUTING_TAIL_BYTES) ? BigInt(ROUTING_TAIL_BYTES) : info.size;
        yield* file.seek(info.size - tail, "start");
        const bytes = yield* file.readAlloc(Number(tail));
        return Option.match(bytes, {
          onNone: () => "",
          onSome: (buffer) => new TextDecoder().decode(buffer),
        });
      }),
    ).pipe(Effect.option);
    return Option.isNone(text) ? null : parseRoutingTail(text.value, nowMs);
  });

  const liveRateMemory: { current: TokenMonitorLiveRateMemory | null } = { current: null };
  let approval = { checkedAt: Number.NEGATIVE_INFINITY, waiting: false };
  const readSwarmFresh = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const snapshotPath = path.join(config.stateDir, "token-monitor", "snapshot.json");
    const snapshotExists = yield* fileSystem
      .exists(snapshotPath)
      .pipe(Effect.orElseSucceed(() => false));
    // A missing file means Token Monitor is not sharing, so transcripts still apply.
    // An unreadable file is passed through as empty text and stays unavailable.
    const snapshotText = snapshotExists
      ? yield* fileSystem.readFileString(snapshotPath).pipe(Effect.orElseSucceed(() => ""))
      : null;
    if (snapshotText === null) approval = { checkedAt: Number.NEGATIVE_INFINITY, waiting: false };
    else if (nowMs - approval.checkedAt >= SPEEDOMETER_APPROVAL_CHECK_MS) {
      const waiting = yield* speedometerAwaitingApproval(tokenMonitorDir).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      approval = { checkedAt: nowMs, waiting };
    }
    const tokenMonitor = interpretTokenMonitorForSwarm(snapshotText, nowMs, {
      awaitingApproval: approval.waiting,
      liveRateMemory,
    });
    const events = yield* readAgentSyncEvents().pipe(Effect.orElseSucceed(() => null));
    const agents: SwarmAgent[] = [];
    const touched = new Set<string>();
    const unreadable = new Map<"claude" | "codex" | "grok", number>();
    const tokenFields = (
      rates: {
        readonly outputTokensPerSecond: number | null;
        readonly burnTokensPerSecond: number | null;
        readonly sessionTokens: number | null;
      } | null,
    ) => ({
      outputTokensPerSecond: rates?.outputTokensPerSecond ?? null,
      burnTokensPerSecond: rates?.burnTokensPerSecond ?? null,
      sessionTokens: rates?.sessionTokens ?? null,
    });

    for (const candidate of workingSwarmSessions(events ?? [], nowMs).slice(
      0,
      MAX_SWARM_SESSIONS,
    )) {
      const provider = candidate.provider;
      const transcriptPath =
        candidate.transcriptPath ??
        (provider === "codex" ? yield* findCodexRollout(candidate.sessionId, nowMs) : null);
      const info = transcriptPath === null ? null : yield* statSwarmFile(transcriptPath);
      const finishing = candidate.state === "finishing";
      if (!finishing && !isSwarmSessionLive(candidate, info?.mtimeMs ?? null, nowMs)) continue;
      const format =
        provider === "grok"
          ? grokSwarmFormat
          : provider === "cursor"
            ? undefined
            : transcriptFormats.get(provider);
      let rates: {
        readonly outputTokensPerSecond: number | null;
        readonly burnTokensPerSecond: number | null;
        readonly sessionTokens: number | null;
        readonly latestModel: string | null;
      } | null = null;
      if (format !== undefined && transcriptPath !== null && info !== null) {
        touched.add(transcriptPath);
        const samples = yield* readSwarmSamples(transcriptPath, format, info);
        if (samples !== null) {
          rates =
            provider === "grok"
              ? grokContextRates(samples, nowMs)
              : swarmTokenRates(samples, nowMs, candidate.startedAtMs);
        }
      }
      // A finished session matters only for the tokens its last reply adds to the window.
      if (finishing && !(rates !== null && (rates.burnTokensPerSecond ?? 0) > 0)) continue;
      if (
        format !== undefined &&
        rates === null &&
        (provider === "claude" || provider === "codex" || provider === "grok")
      ) {
        unreadable.set(provider, (unreadable.get(provider) ?? 0) + 1);
      }
      const key = `${provider}:${candidate.sessionId}`;
      agents.push({
        key,
        kind: "session",
        state: candidate.state,
        provider,
        sessionId: candidate.sessionId,
        parentSessionId: null,
        model: rates?.latestModel ?? candidate.model,
        cwd: candidate.cwd,
        startedAt: isoAt(candidate.startedAtMs),
        lastActivityAt: isoAt(Math.max(candidate.lastEventMs, info?.mtimeMs ?? 0)),
        ...tokenFields(rates),
      });

      if (finishing || provider !== "claude" || transcriptPath === null || format === undefined) {
        continue;
      }
      const subagentDir = claudeSubagentDirectory(transcriptPath, path.sep);
      if (subagentDir === null) continue;
      const names = yield* fileSystem
        .readDirectory(subagentDir)
        .pipe(Effect.orElseSucceed((): string[] => []));
      for (const name of names) {
        if (!isClaudeSubagentTranscript(name)) continue;
        const subagentPath = path.join(subagentDir, name);
        const subagentInfo = yield* statSwarmFile(subagentPath);
        if (subagentInfo === null || nowMs - subagentInfo.mtimeMs > SWARM_SUBAGENT_LIVE_MS)
          continue;
        touched.add(subagentPath);
        const samples = yield* readSwarmSamples(subagentPath, format, subagentInfo);
        const subagentRates = samples === null ? null : swarmTokenRates(samples, nowMs, 0);
        const firstMs = samples?.reduce(
          (earliest, sample) => Math.min(earliest, sample.timestampMs),
          subagentInfo.mtimeMs,
        );
        const agentId = name.slice(0, -".jsonl".length);
        agents.push({
          key: `${key}:${agentId}`,
          kind: "subagent",
          state: "running",
          provider,
          sessionId: agentId,
          parentSessionId: candidate.sessionId,
          model: subagentRates?.latestModel ?? null,
          cwd: candidate.cwd,
          startedAt: isoAt(firstMs ?? subagentInfo.mtimeMs),
          lastActivityAt: isoAt(subagentInfo.mtimeMs),
          ...tokenFields(subagentRates),
        });
      }
    }
    for (const filePath of swarmFiles.keys()) {
      if (!touched.has(filePath)) swarmFiles.delete(filePath);
    }

    const ideTurns = yield* Effect.sync(() => readIdeSwarmTurns(config.dbPath));
    const liveIdeThreads = new Set(ideTurns.map((turn) => turn.providerThreadId));
    for (const turn of ideTurns) {
      if (turn.usedTokens === null) continue;
      ideLevels.set(
        turn.providerThreadId,
        rememberIdeLevel(ideLevels.get(turn.providerThreadId) ?? [], turn, nowMs),
      );
    }
    for (const providerThreadId of ideLevels.keys()) {
      if (!liveIdeThreads.has(providerThreadId)) ideLevels.delete(providerThreadId);
    }
    const swarmAgents = mergeIdeSwarmAgents(agents, ideTurns, ideLevels, nowMs, isoAt);

    const routes: SwarmRoute[] | null = yield* readRoutes(nowMs).pipe(
      Effect.orElseSucceed(() => null),
    );
    const transcriptSource = (id: "claude" | "codex" | "grok", label: string): SwarmSource => {
      const count = unreadable.get(id) ?? 0;
      return count === 0
        ? { id, status: "ok", detail: null }
        : {
            id,
            status: "unavailable",
            detail: `${count} running ${label} ${count === 1 ? "session has" : "sessions have"} no readable transcript, so ${count === 1 ? "its" : "their"} tokens are not counted.`,
          };
    };
    const sources: SwarmSource[] = [
      events === null
        ? {
            id: "agentSync",
            status: "unavailable",
            detail:
              "Agent Sync hooks have not written here, so CLI agents outside Screddy are not visible.",
          }
        : { id: "agentSync", status: "ok", detail: null },
      transcriptSource("claude", "Claude Code"),
      transcriptSource("codex", "Codex"),
      transcriptSource("grok", "Grok"),
      routes === null
        ? {
            id: "routing",
            status: "unavailable",
            detail: "No model-routing log at ~/.local/state/model-routing/routing.jsonl.",
          }
        : { id: "routing", status: "ok", detail: null },
    ];
    if (tokenMonitor.source) sources.push(tokenMonitor.source);
    return {
      readAt: isoAt(nowMs),
      windowMs: SWARM_WINDOW_MS,
      agents: swarmAgents,
      routes: routes ?? [],
      sources,
      liveRate: tokenMonitor.liveRate,
    } satisfies SwarmSnapshot;
  }).pipe(swarmLock.withPermit, Effect.withSpan("UsageService.readSwarm"));
  // Every connected client polls this every 2 s. Clients asking within the same second share
  // one read of the agents' files instead of each scanning them again.
  const readSwarm = yield* Effect.cachedWithTTL(readSwarmFresh, SWARM_SHARED_READ_TTL);

  return { readSummary, refreshRates, readSwarm, awaitPersisted } as const;
});

export const layer = Layer.effect(UsageService, make);
