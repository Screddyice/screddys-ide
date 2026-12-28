import * as Schema from "effect/Schema";

const entry = Schema.Struct({ source: Schema.String, title: Schema.String });
const snapshot = Schema.Struct({
  mac: Schema.String,
  synced: Schema.Number,
  priorities: Schema.NullOr(Schema.Array(entry)),
  tasks: Schema.NullOr(Schema.Array(entry)),
  health: Schema.NullOr(Schema.Array(entry)),
  unavailable: Schema.Array(Schema.String),
});
export type DesktopSnapshot = typeof snapshot.Type;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(snapshot));
export function readSnapshot(text: string, mac: string, now: number) {
  const data = decode(text);
  if (data._tag === "None" || !mac || data.value.mac !== mac) return null;
  const age = now - data.value.synced;
  return age >= -60000 && age < 30 * 60000 ? data.value : null;
}
