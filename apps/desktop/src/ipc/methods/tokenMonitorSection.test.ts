// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Runs the real plug-in backend against a temporary home.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it, vi } from "vite-plus/test";

import {
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_RELATIVE_PATH,
  parseTokenMonitorSnapshot,
  tokenMonitorMenuItems,
  srLogoClickAction,
} from "./tokenMonitorSection.ts";

const NOW = 1_800_000_000_000;

const speedometer = NodeModule.createRequire(import.meta.url)(
  "../../../../../integrations/token-monitor-speedometer/activity.cjs",
) as {
  activate: (context: object) => {
    call: (method: string) => Promise<unknown>;
    dispose: () => void;
  };
  settleQuery: (
    host: { call: (method: string, query: unknown) => Promise<unknown> },
    query: unknown,
    timeoutMs?: number,
  ) => Promise<{ ok: boolean; error?: string }>;
  liveRateFrom: (result: unknown) => { state: string; speed: number | null; burn: number | null };
  screddyAccountsReading: (input: {
    file: unknown;
    nativeRows: unknown[];
    moduleId: string;
    now: number;
  }) => { status: string; windows: { label: string; usedPercent: number }[]; plan?: string };
  buildSharedSnapshot: (input: {
    now: number;
    trayIcon: boolean;
    today: { totalTokens: number; knownUsd: number | null; costComplete: boolean } | null;
    limits: unknown[];
    liveRate: {
      state: string;
      reason: string | null;
      speed: number | null;
      burn: number | null;
      activeAgents: number | null;
    };
    error: string | null;
  }) => {
    today: { totalTokens: number } | null;
    liveRate: { speed: number | null };
    error: string | null;
  };
};

describe("the Token Speedometer plug-in", () => {
  it("writes a snapshot this menu can read", async () => {
    const plugin = speedometer;
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "screddy-home-"));
    const previous = process.env.T3CODE_HOME;
    process.env.T3CODE_HOME = home;
    const rows = {
      usage: [{ totalTokens: 1_234, cost: { knownUsd: 1.5, completeness: "partial" } }],
      limits: [{ label: "Claude", windows: [{ displayLabel: "Weekly", usedPercent: 37 }] }],
      liveRate: [{ state: "live", reason: null, speed: 42.5, burn: 1200, activeAgents: 3 }],
    };
    const instance = plugin.activate({
      host: {
        call: async (_method: string, query: { resource: keyof typeof rows }) => ({
          availability: "available",
          rows: rows[query.resource],
        }),
      },
    });
    try {
      const file = NodePath.join(home, "userdata", ...SNAPSHOT_RELATIVE_PATH);
      await vi.waitFor(() => expect(NodeFS.existsSync(file)).toBe(true));
      const read = () => parseTokenMonitorSnapshot(NodeFS.readFileSync(file, "utf8"));
      await vi.waitFor(() => expect(read()).not.toBeNull());
      const parsed = read();
      expect(parsed?.today).toEqual({ totalTokens: 1_234, knownUsd: 1.5, costComplete: false });
      expect(parsed?.limits).toEqual([
        { label: "Claude", windows: [{ label: "Weekly", remainingPercent: 63 }] },
      ]);
      expect(parsed?.liveRate).toEqual({
        state: "live",
        reason: null,
        speed: 42.5,
        burn: 1200,
        activeAgents: 3,
      });
      expect(parsed?.error).toBeNull();
      expect(parsed?.trayIcon).toBe(false);

      // Token Monitor drawing the speedometer as its menu-bar icon is shared at once.
      await instance.call("trayShown");
      await vi.waitFor(() => expect(read()?.trayIcon).toBe(true));
    } finally {
      instance.dispose();
      if (previous === undefined) delete process.env.T3CODE_HOME;
      else process.env.T3CODE_HOME = previous;
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  });

  it("turns a hung data query into a timeout and still builds a snapshot", async () => {
    const pending = speedometer.settleQuery(
      { call: () => new Promise(() => {}) },
      { resource: "liveRate" },
      30,
    );
    await expect(pending).resolves.toEqual({ ok: false, error: "timed out" });
    const idle = speedometer.liveRateFrom({
      availability: "available",
      rows: [{ state: "idle", speed: 80, burn: 9000, activeAgents: 0, reason: null }],
    });
    expect(idle).toMatchObject({ state: "idle", speed: 0, burn: 0 });
    const built = speedometer.buildSharedSnapshot({
      now: 10,
      trayIcon: false,
      today: { totalTokens: 5, knownUsd: null, costComplete: false },
      limits: [],
      liveRate: {
        state: "unavailable",
        reason: "queryFailed",
        speed: null,
        burn: null,
        activeAgents: null,
      },
      error: "Could not read the live rate (timed out)",
    });
    expect(built.today?.totalTokens).toBe(5);
    expect(built.liveRate.speed).toBeNull();
    expect(built.error).toContain("timed out");
  });
});

