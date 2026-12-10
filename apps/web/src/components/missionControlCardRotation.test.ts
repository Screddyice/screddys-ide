import { describe, expect, it } from "vite-plus/test";

import { ROUND_REPLAY_MS, roundIsDue } from "./missionControlCardRotation";

describe("banner rounds", () => {
  it.each([
    ["nothing to show", [], [], null, 0, false],
    ["first look this launch", ["a"], [], null, 0, true],
    ["a new card arrives", ["a", "b"], ["a"], 0, 60_000, true],
    ["nothing new yet", ["a", "b"], ["a", "b"], 0, ROUND_REPLAY_MS - 1, false],
    ["four hours since the last round", ["a"], ["a"], 0, ROUND_REPLAY_MS, true],
  ] as const)("%s", (_, keys, seen, lastRoundAtMs, nowMs, due) => {
    expect(roundIsDue(keys, new Set(seen), lastRoundAtMs, nowMs)).toBe(due);
  });
});
