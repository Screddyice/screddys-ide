import { describe, expect, it } from "@effect/vitest";

import type { AgentSyncEvent } from "./agentSync.ts";
import {
  claudeSubagentDirectory,
  codexRolloutDayFolders,
  isClaudeSubagentTranscript,
  isSwarmSessionLive,
  parseRoutingTail,
  SWARM_LIVE_ACTIVITY_MS,
  swarmTokenRates,
  workingSwarmSessions,
  type SwarmTokenSample,
} from "./swarm.ts";

const NOW = Date.parse("2026-11-30T07:30:00.000Z");

const event = (
  overrides: Partial<AgentSyncEvent> & Pick<AgentSyncEvent, "event">,
): AgentSyncEvent => ({
  v: 1,
  provider: "claude",
  sessionId: "s1",
  at: NOW - 60_000,
  ...overrides,
});

describe("workingSwarmSessions", () => {
  it("keeps sessions mid-turn, marks fresh stops finishing, drops old stops", () => {
    const sessions = workingSwarmSessions(
      [
        event({ sessionId: "working", event: "sessionStart", at: NOW - 120_000, cwd: "/p/a" }),
        event({ sessionId: "working", event: "promptSubmit", at: NOW - 30_000 }),
        event({ sessionId: "stopped", event: "promptSubmit", at: NOW - 50_000 }),
        event({ sessionId: "stopped", event: "stop", at: NOW - 20_000 }),
        event({ sessionId: "ended", event: "promptSubmit", at: NOW - 50_000 }),
        event({ sessionId: "ended", event: "sessionEnd", at: NOW - 10_000 }),
        event({ sessionId: "opened", event: "sessionStart", at: NOW - 5_000 }),
        event({ sessionId: "old", event: "promptSubmit", at: NOW - 90_000 }),
        event({ sessionId: "old", event: "stop", at: NOW - 45_000 }),
        event({ sessionId: "review", event: "promptSubmit", cwd: "/tmp/agent-peer-x1" }),
      ],
      NOW,
    );
    const states = Object.fromEntries(
      sessions.map((session) => [session.sessionId, session.state]),
    );
    expect(states).toEqual({ working: "running", stopped: "finishing", ended: "finishing" });
    expect(sessions.find((session) => session.sessionId === "working")).toMatchObject({
      provider: "claude",
      startedAtMs: NOW - 120_000,
      lastEventMs: NOW - 30_000,
      cwd: "/p/a",
    });
  });

  it("reads a session that resumes after a stop as working again", () => {
    const sessions = workingSwarmSessions(
      [
        event({ event: "promptSubmit", at: NOW - 90_000 }),
        event({ event: "stop", at: NOW - 60_000 }),
        event({ event: "promptSubmit", at: NOW - 10_000 }),
      ],
      NOW,
    );
    expect(sessions).toHaveLength(1);
  });

  it("names Grok sessions that arrive through Claude's hooks by their transcript", () => {
    const [session] = workingSwarmSessions(
      [
        event({
          event: "promptSubmit",
          transcriptPath: "/Users/me/.grok/sessions/x/abc/updates.jsonl",
        }),
      ],
      NOW,
    );
    expect(session?.provider).toBe("grok");
  });

  it("keeps the same session id under two providers apart and keeps the latest model", () => {
    const sessions = workingSwarmSessions(
      [
        event({
          provider: "cursor",
          event: "promptSubmit",
          model: "composer-2.5",
          at: NOW - 40_000,
        }),
        event({
          provider: "cursor",
          event: "promptSubmit",
          model: "grok-4.7-high",
          at: NOW - 5_000,
        }),
        event({ provider: "codex", event: "promptSubmit", at: NOW - 20_000 }),
      ],
      NOW,
    );
    expect(sessions.map((session) => [session.provider, session.model])).toEqual([
      ["cursor", "grok-4.7-high"],
      ["codex", null],
    ]);
  });
});

describe("isSwarmSessionLive", () => {
  it("counts a transcript write as activity when hooks have been quiet", () => {
    const stale = { lastEventMs: NOW - SWARM_LIVE_ACTIVITY_MS - 60_000 };
    expect(isSwarmSessionLive(stale, null, NOW)).toBe(false);
    expect(isSwarmSessionLive(stale, NOW - 5_000, NOW)).toBe(true);
    expect(isSwarmSessionLive({ lastEventMs: NOW - 1_000 }, null, NOW)).toBe(true);
  });
});

