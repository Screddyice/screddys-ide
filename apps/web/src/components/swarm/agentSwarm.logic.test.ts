import { describe, expect, it } from "vite-plus/test";

import { driverOfInstance, runningSwarmThreads } from "./agentSwarm.logic";

type ShellInput = Parameters<typeof runningSwarmThreads>[0][number];

const shell = (overrides: Record<string, unknown> = {}): ShellInput =>
  ({
    environmentId: "env",
    id: "t1",
    title: "Refactor auth",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-6.2-sol" },
    activeProviderThreadId: "prov-1",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t1" },
    delegatedFrom: null,
    runtime: {
      status: "running",
      activeRunId: "run-1",
      activityStartedAt: "2026-11-30T07:20:00.000Z",
      providerInstanceId: "codex",
      providerName: null,
      lastError: null,
      updatedAt: "2026-11-30T07:29:00.000Z",
    },
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  }) as unknown as ShellInput;

describe("runningSwarmThreads", () => {
  it("keeps threads with an active run and drops idle, finished and archived ones", () => {
    const threads = runningSwarmThreads([
      shell(),
      shell({ id: "idle", runtime: null }),
      shell({
        id: "done",
        runtime: { status: "completed", activeRunId: null, providerInstanceId: "codex" },
      }),
      shell({ id: "archived", archivedAt: "2026-11-30T07:00:00.000Z" }),
      shell({
        id: "child",
        providerInstanceId: "claudeAgent",
        modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
        lineage: { parentThreadId: "t1", relationshipToParent: "subagent", rootThreadId: "t1" },
        runtime: {
          status: "starting",
          activeRunId: "run-2",
          providerInstanceId: "claudeAgent",
        },
      }),
    ]);
    expect(threads.map((thread) => [thread.threadId, thread.provider, thread.isSubagent])).toEqual([
      ["t1", "codex", false],
      ["child", "claudeAgent", true],
    ]);
    expect(threads[0]).toMatchObject({
      model: "gpt-6.2-sol",
      providerThreadId: "prov-1",
      startedAt: "2026-11-30T07:20:00.000Z",
    });
  });

  it("counts a delegated child task as a subagent", () => {
    const [thread] = runningSwarmThreads([
      shell({ delegatedFrom: { environmentId: "env", threadId: "parent" } }),
    ]);
    expect(thread?.isSubagent).toBe(true);
  });
});

describe("driverOfInstance", () => {
  it("finds the driver behind a named instance", () => {
    expect(driverOfInstance("codex-work")).toBe("codex");
    expect(driverOfInstance("claudeAgent")).toBe("claudeAgent");
    expect(driverOfInstance("custom")).toBe("custom");
  });
});
