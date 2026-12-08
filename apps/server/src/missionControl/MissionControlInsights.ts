// @effect-diagnostics nodeBuiltinImport:off -- Creates the scratch folder the text-generation model runs in.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type MissionControlInsightsInput,
  type MissionControlInsightsResult,
  TextGenerationError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildInsightsPrompt, parseInsights } from "./insightsPrompt.ts";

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
    yield* Effect.try({
      try: () => NodeFS.mkdirSync(scratch, { recursive: true }),
      catch: failure("Could not create the insights scratch folder."),
    });
    const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
    const reply = yield* textGeneration.generateTranscriptionPostProcessing({
      cwd: scratch,
      prompt: buildInsightsPrompt(input, today),
      modelSelection: current.textGenerationModelSelection,
    });
    return { insights: parseInsights(reply.transcription) };
  });
  return { write } satisfies MissionControlInsightsShape;
});

export const layer = Layer.effect(MissionControlInsights, make);