describe("swarmTokenRates", () => {
  const sample = (secondsAgo: number, outputTokens: number, totalTokens = outputTokens * 10) =>
    ({
      timestampMs: NOW - secondsAgo * 1000,
      outputTokens,
      totalTokens,
      model: `m${secondsAgo}`,
    }) satisfies SwarmTokenSample;

  it("divides the window's tokens by the window and totals the session since it started", () => {
    const rates = swarmTokenRates(
      [sample(300, 999, 5_000), sample(20, 1_200, 12_000), sample(5, 300, 3_000)],
      NOW,
      NOW - 600_000,
      30_000,
    );
    expect(rates.outputTokensPerSecond).toBe(50);
    expect(rates.burnTokensPerSecond).toBe(500);
    expect(rates.sessionTokens).toBe(20_000);
    expect(rates.latestModel).toBe("m5");
  });

  it("leaves out history from before the session started and samples from the future", () => {
    const rates = swarmTokenRates([sample(900, 1_000), sample(-5, 1_000)], NOW, NOW - 600_000);
    expect(rates.sessionTokens).toBe(0);
    expect(rates.outputTokensPerSecond).toBeNull();
  });

  it("treats a zero sample as idle and an empty window as unmeasured", () => {
    expect(swarmTokenRates([sample(10, 0, 0)], NOW, 0, 30_000).outputTokensPerSecond).toBe(0);
    expect(swarmTokenRates([sample(90, 500)], NOW, 0, 30_000).outputTokensPerSecond).toBeNull();
  });

  it("adds overlapping agents rather than averaging them", () => {
    // Two agents generating 60 and 40 tok/s at once burn 100 tok/s together.
    const a = swarmTokenRates([sample(10, 1_800)], NOW, 0, 30_000);
    const b = swarmTokenRates([sample(12, 1_200)], NOW, 0, 30_000);
    expect(a.outputTokensPerSecond).toBe(60);
    expect(b.outputTokensPerSecond).toBe(40);
  });
});

describe("transcript locations", () => {
  it("puts Claude subagents beside the session transcript", () => {
    expect(claudeSubagentDirectory("/c/projects/p/abc.jsonl", "/")).toBe(
      "/c/projects/p/abc/subagents",
    );
    expect(claudeSubagentDirectory("/c/projects/p/abc.json", "/")).toBeNull();
    expect(isClaudeSubagentTranscript("agent-a8f465ad8a036f6df.jsonl")).toBe(true);
    expect(isClaudeSubagentTranscript("agent-a8f465ad8a036f6df.meta.json")).toBe(false);
  });

  it("looks for Codex rollouts in today's and yesterday's local-date folders", () => {
    // 00:15 on Nov 30 in Los Angeles is still Nov 30 there, though UTC is 08:15.
    const now = Date.parse("2026-11-30T08:15:00Z");
    expect(codexRolloutDayFolders(now, "America/Los_Angeles")).toEqual([
      "2026/11/30",
      "2026/11/29",
    ]);
    expect(
      codexRolloutDayFolders(Date.parse("2026-11-30T07:15:00Z"), "America/Los_Angeles"),
    ).toEqual(["2026/11/29", "2026/11/28"]);
  });
});

describe("parseRoutingTail", () => {
  it("keeps recent decisions newest first and skips torn or old lines", () => {
    const lines = [
      '{"ts": "2026-11-30T07:00:00+00:00", "model": "old-model"}',
      '{"ts": "2026-11-30T07:26:29+00:00", "task_class": "writing", "model": "claude-fable-5-2", "decided_by": "jev", "exit": 0}',
      'rn": true, "attempts": [',
      '{"ts": "2026-11-30T07:29:12+00:00", "task_class": "quick_edit", "model": "composer-2.5", "decided_by": "jev"}',
      '{"ts": "2026-11-30T07:29:30+00:00", "task_class": "quick_edit"}',
    ].join("\n");
    expect(parseRoutingTail(lines, NOW)).toEqual([
      {
        at: "2026-11-30T07:29:12.000Z",
        model: "composer-2.5",
        taskClass: "quick_edit",
        decidedBy: "jev",
        exitCode: null,
      },
      {
        at: "2026-11-30T07:26:29.000Z",
        model: "claude-fable-5-2",
        taskClass: "writing",
        decidedBy: "jev",
        exitCode: 0,
      },
    ]);
  });
});
