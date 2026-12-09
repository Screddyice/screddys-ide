import { describe, expect, it } from "vite-plus/test";

import { runningAgentCount, runningAgentLabel } from "./runningAgents";

describe("runningAgentCount", () => {
  it.each([
    { threadRunning: false, statuses: [], expected: 0 },
    { threadRunning: true, statuses: [], expected: 1 },
    { threadRunning: true, statuses: ["running", "running"], expected: 3 },
    {
      threadRunning: false,
      statuses: ["running", "pending", "waiting", "completed", "failed", "idle"],
      expected: 1,
    },
  ] as const)(
    "counts the thread ($threadRunning) and its running subagents ($statuses)",
    ({ threadRunning, statuses, expected }) => {
      expect(
        runningAgentCount({ threadRunning, subagents: statuses.map((status) => ({ status })) }),
      ).toBe(expected);
    },
  );

  it("labels one agent and many agents", () => {
    expect(runningAgentLabel(1)).toBe("1 agent running");
    expect(runningAgentLabel(3)).toBe("3 agents running");
  });
});
