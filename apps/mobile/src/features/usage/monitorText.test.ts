import { expect, it } from "vite-plus/test";
import { grokCloudLine, liveOutput, remaining, sessionAge } from "./monitorText";

it("shows a fresh zero but never presents a stale or future sample as live", () => {
  const sampled = "2026-12-14T00:00:00Z";
  const t = Date.parse(sampled);
  expect(liveOutput({ sampled, rate: 0 }, t)).toBe("0 tok/s");
  expect(liveOutput({ sampled, rate: 33 }, t + 5_000)).toBe("33 tok/s");
  expect(liveOutput({ sampled, rate: 33 }, t + 20_000)).toBe("Offline");
  expect(liveOutput({ sampled, rate: 33 }, t - 5_000)).toBe("Offline");
  expect(liveOutput({}, t)).toBe("Offline");
});
it("converts used to remaining only for used metrics", () => {
  expect(remaining("weekly_used_pct", 5)).toBe(95);
  expect(remaining("weekly_left_pct", 98)).toBe(98);
  expect(remaining("weekly_used_pct", 100)).toBe(0);
});
it("uses age instead of exposing session titles", () => {
  const sample = "2026-12-14T00:00:00Z";
  expect(sessionAge(sample, Date.parse(sample) + 193_000)).toBe("3m");
  expect(sessionAge(sample, Date.parse(sample) + 1000)).toBe("now");
  expect(sessionAge("invalid", 0)).toBe("Unknown");
});
it("keeps hosted Grok separate and expires completed steps", () => {
  const sampled = "2026-12-14T18:00:00Z";
  const t = Date.parse(sampled);
  const point = { at: t / 1000, rate: 12.3, profile: "team" as const, recent: true };
  const data = { sampled, rate: 55, grokCloud: [point] };
  expect(grokCloudLine(data, t)).toBe("Grok Cloud T last ≈12.3 tok/s");
  expect(liveOutput(data, t)).toBe("55 tok/s");
  expect(grokCloudLine({ ...data, grokCloud: [{ ...point, rate: 0, waiting: true }] }, t)).toBe(
    "Grok Cloud T running",
  );
  expect(
    grokCloudLine({ ...data, sampled: new Date(t + 23000).toISOString() }, t + 23000),
  ).toBeNull();
  expect(
    grokCloudLine({ ...data, grokCloud: [{ ...point, recent: false }] }, t + 11000),
  ).toBeNull();
});
