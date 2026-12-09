import { describe, expect, it } from "vite-plus/test";

import { runningAgents, runningAgentsLabel } from "./runningAgents";

describe("runningAgents", () => {
  it.each([
    { threadRunning: false, statuses: [], label: null },
    { threadRunning: true, statuses: [], label: "Agent running" },
    { threadRunning: true, statuses: ["running"], label: "Agent + 1 subagent running" },
    { threadRunning: true, statuses: ["running", "running"], label: "Agent + 2 subagents running" },
    {
      threadRunning: false,
      statuses: ["running", "pending", "waiting", "completed", "failed", "idle"],
      label: "1 subagent running",
    },
  ] as const)(
    "labels the thread ($threadRunning) with subagents $statuses",
    ({ threadRunning, statuses, label }) => {
      const agents = runningAgents({
        threadRunning,
        subagents: statuses.map((status, index) => ({ id: `n${index}`, status, title: null })),
      });
      expect(runningAgentsLabel(agents)).toBe(label);
    },
  );

  it("names only the running subagents, with display titles", () => {
    const agents = runningAgents({
      threadRunning: true,
      subagents: [
        { id: "a", status: "running", title: "Subagent: Review the diff" },
        { id: "b", status: "completed", title: "Write tests" },
        { id: "c", status: "running", title: null },
      ],
    });
    expect(agents.subagents).toEqual([
      { id: "a", name: "Review the diff" },
      { id: "c", name: "Subagent" },
    ]);
  });
});
