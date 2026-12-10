import type { MissionControlItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  CARD_SWIPE_START,
  cardSwipe,
  missionControlInsights,
  missionControlInsightsInput,
} from "./MissionControlInsights.logic.ts";

const NOW = Date.parse("2026-12-07T20:00:00Z");
const item = (
  id: string,
  source: MissionControlItem["source"],
  account: string,
  activity: string,
): MissionControlItem => ({
  id,
  source,
  account,
  title: id,
  detail: "",
  url: null,
  activity,
  due: null,
  urgency: "normal",
});

describe("missionControlInsights", () => {
  it("keeps the newest item from each source and account in the last week, newest first", () => {
    const insights = missionControlInsights(
      [
        item("old mail", "email", "TMN", "2026-12-07T09:00:00Z"),
        item("new mail", "email", "TMN", "2026-12-07T19:00:00Z"),
        item("personal mail", "email", "Personal", "2026-12-07T12:00:00Z"),
        item("slack", "slack", "Slack", "2026-12-07T19:30:00Z"),
        item("last month", "linear", "Linear", "2026-11-01T10:00:00Z"),
        item("no date", "nebos", "NEBOS", ""),
        item("from the future", "tasks", "Personal", "2026-12-08T20:00:00Z"),
      ],
      NOW,
    );
    expect(insights.map(({ id, from }) => [id, from])).toEqual([
      ["slack", "Slack"],
      ["new mail", "Email · TMN"],
      ["personal mail", "Email · Personal"],
    ]);
  });
});

describe("cardSwipe", () => {
  const run = (events: ReadonlyArray<readonly [number, number]>) => {
    let state = CARD_SWIPE_START;
    const steps: number[] = [];
    for (const [x, y] of events) {
      const next = cardSwipe(state, x, y);
      state = next.state;
      if (next.step !== 0) steps.push(next.step);
    }
    return steps;
  };

  it("moves one card per swipe, either way, however long the momentum runs", () => {
    expect(
      run([
        [12, 0],
        [20, 1],
        [30, 0],
        [60, 0],
        [40, 0],
      ]),
    ).toEqual([1]);
    expect(
      run([
        [-25, 0],
        [-25, 2],
        [-80, 0],
      ]),
    ).toEqual([-1]);
  });

  it("ignores short nudges and mostly vertical scrolling", () => {
    expect(
      run([
        [10, 0],
        [15, 0],
      ]),
    ).toEqual([]);
    expect(
      run([
        [30, 80],
        [30, 90],
        [30, 70],
      ]),
    ).toEqual([]);
  });
});

describe("missionControlInsightsInput", () => {
  it("sends the past week's items newest first, trimmed, and leaves out old, undated and future ones", () => {
    const long = {
      ...item("long", "email", "TMN", "2026-12-07T18:00:00Z"),
      title: "t".repeat(400),
    };
    const input = missionControlInsightsInput(
      [
        item("older", "slack", "Slack", "2026-12-05T10:00:00Z"),
        long,
        item("last month", "linear", "Linear", "2026-11-01T10:00:00Z"),
        item("no date", "nebos", "NEBOS", ""),
        item("from the future", "tasks", "Personal", "2026-12-08T20:00:00Z"),
      ],
      NOW,
    );
    expect(input.items.map((entry) => [entry.source, entry.title.length])).toEqual([
      ["email", 300],
      ["slack", 5],
    ]);
  });
});
