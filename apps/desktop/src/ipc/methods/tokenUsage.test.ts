// @effect-diagnostics nodeBuiltinImport:off -- Reads the speedometer's write interval to match the tray.
import * as NodeFS from "node:fs";

import type {
  DesktopTokenUsagePeriod,
  DesktopTokenUsageSummary,
  SwarmAgent,
  SwarmSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

const { trays, FakeTray } = vi.hoisted(() => {
  const trays: { title: string; destroyed: boolean }[] = [];
  class FakeTray {
    title = "";
    destroyed = false;
    constructor() {
      trays.push(this);
    }
    on() {}
    setToolTip() {}
    setTitle(title: string) {
      this.title = title;
    }
    destroy() {
      this.destroyed = true;
    }
  }
  return { trays, FakeTray };
});
vi.mock("electron", () => ({
  Tray: FakeTray,
  nativeImage: { createFromPath: () => ({ resize: () => ({ isEmpty: () => false }) }) },
}));

import { formatSwarmRate, buildSwarmView } from "@t3tools/shared/agentSwarm";
import {
  ACTIVE_THROUGHPUT_REFRESH_MS,
  interpretTokenMonitorForSwarm,
  presentTokenMonitorRate,
  parseTokenMonitorSnapshot,
  type PresentedTokenRate,
} from "@t3tools/shared/tokenMonitorSnapshot";

import {
  TOKEN_MONITOR_OPEN_ARGS,
  accountUsageShowsMeter,
  compactCount,
  startTokenUsageTray,
  usageMenuTemplate,
  usageTrayTitle,
  usageTrayTooltip,
} from "./tokenUsage.ts";

const period = (totalTokens: number): DesktopTokenUsagePeriod => ({
  totalTokens,
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  costUsd: null,
});
const summary = (tokensPerMinute?: number): DesktopTokenUsageSummary => ({
  today: period(2_730_000_000),
  week: period(0),
  month: period(0),
  providers: [],
  records: 0,
  sessions: 0,
  isPartial: false,
  hasUnpricedUsage: false,
  ...(tokensPerMinute === undefined ? {} : { tokensPerMinute }),
});

const measured = (tokensPerSecond: number): PresentedTokenRate => ({
  status: "measured",
  tokensPerSecond,
  burnTokensPerSecond: null,
});
const sampling: PresentedTokenRate = { status: "sampling" };
const unavailable: PresentedTokenRate = { status: "unavailable", detail: null };

describe("usageTrayTooltip", () => {
  it("shows today's tokens and the same active throughput as the title", () => {
    expect(usageTrayTooltip({ loading: true, summary: null }, unavailable)).toBe(
      "Screddy Token Usage · n/a",
    );
    expect(usageTrayTooltip({ loading: false, summary: summary() }, sampling)).toBe(
      "2.73B tokens · Sampling",
    );
    expect(usageTrayTooltip({ loading: false, summary: summary() }, measured(120))).toBe(
      "2.73B tokens · 120 tok/s",
    );
    expect(usageTrayTooltip({ loading: false, summary: summary() }, measured(0))).toBe(
      "2.73B tokens · 0 tok/s",
    );
  });
});

describe("usageTrayTitle", () => {
  it("uses tok/s, including a measured zero, and n/a or Sampling when there is no measurement", () => {
    expect(usageTrayTitle(unavailable)).toBe("n/a");
    expect(usageTrayTitle(sampling)).toBe("Sampling");
    expect(usageTrayTitle(measured(0))).toBe("0 tok/s");
    expect(usageTrayTitle(measured(4.25))).toBe("4.3 tok/s");
    expect(usageTrayTitle(measured(4_400))).toBe("4.4k tok/s");
  });
});

const NOW = 1_800_000_000_000;

const runningAgent = {
  key: "cursor:c",
  kind: "session",
  state: "running",
  provider: "cursor",
  sessionId: "c",
  parentSessionId: null,
  model: "composer-2.5",
  cwd: "/work",
  startedAt: "2026-11-30T07:00:00.000Z",
  lastActivityAt: "2026-11-30T07:29:50.000Z",
  outputTokensPerSecond: null,
  burnTokensPerSecond: null,
  sessionTokens: null,
} satisfies SwarmAgent;

describe("menu bar and Agent Swarm", () => {
  it("re-reads on one interval, the same one the speedometer writes", () => {
    const plugin = NodeFS.readFileSync(
      new URL(
        "../../../../../integrations/token-monitor-speedometer/activity.cjs",
        import.meta.url,
      ),
      "utf8",
    );
    expect(plugin).toContain(`const snapshotEveryMs = ${ACTIVE_THROUGHPUT_REFRESH_MS}`);
    expect(ACTIVE_THROUGHPUT_REFRESH_MS).toBe(2_000);
  });

  it("render the same active throughput for one snapshot", () => {
    const raw = {
      version: 1,
      writtenAt: NOW - 1_000,
      trayIcon: true,
      today: null,
      limits: [],
      error: null,
      liveRate: { state: "live", reason: null, speed: 4_400, burn: 1_200, activeAgents: 4 },
    };
    const text = JSON.stringify(raw);
    const presented = presentTokenMonitorRate(parseTokenMonitorSnapshot(text), NOW);
    const swarm = buildSwarmView(
      {
        readAt: "2026-11-30T07:30:00.000Z",
        windowMs: 30_000,
        agents: [runningAgent],
        routes: [],
        sources: [],
        liveRate: interpretTokenMonitorForSwarm(text, NOW).liveRate,
      } satisfies SwarmSnapshot,
      [],
    );
    const tray = usageTrayTitle(presented);
    const sidebar = formatSwarmRate(swarm.rateStatus, swarm.outputTokensPerSecond);
    expect(tray).toBe("4.4k tok/s");
    expect(sidebar).toBe(tray);
    expect(swarm.running).toBe(1);
    expect(presented).toMatchObject({ status: "measured", tokensPerSecond: 4_400 });
  });

  it("stays identical when the rate is idle, sampling, or missing", () => {
    const cases: PresentedTokenRate[] = [measured(0), sampling, unavailable];
    for (const presented of cases) {
      const swarm = buildSwarmView(
        {
          readAt: "2026-11-30T07:30:00.000Z",
          windowMs: 30_000,
          agents: [runningAgent],
          routes: [],
          sources: [],
          liveRate:
            presented.status === "unavailable"
              ? {
                  status: "unavailable",
                  tokensPerSecond: null,
                  burnTokensPerSecond: null,
                  reason: null,
                }
              : {
                  status: presented.status,
                  tokensPerSecond:
                    presented.status === "measured" ? presented.tokensPerSecond : null,
                  burnTokensPerSecond: presented.status === "measured" ? 0 : null,
                  reason: null,
                },
        } satisfies SwarmSnapshot,
        [],
      );
      expect(formatSwarmRate(swarm.rateStatus, swarm.outputTokensPerSecond)).toBe(
        usageTrayTitle(presented),
      );
    }
  });
});

describe("one SR meter in the menu bar", () => {
  it.each([
    { name: "never written", writtenAt: null, shows: false },
    { name: "just written", writtenAt: NOW - 5_000, shows: true },
    { name: "left behind by an app that quit", writtenAt: NOW - 30_000, shows: false },
  ])("Account Usage's reading $name", ({ writtenAt, shows }) => {
    expect(accountUsageShowsMeter(writtenAt, NOW)).toBe(shows);
  });

  it("stays out while Account Usage shows a meter and returns with the current text", () => {
    trays.length = 0;
    const tray = startTokenUsageTray("logo.png", { open() {}, refresh() {} }, false)!;
    tray.update({ loading: false, summary: summary() });
    expect(trays).toHaveLength(0);
    tray.setVisible(true);
    tray.setVisible(true);
    expect(trays).toMatchObject([{ title: "n/a", destroyed: false }]);
    tray.setVisible(false);
    expect(trays).toMatchObject([{ destroyed: true }]);
  });
});

describe("compactCount", () => {
  it("uses two significant digits and one unit letter", () => {
    expect(compactCount(0)).toBe("0");
    expect(compactCount(999)).toBe("999");
    expect(compactCount(999.6)).toBe("1K");
    expect(compactCount(1_000)).toBe("1K");
    expect(compactCount(1_250)).toBe("1.3K");
    expect(compactCount(950_000)).toBe("950K");
    expect(compactCount(999_600)).toBe("1M");
    expect(compactCount(4_420_000)).toBe("4.4M");
    expect(compactCount(12_345_678)).toBe("12M");
    expect(compactCount(2_730_000_000)).toBe("2.7B");
    expect(compactCount(Number.NaN)).toBe("0");
  });
});

describe("TOKEN_MONITOR_OPEN_ARGS", () => {
  it("relaunches Token Monitor with --show-popover, since tray mode ignores plain activation", () => {
    expect(TOKEN_MONITOR_OPEN_ARGS).toEqual([
      "-n",
      "-b",
      "com.javis.tokenmonitor",
      "--args",
      "--show-popover",
    ]);
  });
});

describe("usageMenuTemplate", () => {
  it("puts the Token Monitor section above Refresh and Open Usage", () => {
    const actions = { open: () => {}, refresh: () => {} };
    const tokenMonitor = [
      { type: "separator" as const },
      { label: "Token Monitor", enabled: false },
    ];
    const labels = usageMenuTemplate({ loading: false, summary: summary() }, actions, tokenMonitor)
      .slice(-5)
      .map((item) => item.label ?? item.type);
    expect(labels).toEqual([
      "separator",
      "Token Monitor",
      "separator",
      "Refresh",
      "Open Usage in Screddy…",
    ]);
  });
});
