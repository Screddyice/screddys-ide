import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { groupSplitPickerThreads, splitPickerWorkingLabel } from "./splitThreadPicker";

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

it("groups sidebar working statuses first and keeps every other status settled", () => {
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
  expect(grouped.settled.map((item) => item.title)).toEqual([
    "ready",
    "approval",
    "idle",
    "failed",
    "waiting",
  ]);
});
