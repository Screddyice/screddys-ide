import { describe, expect, it } from "vite-plus/test";

import { healthItems, withoutPrivateSources } from "./health.ts";

const point = (date: string, metric: string, value: number, unit = "count") => ({
  date,
  metric,
  value,
  unit,
  source: "apple_health",
  raw: { anything: "ignored" },
});

describe("healthItems", () => {
  it("makes one dated item per recent day from physical readings, newest first", () => {
    const items = healthItems(
      {
        physical_health: {
          points: [
            point("2026-10-30", "step_count", 8123),
            point("2026-10-31", "step_count", 10456),
            point("2026-10-31", "flights_climbed", 9),
            point("2026-10-31", "distance_walking_running", 7.42, "km"),
            point("2026-10-31", "walking_asymmetry", 0.03, "%"),
            point("2026-10-29", "step_count", 4000),
          ],
        },
        // Journal entries are a separate, more private domain and are never read.
        mental_health: { entries: [{ date: "2026-10-31", title: "Private", body: "Private" }] },
      },
      2,
    );
    expect(items).toEqual([
      {
        id: "health:2026-10-31",
        source: "health",
        account: "Personal",
        title: "10,456 steps · 7.42 km walked · 9 flights",
        detail: "2026-10-31",
        url: null,
        activity: "2026-10-31T00:00:00.000Z",
        due: null,
        urgency: "normal",
      },
      expect.objectContaining({ id: "health:2026-10-30", title: "8,123 steps" }),
    ]);
    expect(JSON.stringify(items)).not.toContain("Private");
  });

  it("ignores readings it cannot read and days with nothing to show", () => {
    expect(
      healthItems({
        physical_health: {
          points: [
            point("not-a-date", "step_count", 1),
            point("2026-10-31", "walking_speed", 4.2),
            null,
          ],
        },
      }),
    ).toEqual([]);
    expect(healthItems({})).toEqual([]);
  });
});

describe("withoutPrivateSources", () => {
  it("keeps health out of what connected apps are given", () => {
    const answer = {
      configured: true,
      items: [
        { id: "linear:1", source: "linear" },
        { id: "health:2026-10-31", source: "health" },
        { id: "lessons:1", source: "lessons" },
      ],
      sources: [
        { source: "linear", state: "ok" },
        { source: "health", state: "ok" },
      ],
    };
    expect(withoutPrivateSources(answer)).toEqual({
      configured: true,
      items: [
        { id: "linear:1", source: "linear" },
        { id: "lessons:1", source: "lessons" },
      ],
      sources: [{ source: "linear", state: "ok" }],
    });
  });
});
