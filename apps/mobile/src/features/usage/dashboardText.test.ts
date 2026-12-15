import { expect, it } from "vite-plus/test";
import { dashboardText } from "./dashboardText";
it("keeps quotas, credits, and the two Grok accounts distinct", () => {
  const observed = "2026-12-14T11:42:00-08:00";
  const view = dashboardText(
    [
      { account: "codex-personal", unit: "weekly_left_pct", value: 48, period: "weekly", observed },
      { account: "codex-personal", unit: "credits", value: 0, period: "balance", observed },
      { account: "claude-personal", unit: "weekly_used_pct", value: 4, period: "weekly", observed },
      {
        account: "grok-personal",
        unit: "tokens",
        value: 3930123456,
        period: "2026-12-01/2026-12-14",
        observed,
      },
      {
        account: "grok-team",
        unit: "tokens",
        value: 2710123456,
        period: "2026-12-01/2026-12-14",
        observed,
      },
    ],
    Date.parse(observed) + 27 * 3600000,
  );
  expect(view.lines).toEqual(["Codex 48% left  ·  Claude 4% used", "Grok  P 3.93B  ·  T 2.71B"]);
  expect(view.details).toContain("0 credits");
  expect(view.details).toContain("2,710,123,456 tokens");
  expect(view.stale).toBe(true);
});

it("keeps source windows separate and never flips the direction of a limit bar", () => {
  const observed = "2026-12-14T10:00:00-08:00";
  const now = Date.parse(observed);
  const rows = [
    { account: "claude-team", unit: "weekly_used_pct", value: 4, period: "weekly", observed },
    { account: "codex-personal", unit: "weekly_left_pct", value: 48, period: "weekly", observed },
    { account: "codex-personal", unit: "credits", value: 0, period: "balance", observed },
    {
      account: "grok-personal",
      unit: "tokens",
      value: 100,
      period: "2026-12-11/2026-12-14",
      observed,
    },
    {
      account: "grok-team",
      unit: "tokens",
      value: 80,
      period: "2026-12-01/2026-12-09",
      observed: "2026-12-09T10:00:00-08:00",
    },
  ] as const;
  const all = dashboardText(rows, now);
  expect(all.limits.map((r) => [r.amount, r.percent])).toEqual([
    ["48% left", 48],
    ["4% used", 4],
  ]);
  expect(all.tokens.map((r) => [r.amount, r.stale])).toEqual([
    ["100", false],
    ["80", true],
  ]);
  const mine = dashboardText(rows, now, "Personal");
  expect(mine.tokens.map((r) => r.period)).toEqual(["Dec 11 – 14, 2026"]);
  expect(mine.credits.map((r) => r.amount)).toEqual(["0 credits"]);
  expect(mine.stale).toBe(false);
  const team = dashboardText(rows, now, "Team");
  expect(team.credits).toHaveLength(0);
  expect(team.stale).toBe(true);
  expect(team.limits.map((r) => r.amount)).toEqual(["4% used"]);
});

it("shows Mac totals separately from Grok and account quotas", () => {
  const common = {
    unit: "tokens",
    observed: "2026-12-14T10:00:00-08:00",
    period: "2026-12-01/2026-12-14",
  } as const;
  const rows = [
    { ...common, account: "codex-mac", value: 1620123456 },
    { ...common, account: "grok-personal", value: 100 },
    { ...common, account: "claude-mac", value: 8310123456 },
    { ...common, account: "grok-team", value: 2710123456 },
    { ...common, account: "codex-personal", unit: "weekly_left_pct", period: "weekly", value: 98 },
  ] as const;
  const now = Date.parse(common.observed);
  const view = dashboardText(rows, now);
  expect(view.lines).toEqual(["Mac  Codex 1.62B  ·  Claude 8.31B", "Grok  P 100  ·  T 2.71B"]);
  expect(view.tokens.map((r) => r.account)).toEqual([
    "codex-mac",
    "claude-mac",
    "grok-personal",
    "grok-team",
  ]);
  expect(view.details).toContain("8,310,123,456 tokens");
  expect(view.details).toContain("98% left");
  expect(dashboardText(rows, now, "Personal").tokens.map((t) => t.name)).toEqual(["Grok"]);
  expect(dashboardText(rows, now, "Team").tokens.map((t) => t.name)).toEqual(["Grok"]);
});

it("keeps reported Codex activity distinct from local totals and Grok", () => {
  const common = {
    unit: "tokens",
    observed: "2026-12-14T16:12:00-08:00",
    period: "2026-12-01/2026-12-12",
  } as const;
  const view = dashboardText(
    [
      { ...common, account: "codex-personal", value: 1640123456 },
      { ...common, account: "codex-mac", value: 1630123456 },
      { ...common, account: "claude-mac", value: 8310123456 },
      { ...common, account: "grok-team", value: 2710123456 },
    ],
    Date.parse(common.observed),
  );
  expect(view.lines).toEqual(["Codex P 1.64B  ·  Claude Mac 8.31B", "Grok  T 2.71B"]);
  expect(view.details).toContain("1,640,123,456 tokens · Dec 1 – 12, 2026");
  expect(view.details).toContain("1,630,123,456 tokens");
});

it("shows Claude cloud only when an account reading exists", () => {
  const observed = "2026-12-14T16:12:00-08:00";
  const now = Date.parse(observed);
  const quota = {
    account: "claude-personal",
    unit: "weekly_used_pct",
    value: 5,
    period: "weekly",
    observed,
  } as const;
  expect(dashboardText([quota], now).awaitingClaude).toBe(true);
  const view = dashboardText(
    [
      quota,
      {
        account: "claude-personal",
        unit: "tokens",
        value: 77,
        period: "2026-12-14/2026-12-14",
        observed,
      },
    ],
    now,
  );
  expect(view.awaitingClaude).toBe(false);
  expect(view.lines).toEqual(["Claude Cloud 77"]);
});

it("shows observed Codex Cloud separately from delayed account usage", () => {
  const observed = "2026-12-14T17:05:26-08:00";
  const rows = [
    {
      account: "codex-cloud",
      unit: "tokens",
      value: 34567,
      period: "2026-12-14/2026-12-14",
      observed,
    },
    {
      account: "codex-personal",
      unit: "tokens",
      value: 1640123456,
      period: "2026-12-01/2026-12-12",
      observed,
    },
  ] as const;
  const view = dashboardText([...rows], Date.parse(observed), "Personal");
  expect(view.lines[0]).toContain("Codex Cloud 34,567");
  expect(view.details).toContain("1,640,123,456");
  expect(dashboardText([...rows], Date.parse(observed), "Team").tokens).toHaveLength(0);
});
