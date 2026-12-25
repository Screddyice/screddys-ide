import type { DashboardReading } from "@t3tools/contracts";

export const profiles = ["All", "Personal", "Team"] as const;
export type Profile = (typeof profiles)[number];

const number = new Intl.NumberFormat("en-US");
const compact = (n: number) =>
  n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : number.format(n);
const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const clock = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// Dashboard dates are calendar boundaries, independent of the phone's current time zone.
function tokenPeriod(period: string) {
  const [first, last] = period.split("/");
  if (!first || !last) return period;
  const start = Date.parse(first + "T00:00:00Z");
  const end = Date.parse(last + "T00:00:00Z");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return period;
  if (start === end) return dateFormat.format(start);
  const a = dateFormat.format(start);
  const b = dateFormat.format(end);
  if (first.slice(0, 4) !== last.slice(0, 4)) return a + " – " + b;
  return a.split(",")[0] + " – " + (first.slice(0, 7) === last.slice(0, 7) ? b.slice(4) : b);
}

function present(row: DashboardReading, now: number) {
  const [provider, profile] = row.account.split("-");
  const name =
    row.account === "codex-cloud"
      ? "Codex Cloud · observed"
      : provider === "codex"
        ? "Codex"
        : provider === "claude"
          ? "Claude"
          : "Grok";
  const scope = profile === "mac" ? "Mac" : profile === "team" ? "Team" : "Personal";
  const time = Date.parse(row.observed);
  const age = now - time;
  const stale = !Number.isFinite(age) || age > 26 * 3600_000 || age < -60_000;
  const suffix = {
    weekly_left_pct: "% left",
    weekly_used_pct: "% used",
    tokens: "",
    credits: " credits",
  }[row.unit];
  return {
    account: row.account,
    value: row.value,
    name,
    scope,
    provider: provider === "claude" ? "claudeAgent" : provider,
    unit: row.unit,
    amount: number.format(row.value) + suffix,
    short: compact(row.value),
    percent: row.unit === "weekly_left_pct" || row.unit === "weekly_used_pct" ? row.value : null,
    period:
      row.unit === "tokens"
        ? tokenPeriod(row.period)
        : row.unit === "credits"
          ? "Balance"
          : "Weekly",
    time: Number.isFinite(time) ? clock.format(time) : "Unknown time",
    stale,
  };
}

export function dashboardText(
  rows: readonly DashboardReading[],
  now: number,
  profile: Profile = "All",
) {
  const order = ["Mac", "Personal", "Team"];
  const visible = rows
    .map((r) => present(r, now))
    .filter((r) => profile === "All" || r.scope === profile)
    .sort(
      (a, b) =>
        order.indexOf(a.scope) - order.indexOf(b.scope) ||
        Number(a.name === "Claude") - Number(b.name === "Claude"),
    );
  const limits = visible.filter((r) => r.percent !== null);
  const tokens = visible.filter((r) => r.unit === "tokens");
  const credits = visible.filter((r) => r.unit === "credits");
  const weekly = limits.map((r) => r.name + (r.scope === "Team" ? " T" : "") + " " + r.amount);
  const local = tokens.filter((r) => r.scope === "Mac").map((r) => r.name + " " + r.short);
  const cloud = tokens.find((r) => r.account === "codex-cloud");
  const account = cloud ?? tokens.find((r) => r.account === "codex-personal");
  const claudeMac = tokens.find((r) => r.account === "claude-mac");
  const claudeCloud = tokens.find((r) => r.account === "claude-personal");
  const label = cloud ? "Codex Cloud " : "Codex P ";
  const top = claudeCloud
    ? (account ? label + account.short + "  ·  " : "") + "Claude Cloud " + claudeCloud.short
    : account
      ? label + account.short + (claudeMac ? "  ·  Claude Mac " + claudeMac.short : "")
      : local.length
        ? "Mac  " + local.join("  ·  ")
        : weekly.join("  ·  ");
  const totals = tokens
    .filter((r) => r.name === "Grok")
    .map((r) => r.scope.slice(0, 1) + " " + r.short);
  const lines = [top, totals.length ? "Grok  " + totals.join("  ·  ") : ""].filter(Boolean);
  const details = visible.map(
    (r) =>
      r.name +
      " · " +
      r.scope +
      "\n" +
      r.amount +
      (r.unit === "tokens" ? " tokens" : "") +
      " · " +
      r.period +
      "\n" +
      (r.stale ? "Stale · " : "") +
      r.time,
  );
  return {
    lines: lines.length ? lines : credits.map((r) => r.name + " " + r.scope + " · " + r.amount),
    awaitingClaude: !claudeCloud && limits.some((r) => r.account === "claude-personal"),
    details: details.join("\n\n"),
    stale: visible.some((r) => r.stale),
    limits,
    tokens,
    credits,
  };
}

export type DashboardView = ReturnType<typeof dashboardText>;