const live = {
  state: "live",
  reason: null,
  speed: 120,
  burn: 6_000,
  activeAgents: 2,
};

const snapshot = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    writtenAt: NOW - 1_000,
    trayIcon: true,
    today: { totalTokens: 174_736_292, knownUsd: 48.73, costComplete: true },
    limits: [
      { label: "Claude", windows: [{ label: "Weekly", remainingPercent: 63.4 }] },
      { label: "Grok", windows: [{ label: "Weekly", remainingPercent: 46 }] },
    ],
    liveRate: live,
    error: null,
    ...overrides,
  });

const labels = (items: ReturnType<typeof tokenMonitorMenuItems>) =>
  items.map((item) => (item.type === "separator" ? "---" : item.label));

describe("the Screddy accounts cards", () => {
  const account = (name: string, email: string, usedPercent: number) => ({
    provider: "cursor",
    name,
    email,
    plan: "Ultra",
    windows: [
      { kind: "weekly", label: "Weekly", usedPercent, resetsAt: null },
      { kind: "other", label: "Bonus", usedPercent: 1, resetsAt: null },
    ],
  });
  const file = {
    writtenAt: NOW - 60_000,
    accounts: [
      account("Cursor TMN", "Shawn@Work.test", 5),
      account("Cursor Personal", "me@home.test", 22),
    ],
  };
  const read = (overrides: object = {}) =>
    speedometer.screddyAccountsReading({
      file,
      nativeRows: [{ provider: "cursor", accountEmail: "shawn@work.test" }],
      moduleId: "cursor",
      now: NOW,
      ...overrides,
    });

  it("shows only the Screddy accounts Token Monitor does not already show", () => {
    expect(read()).toEqual({
      status: "ok",
      plan: "Ultra",
      windows: [{ kind: "weekly", label: "Cursor Personal · Weekly", usedPercent: 22, span: 2 }],
    });
  });

  it("groups Cursor and Grok by whose account it is, even when Token Monitor shows one itself", () => {
    const grouped = [
      account("Cursor Personal", "me@Gmail.com", 5),
      account("Cursor TMN", "admin@work.test", 69),
      { ...account("Grok", "me@gmail.com", 7), provider: "grok" },
      { ...account("Grok TMN", "Admin@Work.test", 68), provider: "grok" },
      { ...account("Claude", "admin@work.test", 1), provider: "claude" },
      { ...account("No email", "", 1), email: null },
    ];
    const labels = (moduleId: string) =>
      read({
        moduleId,
        nativeRows: [{ provider: "cursor", accountEmail: "me@gmail.com" }],
        file: { ...file, accounts: grouped },
      }).windows.map((w) => w.label);
    expect(labels("work")).toEqual(["Cursor TMN · Weekly", "Grok TMN · Weekly"]);
    expect(labels("personal")).toEqual([
      "Cursor Personal · Weekly",
      "Grok · Weekly",
      "No email · Weekly",
    ]);
    const personalOnly = { ...file, accounts: [account("Cursor Personal", "me@gmail.com", 5)] };
    expect(read({ moduleId: "work", file: personalOnly }).status).toBe("notConfigured");
  });

  it("waits when Screddy has not written recently, and has nothing for another tool", () => {
    expect(read({ file: { ...file, writtenAt: NOW - 60 * 60_000 } }).status).toBe("unavailable");
    expect(read({ file: null }).status).toBe("unavailable");
    expect(read({ moduleId: "codex" })).toEqual({ status: "notConfigured", windows: [] });
    expect(read({ nativeRows: [] }).windows).toHaveLength(2);
    // Cursor's model and overall pools often match; an older Screddy build still sends both.
    const pools = {
      ...account("Cursor TMN", "tmn@work.test", 0),
      windows: [
        { kind: "monthly", label: "Overall", usedPercent: 69, resetsAt: "2026-12-05T00:00:00Z" },
        {
          kind: "monthly",
          label: "Cursor Models",
          usedPercent: 69,
          resetsAt: "2026-12-05T00:00:00Z",
        },
        { kind: "monthly", label: "API Models", usedPercent: 69, resetsAt: "2026-12-05T00:00:00Z" },
        { kind: "weekly", label: "Weekly", usedPercent: 69, resetsAt: "2026-12-05T00:00:00Z" },
      ],
    };
    expect(
      read({ nativeRows: [], file: { ...file, accounts: [pools] } }).windows.map((w) => w.label),
    ).toEqual(["Cursor TMN · Cursor Models", "Cursor TMN · API Models", "Cursor TMN · Weekly"]);
    const labels = (...names: string[]) =>
      read({
        nativeRows: [],
        file: {
          ...file,
          accounts: [
            {
              ...pools,
              windows: names.map((label) => ({ kind: "monthly", label, usedPercent: 69 })),
            },
          ],
        },
      }).windows.map((w) => w.label);
    expect(labels(" overall ", "Cursor Models")).toEqual(["Cursor TMN · Cursor Models"]);
    expect(labels("Overall", " ")).toEqual(["Cursor TMN · Overall"]);
    const devin = {
      ...account("Devin", "", 1),
      provider: "devin",
      email: null,
      plan: "Free",
      windows: [{ kind: "daily", label: "Daily", usedPercent: 2, resetsAt: null }],
    };
    expect(read({ moduleId: "devin", file: { ...file, accounts: [devin] } }).windows).toEqual([
      { kind: "daily", label: "Devin · Daily", usedPercent: 2, span: 2 },
    ]);
  });
});

