import { expect, it } from "vite-plus/test";

import {
  handoffKey,
  mergeHandoffs,
  missingHandoffKeys,
  pruneHandoffs,
} from "./missionControlHandoffCache";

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

it("forgets a row that left the screen even when no new row replaced it", () => {
  const keys = ["Call the bank", "Ship the release"].map((title) => handoffKey(row(title)));
  const cache = new Map(keys.map((key) => [key, "route"]));
  // The list just got shorter: nothing to fetch, but the row that left must be dropped.
  const pruned = pruneHandoffs(cache, [keys[0]!]);
  expect([...pruned.keys()]).toEqual([keys[0]]);
  // So if it comes back it is looked up again, not served from before.
  expect(missingHandoffKeys(keys, pruned)).toEqual([keys[1]]);
  // Nothing to drop returns the same map, so the screen is not redrawn for nothing.
  expect(pruneHandoffs(pruned, [keys[0]!])).toBe(pruned);
});

it("does not remember a failed lookup, so the row is tried again", () => {
  const key = handoffKey(row("Call the bank"));
  // A lookup that failed contributes nothing to what is kept.
  const cache = mergeHandoffs(new Map<string, string>(), [key], new Map());
  expect(cache.has(key)).toBe(false);
  expect(missingHandoffKeys([key], cache)).toEqual([key]);
});
