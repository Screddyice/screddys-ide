import { expect, it } from "vite-plus/test";

import { handoffKey, mergeHandoffs, missingHandoffKeys } from "./missionControlHandoffCache";

const row = (title: string, source: "tasks" | "linear" = "tasks") => ({ source, title });

it("keeps the buttons of rows that stayed when one row is completed", () => {
  const before = ["Call the bank", "Ship the release", "Book the flight"].map((title) =>
    handoffKey(row(title)),
  );
  let cache = mergeHandoffs(new Map(), before, new Map(before.map((key) => [key, `route:${key}`])));
  // "Ship the release" is completed and a new row moves up into view.
  const after = [before[0]!, before[2]!, handoffKey(row("Renew the passport"))];
  // Only the new row has to be looked up; the two that stayed are served from what is known.
  expect(missingHandoffKeys(after, cache)).toEqual([after[2]]);
  expect(after.map((key) => cache.get(key))).toEqual([
    `route:${before[0]}`,
    `route:${before[2]}`,
    undefined,
  ]);
  cache = mergeHandoffs(cache, after, new Map([[after[2]!, "route:new"]]));
  expect(after.map((key) => cache.get(key))).toEqual([
    `route:${before[0]}`,
    `route:${before[2]}`,
    "route:new",
  ]);
  // The completed row is forgotten, so it is looked up fresh if it ever comes back.
  expect(cache.has(before[1]!)).toBe(false);
});

it("asks once for rows that look the same, and tells sources apart", () => {
  const keys = [row("Same"), row("Same"), row("Same", "linear")].map((entry) => handoffKey(entry));
  expect(missingHandoffKeys(keys, new Map())).toEqual([keys[0], keys[2]]);
});