describe("parseTokenMonitorSnapshot", () => {
  it("reads the snapshot the Token Monitor plug-in writes", () => {
    const parsed = parseTokenMonitorSnapshot(snapshot());
    expect(parsed?.today?.totalTokens).toBe(174_736_292);
    expect(parsed?.limits.map((provider) => provider.label)).toEqual(["Claude", "Grok"]);
  });

  it("rejects anything that is not that snapshot", () => {
    expect(parseTokenMonitorSnapshot("not json")).toBeNull();
    expect(parseTokenMonitorSnapshot(snapshot({ version: 2 }))).toBeNull();
    expect(parseTokenMonitorSnapshot(snapshot({ writtenAt: "yesterday" }))).toBeNull();
    expect(parseTokenMonitorSnapshot(snapshot({ trayIcon: "yes" }))).toBeNull();
    expect(
      parseTokenMonitorSnapshot(
        snapshot({ limits: [{ label: "Claude", windows: [{ label: "Weekly" }] }] }),
      ),
    ).toBeNull();
  });
});

describe("tokenMonitorMenuItems", () => {
  const open = vi.fn();

  it("adds nothing when Token Monitor is not installed", () => {
    expect(
      tokenMonitorMenuItems(
        {
          installed: false,
          snapshot: parseTokenMonitorSnapshot(snapshot()),
          awaitingApproval: false,
        },
        NOW,
        open,
      ),
    ).toEqual([]);
  });

  it("shows today's tokens and cost and every plan window", () => {
    const items = tokenMonitorMenuItems(
      { installed: true, snapshot: parseTokenMonitorSnapshot(snapshot()), awaitingApproval: false },
      NOW,
      open,
    );
    expect(labels(items)).toEqual([
      "---",
      "Token Monitor",
      "Output · 120 tok/s",
      "Today · 175M tokens · $48.73",
      "Claude Weekly · 63% left",
      "Grok Weekly · 46% left",
      "Open Token Monitor…",
    ]);
    expect(items.filter((item) => item.enabled === false).map((item) => item.label)).toEqual([
      "Token Monitor",
      "Output · 120 tok/s",
      "Today · 175M tokens · $48.73",
      "Claude Weekly · 63% left",
      "Grok Weekly · 46% left",
    ]);
    items.at(-1)?.click?.(undefined as never, undefined, undefined as never);
    expect(open).toHaveBeenCalledOnce();
  });

  it("does not show expired totals or limits when the live snapshot is fresh", () => {
    const items = tokenMonitorMenuItems(
      {
        installed: true,
        awaitingApproval: false,
        snapshot: parseTokenMonitorSnapshot(
          snapshot({
            todayObservedAt: NOW - SNAPSHOT_MAX_AGE_MS - 1,
            limitsObservedAt: NOW - SNAPSHOT_MAX_AGE_MS - 1,
          }),
        ),
      },
      NOW,
      open,
    );
    expect(labels(items)).toContain("Output · 120 tok/s");
    expect(labels(items).some((label) => label?.startsWith("Today ·"))).toBe(false);
    expect(labels(items).some((label) => label?.includes("% left"))).toBe(false);
  });

  it("marks a partial cost and leaves an unknown cost out", () => {
    const partial = tokenMonitorMenuItems(
      {
        installed: true,
        awaitingApproval: false,
        snapshot: parseTokenMonitorSnapshot(
          snapshot({ today: { totalTokens: 1_200, knownUsd: 3.5, costComplete: false } }),
        ),
      },
      NOW,
      open,
    );
    expect(labels(partial)).toContain("Today · 1.20K tokens · $3.50+");
    const unknown = tokenMonitorMenuItems(
      {
        installed: true,
        awaitingApproval: false,
        snapshot: parseTokenMonitorSnapshot(
          snapshot({ today: { totalTokens: 1_200, knownUsd: null, costComplete: false } }),
        ),
      },
      NOW,
      open,
    );
    expect(labels(unknown)).toContain("Today · 1.20K tokens");
  });

  it("shows Sampling instead of zero while Token Monitor has no sample yet", () => {
    const sampling = parseTokenMonitorSnapshot(
      snapshot({
        liveRate: {
          state: "unavailable",
          reason: "waitingForSample",
          speed: null,
          burn: null,
          activeAgents: 4,
        },
      }),
    );
    expect(
      labels(
        tokenMonitorMenuItems(
          { installed: true, snapshot: sampling, awaitingApproval: false },
          NOW,
          open,
        ),
      ),
    ).toContain("Output · Sampling");
  });

  it("keeps today's totals when the rate writer has stalled, and says the speedometer stopped", () => {
    const stalled = parseTokenMonitorSnapshot(snapshot({ writtenAt: NOW - 30_000 }));
    expect(
      labels(
        tokenMonitorMenuItems(
          { installed: true, snapshot: stalled, awaitingApproval: false },
          NOW,
          open,
        ),
      ),
    ).toEqual([
      "---",
      "Token Monitor",
      "The speedometer stopped updating. Allow it to run in the background, or restart it from Token Monitor's plug-ins.",
      "Today · 175M tokens · $48.73",
      "Claude Weekly · 63% left",
      "Grok Weekly · 46% left",
      "Open Token Monitor…",
    ]);
    const blocked = { installed: true, snapshot: stalled, awaitingApproval: true };
    expect(labels(tokenMonitorMenuItems(blocked, NOW, open))[2]).toBe(
      "Token Monitor is waiting for you to approve the new speedometer version. Approve it in Token Monitor's plug-ins.",
    );
    const freshButOld = {
      installed: true,
      snapshot: parseTokenMonitorSnapshot(snapshot()),
      awaitingApproval: true,
    };
    const freshLabels = labels(tokenMonitorMenuItems(freshButOld, NOW, open));
    expect(freshLabels.some((label) => label?.startsWith("Output · "))).toBe(true);
    expect(freshLabels).toContain(
      "Token Monitor is waiting for you to approve the new speedometer version. Approve it in Token Monitor's plug-ins.",
    );
    const nothingRecent = { installed: true, snapshot: null, awaitingApproval: true };
    expect(labels(tokenMonitorMenuItems(nothingRecent, NOW, open))[2]).toBe(
      "Token Monitor is waiting for you to approve the new speedometer version. Approve it in Token Monitor's plug-ins.",
    );
  });

  it("never shows old numbers as current", () => {
    const stale = parseTokenMonitorSnapshot(snapshot({ writtenAt: NOW - SNAPSHOT_MAX_AGE_MS - 1 }));
    for (const state of [
      { installed: true, snapshot: stale, awaitingApproval: false },
      { installed: true, snapshot: null, awaitingApproval: false },
    ]) {
      expect(labels(tokenMonitorMenuItems(state, NOW, open))).toEqual([
        "---",
        "Token Monitor",
        "No recent numbers from Token Monitor. Allow the speedometer to run in the background, or restart it from Token Monitor's plug-ins.",
        "Open Token Monitor…",
      ]);
    }
  });
});

describe("srLogoClickAction", () => {
  it("opens Token Monitor's panel when the SR logo is clicked and Token Monitor is installed", () => {
    expect(srLogoClickAction(true, "left")).toBe("open-token-monitor");
  });

  it("opens Screddy's menu on a right-click, or on any click without Token Monitor", () => {
    expect(srLogoClickAction(true, "right")).toBe("menu");
    expect(srLogoClickAction(false, "left")).toBe("menu");
    expect(srLogoClickAction(false, "right")).toBe("menu");
  });
});
