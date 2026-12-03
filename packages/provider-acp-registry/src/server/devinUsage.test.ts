import { assert, it } from "@effect/vitest";

import { devinCredentials, devinUsageReading } from "./devinUsage.ts";

const CHECKED_AT = "2026-12-02T05:00:00.000Z";

it("reads Devin's daily and weekly quota and names the plan", () => {
  const reading = devinUsageReading({
    checkedAt: CHECKED_AT,
    quota: {
      is_quota_plan: true,
      daily_percentage: 2,
      weekly_percentage: 1,
      daily_reset_at: "2026-12-02T00:00:00-08:00",
      weekly_reset_at: "2026-12-06T00:00:00-08:00",
      hide_daily_quota: false,
    },
    subscription: { slug: "free" },
  });
  assert.strictEqual(reading.planLabel, "Devin Free");
  assert.deepStrictEqual(reading.usageLimits, {
    checkedAt: CHECKED_AT,
    windows: [
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 1,
        resetsAt: "2026-12-06T08:00:00.000Z",
        windowDurationMins: 10080,
      },
      {
        id: "daily",
        // Token Monitor renames "session" windows, so the daily quota keeps its own label.
        kind: "other",
        label: "Daily",
        usedPercent: 2,
        resetsAt: "2026-12-02T08:00:00.000Z",
        windowDurationMins: 1440,
      },
    ],
  });

  const hidden = devinUsageReading({
    checkedAt: CHECKED_AT,
    quota: { is_quota_plan: true, weekly_percentage: 140, hide_daily_quota: true },
    subscription: {},
  });
  assert.strictEqual(hidden.planLabel, null);
  assert.deepStrictEqual(
    hidden.usageLimits.windows.map((window) => [window.id, window.usedPercent]),
    [["weekly", 100]],
  );

  const notQuota = devinUsageReading({
    checkedAt: CHECKED_AT,
    quota: { is_quota_plan: false, daily_percentage: 5 },
    subscription: { slug: "team" },
  });
  assert.strictEqual(notQuota.usageLimits.unavailable?.reason, "unsupported");
});

it("takes the Devin CLI's key and organization, and nothing when either is missing", () => {
  const config = JSON.stringify({ devin: { org_id: "org-abc" } });
  assert.deepStrictEqual(
    devinCredentials('api_server_url = "https://x"\nwindsurf_api_key = "key-123"\n', config),
    { apiKey: "key-123", orgId: "org-abc" },
  );
  assert.strictEqual(devinCredentials('windsurf_api_key = "key-123"', "{}"), null);
  assert.strictEqual(devinCredentials("", config), null);
  assert.strictEqual(devinCredentials('windsurf_api_key = "k"', "not json"), null);
});
