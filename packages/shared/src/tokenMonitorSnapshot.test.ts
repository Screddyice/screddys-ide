import { describe, expect, it } from "vite-plus/test";

import {
  TOKEN_MONITOR_IDLE_HOLD_MS,
  TOKEN_MONITOR_RATE_MAX_AGE_MS,
  holdLiveRateThroughIdle,
  interpretTokenMonitorForSwarm,
  parseTokenMonitorSnapshot,
  presentTokenMonitorRate,
  type TokenMonitorSnapshot,
} from "./tokenMonitorSnapshot.ts";

const NOW = 1_800_000_000_000;

const snapshot = (overrides: Record<string, unknown> = {}): TokenMonitorSnapshot => {
  const parsed = parseTokenMonitorSnapshot(
    JSON.stringify({
      version: 1,
      writtenAt: NOW - 1_000,
      trayIcon: true,
      today: { totalTokens: 100, knownUsd: 1, costComplete: true },
      limits: [],
      liveRate: {
        state: "live",
        reason: null,
        speed: 42.5,
        burn: 2_400,
        activeAgents: 2,
      },
      error: null,
      ...overrides,
    }),
  );
  if (parsed === null) throw new Error("fixture did not parse");
  return parsed;
};

describe("parseTokenMonitorSnapshot", () => {
  it("reads a current snapshot and an older one that has no live rate", () => {
    expect(snapshot().liveRate).toEqual({
      state: "live",
      reason: null,
      speed: 42.5,
      burn: 2_400,
      activeAgents: 2,
    });
    const legacy = parseTokenMonitorSnapshot(
      JSON.stringify({
        version: 1,
        writtenAt: NOW,
        trayIcon: false,
        today: null,
        limits: [],
      }),
    );
    expect(legacy?.liveRate).toBeNull();
    expect(legacy?.error).toBeNull();
  });

  it("rejects a snapshot that is not the plug-in's file", () => {
    expect(parseTokenMonitorSnapshot("not json")).toBeNull();
    expect(parseTokenMonitorSnapshot(JSON.stringify({ ...snapshot(), version: 2 }))).toBeNull();
    expect(
      parseTokenMonitorSnapshot(JSON.stringify({ ...snapshot(), liveRate: { state: "fast" } })),
    ).toBeNull();
    expect(parseTokenMonitorSnapshot(JSON.stringify({ ...snapshot(), error: 5 }))).toBeNull();
  });
});

describe("presentTokenMonitorRate", () => {
  it("uses output tok/s while live and zero while idle", () => {
    expect(presentTokenMonitorRate(snapshot(), NOW)).toEqual({
      status: "measured",
      tokensPerSecond: 42.5,
      burnTokensPerSecond: 40,
    });
    const idle = snapshot({
      liveRate: { state: "idle", reason: null, speed: 80, burn: 9_000, activeAgents: 0 },
    });
    expect(presentTokenMonitorRate(idle, NOW)).toEqual({
      status: "measured",
      tokensPerSecond: 0,
      burnTokensPerSecond: 0,
    });
  });

  it("does not turn sampling, a failure, or a stalled writer into zero", () => {
    const sampling = snapshot({
      liveRate: {
        state: "unavailable",
        reason: "waitingForSample",
        speed: null,
        burn: null,
        activeAgents: 4,
      },
    });
    expect(presentTokenMonitorRate(sampling, NOW).status).toBe("sampling");
    const failed = snapshot({
      error: "Could not read the live rate (timed out)",
      liveRate: {
        state: "unavailable",
        reason: "queryFailed",
        speed: null,
        burn: null,
        activeAgents: null,
      },
    });
    expect(presentTokenMonitorRate(failed, NOW)).toMatchObject({
      status: "unavailable",
      detail: "Could not read the live rate (timed out)",
    });
    const stalled = snapshot({ writtenAt: NOW - TOKEN_MONITOR_RATE_MAX_AGE_MS - 1 });
    expect(presentTokenMonitorRate(stalled, NOW).status).toBe("unavailable");
    expect(presentTokenMonitorRate(null, NOW)).toEqual({ status: "unavailable", detail: null });
  });
});

describe("interpretTokenMonitorForSwarm", () => {
  it("leaves the swarm on its own transcripts only when no snapshot exists", () => {
    expect(interpretTokenMonitorForSwarm(null, NOW)).toEqual({ liveRate: null, source: null });
  });

  it("reports the speedometer's rate, including a measured zero, and not a second source", () => {
    const text = JSON.stringify(snapshot());
    expect(interpretTokenMonitorForSwarm(text, NOW).liveRate).toMatchObject({
      status: "measured",
      tokensPerSecond: 42.5,
    });
    expect(interpretTokenMonitorForSwarm(text, NOW).source).toBeNull();
  });

  it("keeps a stale or unreadable file from being replaced by another rate", () => {
    const stalled = interpretTokenMonitorForSwarm(
      JSON.stringify(snapshot({ writtenAt: NOW - 60_000 })),
      NOW,
    );
    expect(stalled.liveRate?.status).toBe("unavailable");
    expect(stalled.liveRate?.tokensPerSecond).toBeNull();
    expect(stalled.source?.detail).toContain("stopped updating");
    const unapproved = interpretTokenMonitorForSwarm(
      JSON.stringify(snapshot({ writtenAt: NOW - TOKEN_MONITOR_RATE_MAX_AGE_MS - 1 })),
      NOW,
      { awaitingApproval: true },
    );
    expect(unapproved.source?.detail).toContain("approve the new speedometer");
    // An older approved speedometer can keep writing while the new one waits for approval.
    const stillRunning = interpretTokenMonitorForSwarm(JSON.stringify(snapshot()), NOW, {
      awaitingApproval: true,
    });
    expect(stillRunning.liveRate?.status).toBe("measured");
    expect(stillRunning.source?.detail).toContain("approve the new speedometer");
    const broken = interpretTokenMonitorForSwarm("{", NOW);
    expect(broken.liveRate?.status).toBe("unavailable");
    expect(broken.source?.detail).toContain("could not be read");
  });
});

describe("holdLiveRateThroughIdle", () => {
  const idle = (writtenAt: number, activeAgents: number) =>
    snapshot({
      writtenAt,
      liveRate: { state: "idle", reason: null, speed: 0, burn: 0, activeAgents },
    });

  it("keeps the last live rate through a short idle gap while agents are active", () => {
    const live = holdLiveRateThroughIdle(snapshot({ writtenAt: NOW - 10_000 }), null);
    const held = holdLiveRateThroughIdle(idle(NOW, 7), live.memory);
    expect(presentTokenMonitorRate(held.snapshot, NOW)).toMatchObject({
      status: "measured",
      tokensPerSecond: 42.5,
    });
  });

  it("shows idle once the gap outlasts the hold or no agent is active", () => {
    const live = holdLiveRateThroughIdle(snapshot({ writtenAt: NOW - 10_000 }), null);
    const late = idle(NOW - 10_000 + TOKEN_MONITOR_IDLE_HOLD_MS + 1, 7);
    const noAgents = idle(NOW, 0);
    for (const next of [late, noAgents]) {
      expect(
        presentTokenMonitorRate(
          holdLiveRateThroughIdle(next, live.memory).snapshot,
          next.writtenAt,
        ),
      ).toMatchObject({ status: "measured", tokensPerSecond: 0 });
    }
  });
});
