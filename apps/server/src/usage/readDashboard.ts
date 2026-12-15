import { DashboardReading, MonitorSnapshot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(DashboardReading));
const units = {
  claude: ["weekly_used_pct", "tokens"],
  codex: ["weekly_left_pct", "credits", "tokens"],
  grok: ["tokens"],
} as const;

// Fixed filenames only. No browser state, account identifiers or session history cross the wire.
export const readDashboard = Effect.fn("readDashboard")(function* (
  home: string,
  fs: FileSystem.FileSystem,
  path: Path.Path,
) {
  const rows: DashboardReading[] = [];
  for (const [provider, metrics] of Object.entries(units)) {
    for (const scope of ["personal", "team", "mac", "cloud"]) {
      if (scope === "cloud" && provider !== "codex") continue;
      const account = provider + "-" + scope;
      if (scope === "mac" && provider === "grok") continue;
      for (const unit of scope === "mac" || scope === "cloud" ? ["tokens"] : metrics) {
        const file = path.join(
          home,
          ".local",
          "state",
          "account-usage",
          account + "-" + unit + ".json",
        );
        const data = yield* fs.readFileString(file).pipe(Effect.option);
        if (Option.isNone(data) || data.value.length > 1024) continue;
        const parsed = decode(data.value);
        if (Option.isNone(parsed)) continue;
        const row = parsed.value;
        if (
          row.account !== account ||
          row.unit !== unit ||
          !Number.isFinite(Date.parse(row.observed))
        )
          continue;
        if (unit.endsWith("_pct") && (row.value > 100 || row.period !== "weekly")) continue;
        if (unit === "credits" && row.period !== "balance") continue;
        if (unit === "tokens" && !row.period.includes("/")) continue;
        rows.push(row);
      }
    }
  }
  return rows;
});

const decodeMonitor = Schema.decodeUnknownOption(Schema.fromJsonString(MonitorSnapshot));
export const readMonitor = Effect.fn("readMonitor")(function* (
  home: string,
  fs: FileSystem.FileSystem,
  path: Path.Path,
) {
  const file = path.join(home, ".local", "state", "account-usage", "token-monitor.json");
  const raw = yield* fs.readFileString(file).pipe(Effect.option);
  if (Option.isNone(raw) || raw.value.length > 16_384) return undefined;
  return Option.getOrUndefined(decodeMonitor(raw.value));
});
