import {
  EnvironmentId,
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type UsageSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildDesktopUsageSnapshot, limitAccounts } from "./desktopUsageSnapshot";

const today = UsageDay.make("2026-11-22");
const earlier = UsageDay.make("2026-11-16");
const month = UsageDay.make("2026-11-01");
const summary: UsageSummary = {
  contractVersion: USAGE_CONTRACT_VERSION,
  readAt: "2026-11-22T22:00:00Z",
  timeZone: "America/Los_Angeles",
  sinceDay: month,
  untilDay: today,
  scanDurationMs: 0,
  pricing: { status: "cached", source: "test", fetchedAt: null, knownModels: 1 },
  sources: [
    {
      fingerprint: {
        provider: "codex",
        hostId: "host",
        resolvedHomePath: "/test",
        volumeId: "dev:1",
      },
      status: "ok",
      scannedFiles: 3,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    },
  ],
  buckets: [today, earlier, month].map((day) => ({
    day,
    provider: "codex",
    model: "test-model",
    totals: {
      uncachedInputTokens: 30,
      cachedInputTokens: 15,
      cacheCreationTokens: 5,
      outputTokens: 30,
      reasoningTokens: 10,
    },
    costUsd: 0.5,
    costSource: "modelPriced",
    cacheSavingsUsd: 0,
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
  })),
};

describe("desktop usage menu", () => {
  it("deduplicates paired routes and counts reasoning inside output", () => {
    const read = (id: string) => ({
      environmentId: EnvironmentId.make(id),
      label: id,
      isPending: false,
      canReadDiagnostics: true,
      isConnected: true,
      error: null,
      summary,
    });
    const result = buildDesktopUsageSnapshot(
      [read("mac"), read("alternate-route")],
      today,
      earlier,
    );
    expect(result?.today).toMatchObject({ totalTokens: 80, outputTokens: 30, reasoningTokens: 10 });
    expect(result?.week.totalTokens).toBe(160);
    expect(result?.month.totalTokens).toBe(240);
    expect(result?.month.costUsd).toBe(1.5);
    expect(result?.sessions).toBe(1);
    expect(result?.providers[0]?.models[0]?.label).toBe("test-model");
  });
  it("lists the most-used provider and model first and names each provider's plan", () => {
    const heavier = summary.buckets.flatMap((bucket) => [
      { ...bucket, provider: "claude" as const, model: "claude-small" },
      {
        ...bucket,
        provider: "claude" as const,
        model: "claude-big",
        totals: { ...bucket.totals, outputTokens: 3_000 },
      },
    ]);
    const result = buildDesktopUsageSnapshot(
      [
        {
          environmentId: EnvironmentId.make("mac"),
          label: "mac",
          isPending: false,
          canReadDiagnostics: true,
          isConnected: true,
          error: null,
          summary: {
            ...summary,
            sources: [
              ...summary.sources,
              ...summary.sources.map((source) => ({
                ...source,
                fingerprint: { ...source.fingerprint, provider: "claude" as const },
              })),
            ],
            buckets: [...summary.buckets, ...heavier],
          },
        },
      ],
      today,
      earlier,
      new Map([
        ["claude", "Claude Ultra Subscription"],
        // "Codex account" names no plan, so it shows none rather than "account".
        ["codex", "Codex account"],
      ]),
    );
    expect(result?.providers.map(({ label, plan }) => [label, plan])).toEqual([
      ["Claude Code", "Ultra"],
      ["Codex", undefined],
    ]);
    expect(result?.providers[0]?.models.map(({ label }) => label)).toEqual([
      "claude-big",
      "claude-small",
    ]);
    expect(result?.topModel?.label).toBe("claude-big");
  });
});

