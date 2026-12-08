import * as Schema from "effect/Schema";

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));

/** What Mission Control already shows, sent to the user's text-generation model to write insights. */
export const MissionControlInsightsInput = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      source: Text(32),
      title: Text(300),
      detail: Text(300),
      at: Text(40),
    }),
  ).check(Schema.isMaxLength(60)),
});
export type MissionControlInsightsInput = typeof MissionControlInsightsInput.Type;

export const MissionControlInsightsResult = Schema.Struct({
  insights: Schema.Array(Schema.String),
});
export type MissionControlInsightsResult = typeof MissionControlInsightsResult.Type;
