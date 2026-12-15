import type { MonitorSnapshot } from "@t3tools/contracts";

export function liveOutput(sample: Pick<MonitorSnapshot, "sampled" | "rate">, now: number) {
  const age = now - Date.parse(sample.sampled ?? "");
  return sample.rate !== undefined && age >= -2000 && age < 15_000
    ? sample.rate.toLocaleString("en-US") + " tok/s"
    : "Offline";
}

export function remaining(unit: string, value: number) {
  return unit === "weekly_used_pct" ? 100 - value : value;
}

export function sessionAge(stamp: string, now: number) {
  const seconds = Math.floor((now - Date.parse(stamp)) / 1000);
  if (!Number.isFinite(seconds) || seconds < -5) return "Unknown";
  if (seconds < 60) return "now";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h";
  return Math.floor(seconds / 86400) + "d";
}

export function grokCloudLine(sample: Pick<MonitorSnapshot, "grokCloud" | "sampled">, now: number) {
  const age = now - Date.parse(sample.sampled ?? "");
  if (!(age >= -2000 && age < 15000)) return null;
  const visible = (sample.grokCloud ?? []).filter((r) => {
    const elapsed = now - r.at * 1000;
    if (r.waiting) return elapsed >= -2000 && elapsed < 20000;
    return (
      r.rate > 0 && r.rate < 100000 && elapsed >= -2000 && elapsed < (r.recent ? 22000 : 10000)
    );
  });
  if (!visible.length) return null;
  return (
    "Grok Cloud " +
    visible
      .map((r) => {
        const p = r.profile === "team" ? "T" : "P";
        if (r.waiting) return p + " running";
        return (
          p +
          (r.recent ? " last" : "") +
          " ≈" +
          (r.rate < 0.1 ? "<0.1" : r.rate.toFixed(1)) +
          " tok/s"
        );
      })
      .join(" · ")
  );
}
