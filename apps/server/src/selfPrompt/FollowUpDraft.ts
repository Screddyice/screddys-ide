// @effect-diagnostics nodeBuiltinImport:off -- Creates the follow-up drafting scratch folder.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  buildFollowUpDraftPrompt,
  chooseFollowUp,
  type FollowUpSuggestionInput,
} from "@t3tools/shared/followUpSuggestion";
import { TextGenerationError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

export interface FollowUpDraftShape {
  /** Prefer a fast model draft; fall back to the heuristic. Never fails. */
  readonly suggest: (input: FollowUpSuggestionInput) => Effect.Effect<string | null>;
}

/** Defaults to the heuristic so tests and hosts without the layer still get a concrete prompt. */
export const FollowUpDraft = Context.Reference<FollowUpDraftShape>("t3/selfPrompt/FollowUpDraft", {
  defaultValue: () => ({
    suggest: (input) => Effect.sync(() => chooseFollowUp(input)),
  }),
});

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const config = yield* ServerConfig.ServerConfig;
  const scratch = NodePath.join(config.stateDir, "follow-up-scratch");
  const suggest = Effect.fn("FollowUpDraft.suggest")(function* (input: FollowUpSuggestionInput) {
    const fallback = chooseFollowUp(input);
    if (input.waitingOnUser) return fallback;
    return yield* Effect.gen(function* () {
      const current = yield* settings.getSettings;
      yield* Effect.try({
        try: () => NodeFS.mkdirSync(scratch, { recursive: true }),
        catch: (cause) =>
          new TextGenerationError({ operation: "followUp", detail: "scratch folder", cause }),
      });
      const reply = yield* textGeneration.generateTranscriptionPostProcessing({
        cwd: scratch,
        prompt: buildFollowUpDraftPrompt(input),
        modelSelection: current.textGenerationModelSelection,
      });
      return chooseFollowUp(input, reply.transcription);
    }).pipe(
      Effect.timeout("12 seconds"),
      Effect.orElseSucceed(() => fallback),
    );
  });
  return { suggest } satisfies FollowUpDraftShape;
});

export const layer = Layer.effect(FollowUpDraft, make);
