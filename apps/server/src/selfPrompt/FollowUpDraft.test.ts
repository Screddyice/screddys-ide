import * as NodeServices from "@effect/platform-node/NodeServices";
import { TextGenerationError } from "@t3tools/contracts";
import { chooseFollowUp } from "@t3tools/shared/followUpSuggestion";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as FollowUpDraft from "./FollowUpDraft.ts";

const failingTextGeneration = Layer.mock(TextGeneration.TextGeneration)({
  generateTranscriptionPostProcessing: () =>
    Effect.fail(new TextGenerationError({ operation: "followUp", detail: "model unavailable" })),
});

const layer = FollowUpDraft.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      failingTextGeneration,
      ServerSettings.ServerSettingsService.layerTest(),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-follow-up-draft-test-" }),
    ),
  ),
  Layer.provide(NodeServices.layer),
);

it.effect("falls back to the heuristic follow-up when the model draft fails", () =>
  Effect.gen(function* () {
    const draft = yield* FollowUpDraft.FollowUpDraft;
    const input = { goal: "Ship the release", lastAssistant: "I updated the changelog." };
    assert.strictEqual(yield* draft.suggest(input), chooseFollowUp(input));
  }).pipe(Effect.provide(layer)),
);
