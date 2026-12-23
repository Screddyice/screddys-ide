import type { SwarmAgent, SwarmSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSwarmView,
  formatAgentRate,
  formatSwarmRate,
  formatTokensPerSecond,
  swarmBurnLevel,
  swarmModelFamily,
  type SwarmThreadInput,
} from "./agentSwarm.ts";

const agent = (overrides: Partial<SwarmAgent> & Pick<SwarmAgent, "sessionId">): SwarmAgent => ({
  key: `claude:${overrides.sessionId}`,
  kind: "session",
  state: "running",
  provider: "claude",
  parentSessionId: null,
  model: "claude-opus-5-5",
  cwd: "/Users/me/projects/app",
  startedAt: "2026-11-30T07:00:00.000Z",
  lastActivityAt: "2026-11-30T07:29:50.000Z",
  outputTokensPerSecond: 40,
  burnTokensPerSecond: 900,
  sessionTokens: 120_000,
  ...overrides,
});

const snapshot = (agents: SwarmAgent[], overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot => ({
  readAt: "2026-11-30T07:30:00.000Z",
  windowMs: 30_000,
  agents,
  routes: [],
  sources: [{ id: "agentSync", status: "ok", detail: null }],
  liveRate: null,
  ...overrides,
});

const thread = (overrides: Partial<SwarmThreadInput> = {}): SwarmThreadInput => ({
  key: "env\0t1",
  environmentId: "env",
  threadId: "t1",
  title: "Fix the login bug",
  provider: "codex",
  model: "gpt-6.2-sol",
  providerThreadId: null,
  isSubagent: false,
  startedAt: "2026-11-30T07:20:00.000Z",
  ...overrides,
});

describe("swarmModelFamily", () => {
  it("names the maker from the model first, then the harness", () => {
    expect(swarmModelFamily("cursor", "claude-opus-5-5-high")).toBe("claude");
    expect(swarmModelFamily("cursor", "composer-2.5")).toBe("cursor");
    expect(swarmModelFamily("cursor", "gpt-5.3-codex-high")).toBe("openai");
    expect(swarmModelFamily("cursor", "gemini-4-argon-high")).toBe("gemini");
    expect(swarmModelFamily("cursor", "grok-4.7-low")).toBe("grok");
    expect(swarmModelFamily(null, "devin-2")).toBe("devin");
    expect(swarmModelFamily("codex", null)).toBe("openai");
    expect(swarmModelFamily("claudeAgent", null)).toBe("claude");
    expect(swarmModelFamily("opencode", "qwen3-coder")).toBe("other");
  });
});

describe("buildSwarmView", () => {
  it("adds overlapping agents' rates and groups them by model", () => {
    const view = buildSwarmView(
      snapshot([
        agent({ sessionId: "a" }),
        agent({ sessionId: "b", outputTokensPerSecond: 60, burnTokensPerSecond: 100 }),
        agent({
          sessionId: "c",
          provider: "cursor",
          key: "cursor:c",
          model: "composer-2.5",
          outputTokensPerSecond: null,
          burnTokensPerSecond: null,
          sessionTokens: null,
        }),
      ]),
      [],
    );
    expect(view.running).toBe(3);
    expect(view.outputTokensPerSecond).toBeNull();
    expect(view.rateStatus).toBe("unavailable");
    expect(view.agents[0]?.outputTokensPerSecond).toBe(60);
    expect(view.sessionTokens).toBe(240_000);
    expect(view.measuredAgents).toBe(2);
    expect(view.groups).toEqual([
      { family: "claude", model: "claude-opus-5-5", count: 2 },
      { family: "cursor", model: "composer-2.5", count: 1 },
    ]);
    expect(view.agents.map((entry) => entry.key)).toEqual([
      "session:claude:b",
      "session:claude:a",
      "session:cursor:c",
    ]);
  });

  it("joins a Screddy thread to the Agent Sync session it runs, counting it once", () => {
    const view = buildSwarmView(
      snapshot([agent({ sessionId: "provider-1", model: "claude-fable-5-2" })]),
      [thread({ provider: "claudeAgent", model: null, providerThreadId: "provider-1" })],
    );
    expect(view.running).toBe(1);
    expect(view.agents[0]).toMatchObject({
      origin: "thread",
      label: "Fix the login bug",
      harness: "Claude Code",
      family: "claude",
      model: "claude-fable-5-2",
      outputTokensPerSecond: 40,
      thread: { environmentId: "env", threadId: "t1" },
    });
  });

  it("lists threads with no token source as unmeasured and counts subagents", () => {
    const view = buildSwarmView(
      snapshot([agent({ sessionId: "sub", kind: "subagent", parentSessionId: "p" })]),
      [thread({ isSubagent: true })],
    );
    expect(view.running).toBe(2);
    expect(view.subagents).toBe(2);
    expect(view.measuredAgents).toBe(1);
    expect(view.outputTokensPerSecond).toBeNull();
    expect(view.agents.find((entry) => entry.origin === "session")?.label).toBe("Subagent · app");
  });

  it("reports no rate rather than zero when nothing can be measured", () => {
    const view = buildSwarmView(null, [thread()]);
    expect(view.serverReported).toBe(false);
    expect(view.outputTokensPerSecond).toBeNull();
    expect(view.rateStatus).toBe("unavailable");
    expect(view.sessionTokens).toBeNull();
  });

  it("uses Token Monitor's live tok/s, including Cursor and a measured idle zero", () => {
    const cursor = agent({
      sessionId: "c",
      provider: "cursor",
      key: "cursor:c",
      model: "composer-2.5",
      outputTokensPerSecond: null,
      burnTokensPerSecond: null,
      sessionTokens: null,
    });
    const live = buildSwarmView(
      snapshot([cursor], {
        liveRate: {
          status: "measured",
          tokensPerSecond: 80,
          burnTokensPerSecond: 10,
          reason: null,
        },
      }),
      [],
    );
    expect(live.outputTokensPerSecond).toBe(80);
    expect(live.burnTokensPerSecond).toBe(10);
    expect(live.rateSource).toBe("tokenMonitor");
    expect(formatSwarmRate(live.rateStatus, live.outputTokensPerSecond)).toBe("80 tok/s");

    const idle = buildSwarmView(
      snapshot([cursor], {
        liveRate: { status: "measured", tokensPerSecond: 0, burnTokensPerSecond: 0, reason: null },
      }),
      [],
    );
    expect(formatSwarmRate(idle.rateStatus, idle.outputTokensPerSecond)).toBe("0 tok/s");

    const sampling = buildSwarmView(
      snapshot([agent({ sessionId: "a", outputTokensPerSecond: 40 })], {
        liveRate: {
          status: "sampling",
          tokensPerSecond: null,
          burnTokensPerSecond: null,
          reason: null,
        },
      }),
      [],
    );
    expect(sampling.outputTokensPerSecond).toBeNull();
    expect(formatSwarmRate(sampling.rateStatus, sampling.outputTokensPerSecond)).toBe("Sampling");
  });

  it("surfaces unavailable sources", () => {
    const view = buildSwarmView(
      snapshot([], {
        sources: [
          { id: "agentSync", status: "ok", detail: null },
          { id: "routing", status: "unavailable", detail: "No model-routing log." },
        ],
      }),
      [],
    );
    expect(view.unavailableSources.map((source) => source.id)).toEqual(["routing"]);
  });
});

describe("burn presentation", () => {
  it("fills the meter logarithmically and caps it", () => {
    expect(swarmBurnLevel(null)).toBe(0);
    expect(swarmBurnLevel(0)).toBe(0);
    expect(swarmBurnLevel(20)).toBeGreaterThan(0.35);
    expect(swarmBurnLevel(2_000)).toBe(1);
    expect(swarmBurnLevel(50_000)).toBe(1);
  });

  it("formats rates for the pill", () => {
    expect(formatTokensPerSecond(null)).toBe("n/a");
    expect(formatTokensPerSecond(0)).toBe("0 tok/s");
    expect(formatTokensPerSecond(4.25)).toBe("4.3 tok/s");
    expect(formatTokensPerSecond(312.4)).toBe("312 tok/s");
    expect(formatTokensPerSecond(1_250)).toBe("1.3k tok/s");
  });

  it("says a quiet agent is working instead of showing a zero rate", () => {
    const quiet = { finishing: false, sessionTokens: 9_000 };
    expect(formatAgentRate({ ...quiet, outputTokensPerSecond: 42 })).toBe("42 tok/s");
    expect(formatAgentRate({ ...quiet, outputTokensPerSecond: 0 })).toBe("Working");
    expect(formatAgentRate({ ...quiet, outputTokensPerSecond: null })).toBe("Working");
    // No token source at all, such as Cursor, is not the same as a quiet agent.
    expect(
      formatAgentRate({ finishing: false, sessionTokens: null, outputTokensPerSecond: null }),
    ).toBe("n/a");
    expect(formatAgentRate({ ...quiet, finishing: true, outputTokensPerSecond: 0 })).toBe(
      "0 tok/s",
    );
  });

  it("counts a just-finished agent's last reply in the rate but not as running", () => {
    const view = buildSwarmView(
      snapshot([
        agent({ sessionId: "live", outputTokensPerSecond: 10, burnTokensPerSecond: 12 }),
        agent({
          sessionId: "done",
          state: "finishing",
          outputTokensPerSecond: 30,
          burnTokensPerSecond: 40,
        }),
      ]),
      [],
    );
    expect(view.running).toBe(1);
    expect(view.outputTokensPerSecond).toBeNull();
    expect(view.agents.find((entry) => entry.finishing)?.outputTokensPerSecond).toBe(30);
    expect(view.agents.map((entry) => entry.finishing)).toEqual([false, true]);
    expect(view.groups.reduce((sum, group) => sum + group.count, 0)).toBe(1);
  });
});
