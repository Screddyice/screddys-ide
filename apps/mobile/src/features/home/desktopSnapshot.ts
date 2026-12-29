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
  return fresh(data.value, now) ? data.value : null;
}

function fresh(data: DesktopSnapshot, now: number) {
  const age = now - data.synced;
  return age >= -60000 && age < 30 * 60000;
}

export function keepSnapshot(
  previous: DesktopSnapshot | null,
  next: DesktopSnapshot | null,
  mac: string,
  now: number,
) {
  if (
    previous &&
    previous.mac === mac &&
    fresh(previous, now) &&
    (!next || previous.synced >= next.synced)
  )
    return previous;
  return next;
}