describe("limitAccounts", () => {
  const cursor = (displayName: string, email: string, extra: object = {}) => ({
    driver: "cursor",
    displayName,
    auth: { status: "authenticated", label: "Cursor Ultra", email },
    usageLimits: {
      windows: [
        {
          kind: "monthly" as const,
          label: "Monthly",
          usedPercent: 22,
          resetsAt: "2026-12-03T00:00:00.000Z",
        },
      ],
    },
    ...extra,
  });

  it("lists each signed-in account with limits once, including a second login of one tool", () => {
    const accounts = limitAccounts(
      new Map([
        [
          "mac",
          [
            cursor("Cursor TMN", "shawn@work.test", {
              usageLimits: {
                windows: [
                  {
                    kind: "monthly" as const,
                    label: "Cursor Models",
                    usedPercent: 22,
                    resetsAt: "2026-12-03T00:00:00.000Z",
                  },
                  {
                    kind: "monthly" as const,
                    label: "Overall",
                    usedPercent: 22,
                    resetsAt: "2026-12-03T00:00:00.000Z",
                  },
                  {
                    kind: "monthly" as const,
                    label: "API Models",
                    usedPercent: 22,
                    resetsAt: "2026-12-03T00:00:00.000Z",
                  },
                  {
                    kind: "monthly" as const,
                    label: "Auto",
                    usedPercent: 5,
                    resetsAt: "2026-12-03T00:00:00.000Z",
                  },
                  {
                    kind: "weekly" as const,
                    label: "Weekly",
                    usedPercent: 22,
                    resetsAt: "2026-12-03T00:00:00.000Z",
                  },
                ],
              },
            }),
            cursor("Cursor Personal", "me@home.test"),
            cursor("Signed out", "gone@home.test", { auth: { status: "unauthenticated" } }),
            cursor("Unreadable", "x@home.test", {
              usageLimits: {
                windows: [{ kind: "weekly" as const, label: "Weekly", usedPercent: 1 }],
                unavailable: {},
              },
            }),
            { driver: "opencode", auth: { status: "authenticated" }, usageLimits: { windows: [] } },
            {
              driver: "claudeAgent",
              displayName: "Claude",
              auth: { status: "authenticated", label: "Claude Max" },
              usageLimits: {
                windows: [
                  { kind: "weekly" as const, label: "Weekly", usedPercent: 0 },
                  { kind: "weekly" as const, label: "Fable Weekly", usedPercent: 0 },
                  { kind: "session" as const, label: "Session", usedPercent: 0 },
                ],
              },
            },
            {
              driver: "acpRegistry",
              displayName: "Devin",
              iconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg",
              auth: { status: "authenticated", label: "Devin Free" },
              usageLimits: {
                windows: [
                  { kind: "weekly" as const, label: "Weekly", usedPercent: 1 },
                  {
                    kind: "other" as const,
                    label: "Daily",
                    usedPercent: 3,
                    windowDurationMins: 1440,
                  },
                ],
              },
            },
            {
              driver: "acpRegistry",
              displayName: "Other agent",
              iconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg",
              auth: { status: "authenticated" },
              usageLimits: {
                windows: [{ kind: "weekly" as const, label: "Weekly", usedPercent: 9 }],
              },
            },
          ],
        ],
        ["remote", [cursor("Cursor Personal", "me@home.test")]],
      ]),
    );
    expect(accounts).toEqual([
      {
        provider: "cursor",
        name: "Cursor TMN",
        email: "shawn@work.test",
        plan: "Ultra",
        // Only an Overall that repeats a named pool is dropped; named pools stay even when they match.
        windows: [
          {
            kind: "monthly",
            label: "Cursor Models",
            usedPercent: 22,
            resetsAt: "2026-12-03T00:00:00.000Z",
          },
          {
            kind: "monthly",
            label: "API Models",
            usedPercent: 22,
            resetsAt: "2026-12-03T00:00:00.000Z",
          },
          { kind: "monthly", label: "Auto", usedPercent: 5, resetsAt: "2026-12-03T00:00:00.000Z" },
          // A window of another kind stays even at the same use and reset.
          {
            kind: "weekly",
            label: "Weekly",
            usedPercent: 22,
            resetsAt: "2026-12-03T00:00:00.000Z",
          },
        ],
      },
      {
        provider: "cursor",
        name: "Cursor Personal",
        email: "me@home.test",
        plan: "Ultra",
        windows: [
          {
            kind: "monthly",
            label: "Monthly",
            usedPercent: 22,
            resetsAt: "2026-12-03T00:00:00.000Z",
          },
        ],
      },
      {
        provider: "claude",
        name: "Claude",
        email: null,
        plan: "Max",
        // Only Cursor pools collapse: matching windows of other providers all stay.
        windows: [
          { kind: "weekly", label: "Weekly", usedPercent: 0, resetsAt: null },
          { kind: "weekly", label: "Fable Weekly", usedPercent: 0, resetsAt: null },
          { kind: "session", label: "Session", usedPercent: 0, resetsAt: null },
        ],
      },
      {
        provider: "devin",
        name: "Devin",
        email: null,
        plan: "Free",
        // A one-day window goes out as "daily", which Token Monitor shows under its own label.
        windows: [
          { kind: "weekly", label: "Weekly", usedPercent: 1, resetsAt: null },
          { kind: "daily", label: "Daily", usedPercent: 3, resetsAt: null },
        ],
      },
    ]);
  });
});
