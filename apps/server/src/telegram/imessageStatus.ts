// @effect-diagnostics globalFetch:off globalFetchInEffect:off -- Probes two loopback services; any HTTP answer means up.
import type { ImessageBridgeStatus } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const IMESSAGE_CONFIG_FILE = "imessage-bridge.json";
const DEFAULT_LISTEN_PORT = 4319;
const PROBE_TIMEOUT_MS = 1_500;

const loopback = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
};

/** What Settings may show from the bridge config: only loopback URLs, counts and switches. */
export function summarizeImessageConfig(raw: unknown) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return "imessage-bridge.json is not a JSON object.";
  }
  const config = raw as Record<string, unknown>;
  const host = config.listenHost === "::1" ? "[::1]" : "127.0.0.1";
  const port =
    Number.isInteger(config.listenPort) &&
    (config.listenPort as number) > 0 &&
    (config.listenPort as number) < 65536
      ? (config.listenPort as number)
      : DEFAULT_LISTEN_PORT;
  return {
    blueBubblesUrl: loopback(config.blueBubblesUrl),
    bridgeUrl: `http://${host}:${port}`,
    allowedSenders: Array.isArray(config.allowedSenders)
      ? config.allowedSenders.filter((sender) => typeof sender === "string").length
      : 0,
    operator: config.operator === true,
    autopilot: config.autopilot === true,
    proactive: config.proactive === true,
  };
}

const answers = (url: string | null) =>
  url === null
    ? Effect.succeed(false)
    : Effect.tryPromise({
        try: () => fetch(url, { method: "GET", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }),
        catch: () => "unreachable" as const,
      }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );

const offline = (configError: string | null): ImessageBridgeStatus => ({
  configured: false,
  configError,
  blueBubblesUrl: null,
  blueBubblesAnswering: false,
  bridgeAnswering: false,
  allowedSenders: 0,
  operator: false,
  autopilot: false,
  proactive: false,
});

/** Whether the bridge's Autopilot answers every thread that finishes a turn. */
export const readAutopilotEnabled = Effect.fn("readAutopilotEnabled")(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const summary = yield* fs.readFileString(path.join(baseDir, IMESSAGE_CONFIG_FILE)).pipe(
    Effect.flatMap(decodeJson),
    Effect.map(summarizeImessageConfig),
    Effect.orElseSucceed(() => null),
  );
  return typeof summary === "object" && summary?.autopilot === true;
});

export const readImessageStatus = Effect.fn("readImessageStatus")(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const contents = yield* fs
    .readFileString(path.join(baseDir, IMESSAGE_CONFIG_FILE))
    .pipe(Effect.option);
  if (contents._tag === "None") return offline(null);
  const raw = yield* decodeJson(contents.value).pipe(Effect.option);
  if (raw._tag === "None") return offline("imessage-bridge.json is not valid JSON.");
  const summary = summarizeImessageConfig(raw.value);
  if (typeof summary === "string") return offline(summary);
  const [blueBubblesAnswering, bridgeAnswering] = yield* Effect.all(
    [answers(summary.blueBubblesUrl), answers(summary.bridgeUrl)],
    { concurrency: 2 },
  );
  return {
    configured: true,
    configError: null,
    blueBubblesUrl: summary.blueBubblesUrl,
    blueBubblesAnswering,
    bridgeAnswering,
    allowedSenders: summary.allowedSenders,
    operator: summary.operator,
    autopilot: summary.autopilot,
    proactive: summary.proactive,
  } satisfies ImessageBridgeStatus;
});
