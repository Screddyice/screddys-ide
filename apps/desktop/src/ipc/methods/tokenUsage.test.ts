import type { DesktopTokenUsagePeriod, DesktopTokenUsageSummary } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import {
  TOKEN_MONITOR_OPEN_ARGS,
  compactCount,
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

describe("usageTrayTooltip", () => {
  it("shows today's tokens and, once measured, the throughput", () => {
    expect(usageTrayTooltip({ loading: true, summary: null })).toBe("Screddy Token Usage");
    expect(usageTrayTooltip({ loading: false, summary: summary() })).toBe("2.73B tokens");
    expect(usageTrayTooltip({ loading: false, summary: summary(1_200_000) })).toBe(
      "2.73B tokens · 1.20M/min",
    );
    expect(usageTrayTooltip({ loading: false, summary: summary(0) })).toBe("2.73B tokens · 0/min");
  });
});

describe("usageTrayTitle", () => {
  it("shows only the compact throughput beside the logo, once it is measured", () => {
    expect(usageTrayTitle({ loading: true, summary: null })).toBe("");
    expect(usageTrayTitle({ loading: false, summary: summary() })).toBe("");
    expect(usageTrayTitle({ loading: false, summary: summary(4_420_000) })).toBe("4.4M/m");
    expect(usageTrayTitle({ loading: false, summary: summary(1_200_000) })).toBe("1.2M/m");
    expect(usageTrayTitle({ loading: false, summary: summary(0) })).toBe("0/m");
  });

  it("stays short enough to keep the item out of the menu bar overflow", () => {
    for (const rate of [0, 7, 999, 9_960, 99_500, 999_600, 4_420_000, 12_345_678, 9.99e11, 5e13]) {
      expect(usageTrayTitle({ loading: false, summary: summary(rate) }).length).toBeLessThanOrEqual(
        6,
      );
    }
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
