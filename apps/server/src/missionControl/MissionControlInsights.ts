// @effect-diagnostics nodeBuiltinImport:off -- Creates the scratch folder the text-generation model runs in.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type MissionControlInsightsInput,
  type MissionControlInsightsResult,
  type ServerProvider,
  TextGenerationError,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";

const MAX_INSIGHTS = 5;
const MAX_INSIGHT_LENGTH = 140;

/** Asks for short, factual lines that connect what the user's connections show. */
export function buildInsightsPrompt(input: MissionControlInsightsInput, today: string): string {
  const rows = input.items.map(
    (item) =>
      `- [${item.source}] ${item.at.slice(0, 16)} ${item.title}${item.detail ? ` (${item.detail})` : ""}`,
  );
  return [
    `Today is ${today}. Below is what the user's connected apps show right now.`,
    `Write up to ${MAX_INSIGHTS} short insights that would help them decide what to do next:`,
    "patterns across sources, things waiting on them, things going stale, clusters by person or project.",
    "Use only facts in the list. Do not invent names, numbers or dates. Each insight is one plain sentence under 20 words.",
    "Reply with only the insights, one per line, no numbering, no bullets. Reply with nothing if nothing stands out.",
    "",
    ...rows,
  ].join("\n");
}

/** One insight per non-empty line, list markers stripped, capped in count and length. */
export function parseInsights(reply: string): string[] {
  const seen = new Set<string>();
  const insights: string[] = [];
  for (const raw of reply.split("\n")) {
    const line = raw
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
      .trim()
      .slice(0, MAX_INSIGHT_LENGTH);
    if (!line || seen.has(line)) continue;
    seen.add(line);
    insights.push(line);
    if (insights.length === MAX_INSIGHTS) break;
  }
  return insights;
}

/**
 * Why insights must not run on this provider, or null when it is a healthy subscription sign-in.
 * A healthy, unexhausted provider also keeps TextGeneration from falling back to a metered one.
 */
export function meteredProviderRefusal(
  provider: ServerProvider | undefined,
  nowMs: number,
  model: string,
): string | null {
  if (!provider?.enabled || !provider.installed) return "the text-generation model is not set up";
  if (provider.auth.status !== "authenticated" || provider.status === "error") {
    return "the text-generation model is not signed in";
  }
  if (!provider.auth.type)
    return "the text-generation model does not report a subscription sign-in";
  if (/api[\s_-]?key/i.test(provider.auth.type)) {
    return "the text-generation model is signed in with an API key, which is billed per use";
  }
  if (exhaustedUsageWindow(provider, nowMs, model)) {
    return "the text-generation model is out of usage for now";
  }
  return null;
}

export interface MissionControlInsightsShape {
  readonly write: (
    input: MissionControlInsightsInput,
  ) => Effect.Effect<MissionControlInsightsResult, TextGenerationError>;
}

/** Writes insight lines on the Settings text-generation model; hosts without the layer write none. */
export const MissionControlInsights = Context.Reference<MissionControlInsightsShape>(
  "t3/missionControl/MissionControlInsights",
  { defaultValue: () => ({ write: () => Effect.succeed({ insights: [] }) }) },
);

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const config = yield* ServerConfig.ServerConfig;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const scratch = NodePath.join(config.stateDir, "mission-control-insights");
  const failure = (detail: string) => (cause: unknown) =>
    new TextGenerationError({ operation: "missionControlInsights", detail, cause });

  const write = Effect.fn("MissionControlInsights.write")(function* (
    input: MissionControlInsightsInput,
  ) {
    if (input.items.length === 0) return { insights: [] };
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failure("Could not read the text-generation model setting.")),
    );
    const selection = current.textGenerationModelSelection;
    // A custom text generator is an endpoint someone pays for per request; insights skip it.
    const refusal = (yield* textGenerators.runner(selection.instanceId))
      ? "the text-generation model is a custom endpoint, which may be billed per use"
      : meteredProviderRefusal(
          yield* registry
            .getInstance(selection.instanceId)
            .pipe(
              Effect.flatMap((instance) =>
                instance ? instance.snapshot.getSnapshot : Effect.undefined,
              ),
            ),
          DateTime.toEpochMillis(yield* DateTime.now),
          selection.model,
        );
    if (refusal) {
      yield* Effect.logInfo(`Mission Control insights skipped: ${refusal}.`);
      return { insights: [] };
    }
    yield* Effect.try({
      try: () => NodeFS.mkdirSync(scratch, { recursive: true }),
      catch: failure("Could not create the insights scratch folder."),
    });
    const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
    const reply = yield* textGeneration.generateTranscriptionPostProcessing({
      cwd: scratch,
      prompt: buildInsightsPrompt(input, today),
      modelSelection: selection,
    });
    return { insights: parseInsights(reply.transcription) };
  });
  return { write } satisfies MissionControlInsightsShape;
});

export const layer = Layer.effect(MissionControlInsights, make);
