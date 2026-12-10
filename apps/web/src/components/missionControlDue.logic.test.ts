import type { MissionControlItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  DUE_BANNER_STORAGE_KEY,
  dueDismissKey,
  dueDismissRecord,
  dueDismissalState,
  dueItems,
  dueLabel,
  localCalendarDay,
} from "./missionControlDue.logic.ts";

const TODAY = "2026-12-08";

const item = (
  id: string,
  due: string | null,
  urgency: MissionControlItem["urgency"],
): MissionControlItem => ({
  id,
  source: "linear",
  account: "",
  title: id,
  detail: "",
  url: null,
  activity: "2026-12-08T12:00:00.000Z",
  due,
  urgency,
});

describe("dueItems", () => {
  it("keeps items due today or overdue, oldest first, then urgent, high and normal", () => {
    const due = dueItems(
      [
        item("today normal", TODAY, "normal"),
        item("future", "2026-12-09", "urgent"),
        item("no date", null, "urgent"),
        item("not a day", "tomorrow", "urgent"),
        item("sixth normal", "2026-12-06", "normal"),
        item("today urgent", TODAY, "urgent"),
        item("oldest", "2026-12-01", "high"),
        item("today high", TODAY, "high"),
        item("sixth urgent", "2026-12-06", "urgent"),
        item("sixth high", "2026-12-06", "high"),
      ],
      TODAY,
    );
    expect(due.map(({ id }) => id)).toEqual([
      "oldest",
      "sixth urgent",
      "sixth high",
      "sixth normal",
      "today urgent",
      "today high",
      "today normal",
    ]);
  });
});

describe("dueLabel", () => {
  it("says due today, or overdue with the day and a short month", () => {
    expect(dueLabel(TODAY, TODAY)).toBe("Due today");
    expect(dueLabel("2026-12-06", TODAY)).toBe("Overdue · Dec 6");
    expect(dueLabel("2026-01-09", TODAY)).toBe("Overdue · Jan 9");
  });
});

describe("localCalendarDay", () => {
  it("uses the local calendar day, including late in the evening", () => {
    expect(localCalendarDay(new Date(2026, 11, 8, 23, 30))).toBe("2026-12-08");
  });
});

describe("dueDismissalState", () => {
  it("keeps today's dismissals and clears them on the next day", () => {
    const key = dueDismissKey("linear:1", "2026-12-06");
    expect(DUE_BANNER_STORAGE_KEY).toBe("screddys-ide:mission-control-due-dismissed");
    expect(dueDismissalState(null, TODAY)).toEqual({ keys: [], clearStored: false });
    expect(dueDismissalState("{", TODAY)).toEqual({ keys: [], clearStored: true });
    expect(dueDismissalState(dueDismissRecord("2026-12-07", [key]), TODAY)).toEqual({
      keys: [],
      clearStored: true,
    });
    expect(dueDismissalState(JSON.stringify({ day: TODAY, keys: [key, 4] }), TODAY)).toEqual({
      keys: [key],
      clearStored: false,
    });
  });
});
