import type { MissionControlItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { missionControlInsights } from "./MissionControlInsights.logic.ts";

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
