// @effect-diagnostics globalFetchInEffect:off -- One loopback GET to an owner-configured local provider.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import { ServerConfig } from "../../config.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import * as McpToolAccess from "../McpToolAccess.ts";

/**
 * Generic loopback reader for an owner-run context provider; no personal logic lives here.
 * `<baseDir>/context-provider.json` = {"url": "http://127.0.0.1:<port>/v1/context", "tokenFile": "<abs>"}.
 */
export const CONTEXT_PROVIDER_FILE = "context-provider.json";

const ProviderConfig = Schema.Struct({ url: Schema.String, tokenFile: Schema.String });
const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(ProviderConfig));
const ProviderReply = Schema.Struct({
  context: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeReply = Schema.decodeUnknownEffect(ProviderReply);

const ContextNow = Tool.make("shawn_context_now", {
  description:
    "What the Mac owner is doing now and what is most pressing for him (focus, priorities, projects, routines, waiting agents, meetings), curated on the Mac. Read-only.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    available: Schema.Boolean,
    context: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    note: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Read the owner's current context")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const toolkit = Toolkit.make(ContextNow);

const unavailable = (note: string) => ({ available: false, context: null, note });

export function isLoopbackUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  } catch {
    return false;
  }
}

const readContext = Effect.fn("contextProvider.read")(function* () {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(config.baseDir, CONTEXT_PROVIDER_FILE);
  const raw = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  if (raw === null) return unavailable("No context provider is set up on this Mac.");
  const provider = yield* decodeConfig(raw).pipe(Effect.orElseSucceed(() => null));
  if (!provider || !isLoopbackUrl(provider.url) || !path.isAbsolute(provider.tokenFile)) {
    return unavailable(
      "The context provider setting is invalid. It must name a loopback URL and an absolute token file.",
    );
  }
  const token = yield* fs.readFileString(provider.tokenFile).pipe(
    Effect.map((value) => value.trim()),
    Effect.orElseSucceed(() => ""),
  );
  if (!token) return unavailable("The context provider's token file is missing.");
  const body = yield* Effect.tryPromise({
    try: async () => {
      const response = await fetch(provider.url, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as unknown;
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));
  if (body === null)
    return unavailable(
      "The context provider did not answer. It may be paused, off, or not running.",
    );
  const reply = yield* decodeReply(body).pipe(Effect.orElseSucceed(() => null));
  if (!reply) return unavailable("The context provider sent a reply Screddy could not read.");
  if (!reply.context) return unavailable("The context provider has no context yet.");
  return { available: true, context: reply.context };
});

export const layer = McpToolAccess.toLayer(toolkit, {
  shawn_context_now: McpToolAccess.reads(() => readContext()),
});
