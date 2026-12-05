import { expect, it } from "vite-plus/test";

import { batteryTrigger, memoryCwd, threadNameFields } from "./lowBatteryThreadNames";

const at = (iso: string) => iso;
const thread = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  projectId: "p1",
  lineage: { parentThreadId: null },
  updatedAt: at("2026-12-01T00:00:00Z"),
  settledAt: null,
  ...extra,
});

it("saves once when the battery is at 5% or less, plugged in or not, and again only after it recovers", () => {
  let state = batteryTrigger(true, { level: 0.2 });
  expect(state).toEqual({ fire: false, armed: true });
  state = batteryTrigger(state.armed, { level: 0.05 });
  expect(state).toEqual({ fire: true, armed: false });
  // Still low: no second save for the same dip.
  expect(batteryTrigger(state.armed, { level: 0.03 })).toEqual({ fire: false, armed: false });
  // Back above 5% re-arms it, and the next dip saves again.
  state = batteryTrigger(state.armed, { level: 0.3 });
  expect(state).toEqual({ fire: false, armed: true });
  expect(batteryTrigger(state.armed, { level: 0.04 }).fire).toBe(true);
  // The app opening at 4% saves straight away, whether or not the charger is in.
  expect(batteryTrigger(true, { level: 0.04 }).fire).toBe(true);
});

it("names the open threads and the most recently used ones", () => {
  const fields = threadNameFields(
    [
      thread("Open, older", { lastVisitedAt: at("2026-12-02T09:00:00Z") }),
      thread("Settled, newest", {
        settledAt: at("2026-12-02T12:00:00Z"),
        lastVisitedAt: at("2026-12-02T11:00:00Z"),
      }),
      thread("Reopened", {
        settledAt: at("2026-12-01T12:00:00Z"),
        unsettledAt: at("2026-12-02T10:00:00Z"),
        lastVisitedAt: at("2026-12-02T10:30:00Z"),
      }),
      thread("Subagent", { lineage: { parentThreadId: "parent" } }),
      thread("Snoozed", { snoozedUntil: at("2999-01-01T00:00:00Z") }),
      thread("No project", { projectId: "gone", lastVisitedAt: at("2026-12-02T08:00:00Z") }),
    ],
    new Map([["p1", "screddys-ide"]]),
    { hub: "Shawn's Mac", now: at("2026-12-02T20:00:00Z") },
  );
  expect(fields).toEqual({
    hub: "Shawn's Mac",
    read_at: "2026-12-02T20:00:00Z",
    reason: "battery at 5% or less",
    open_thread_count: 3,
    open_threads: "Reopened (screddys-ide)\nOpen, older (screddys-ide)\nNo project",
    recent_threads:
      "Settled, newest (screddys-ide)\nReopened (screddys-ide)\nOpen, older (screddys-ide)\nNo project\nSnoozed (screddys-ide)",
  });
});

it("files the names under the home folder when the IDE's data lives in the usual place", () => {
  expect(
    memoryCwd({
      keybindingsConfigPath: "/accounts/example/.screddys-ide/userdata/keybindings.json",
      cwd: "/accounts/example/work",
    }),
  ).toBe("/accounts/example");
  // Data kept elsewhere: fall back to where the server runs.
  expect(memoryCwd({ keybindingsConfigPath: "/srv/ide/keybindings.json", cwd: "/srv/work" })).toBe(
    "/srv/work",
  );
});
