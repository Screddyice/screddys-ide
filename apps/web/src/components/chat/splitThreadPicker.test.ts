import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  groupSplitPickerThreads,
  isSplitPickerThreadSettled,
  splitPickerWorkingLabel,
} from "./splitThreadPicker";

const runtime = {
  status: "running" as const,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function thread(title: string, overrides: Parameters<typeof makeThreadFixture>[0] = {}) {
  return makeThreadFixture({ id: ThreadId.make(title), title, ...overrides });
}

it("groups sidebar working statuses first and keeps unsettled threads active", () => {
  const ready = thread("ready");
  const running = thread("running", { runtime });
  const approval = thread("approval", { runtime, hasPendingApprovals: true });
  const preparing = thread("preparing", { runtime: { ...runtime, status: "preparing" } });
  const idle = thread("idle", { runtime: { ...runtime, status: "idle" } });
  const queued = thread("queued", { runtime: { ...runtime, status: "queued" } });
  const failed = thread("failed", {
    runtime: { ...runtime, status: "failed", lastError: "boom" },
  });
  const waiting = thread("waiting", { runtime, blockedOnThreadWait: true });
  const goal = thread("goal", {
    runtime,
    goal: { objective: "Ship it", status: "active" },
  });

  expect(splitPickerWorkingLabel(preparing)).toBe("Setting up");
  expect(splitPickerWorkingLabel(running)).toBe("Working");
  expect(splitPickerWorkingLabel(goal)).toBe("Goal");
  expect(splitPickerWorkingLabel(approval)).toBeNull();
  expect(splitPickerWorkingLabel(waiting)).toBeNull();

  const grouped = groupSplitPickerThreads([
    ready,
    running,
    approval,
    preparing,
    idle,
    queued,
    failed,
    waiting,
    goal,
  ]);

  expect(grouped.working.map((item) => item.title)).toEqual([
    "running",
    "preparing",
    "queued",
    "goal",
  ]);
  // Not running is not the same as settled: nothing here was settled.
  expect(grouped.active.map((item) => item.title)).toEqual([
    "ready",
    "approval",
    "idle",
    "failed",
    "waiting",
  ]);
  expect(grouped.settled).toEqual([]);
});

it("files only settled threads under Settled and keeps ones that need you out", () => {
  const settled = { settledOverride: "settled" as const };
  const done = thread("done", settled);
  const settledRunning = thread("settled-running", { ...settled, runtime });
  const reopened = thread("reopened", { settledOverride: "active" });
  const approval = thread("approval", { ...settled, runtime, hasPendingApprovals: true });
  const input = thread("input", { ...settled, runtime, hasPendingUserInput: true });
  const guest = thread("guest", { ...settled, pendingGuestMessageCount: 1 });
  const limited = thread("limited", {
    ...settled,
    runtime: { ...runtime, status: "failed", lastError: "limit", lastErrorClass: "usage_limit" },
  });

  const grouped = groupSplitPickerThreads([
    done,
    settledRunning,
    reopened,
    approval,
    input,
    guest,
    limited,
  ]);

  expect(grouped.settled.map((item) => item.title)).toEqual(["done", "settled-running"]);
  expect(grouped.working).toEqual([]);
  expect(grouped.active.map((item) => item.title)).toEqual([
    "reopened",
    "approval",
    "input",
    "guest",
    "limited",
  ]);
  expect(isSplitPickerThreadSettled(done)).toBe(true);
  expect(isSplitPickerThreadSettled(approval)).toBe(false);
});

it("leaves the iMessage texting chat out of every group", () => {
  const texting = thread("Texting assistant", { settledOverride: "settled" });
  const textingActive = thread("texting assistant ");
  const work = thread("Texting assistant onboarding copy");
  const groups = groupSplitPickerThreads([texting, textingActive, work]);
  expect([...groups.working, ...groups.active, ...groups.settled]).toEqual([work]);
});
