import type { MissionControlItem } from "@t3tools/contracts";

const insightSourceLabels = {
  email: "Email",
  slack: "Slack",
  linear: "Linear",
  nebos: "NEBOS",
  srcos: "SRC OS",
  tasks: "Google Tasks",
  context: "Team context",
  lessons: "Lessons",
  health: "Health",
} satisfies Record<MissionControlItem["source"], string>;

export interface MissionControlInsight {
  readonly id: string;
  readonly source: MissionControlItem["source"];
  readonly from: string;
  readonly title: string;
  readonly detail: string;
  readonly url: string | null;
  readonly at: string;
}

const MAX_INSIGHTS = 8;
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What just happened across your connections: the newest item from each source and account in
 * the last week, newest first, so one busy inbox cannot crowd out the rest.
 */
export function missionControlInsights(
  items: readonly MissionControlItem[],
  nowMs: number,
): MissionControlInsight[] {
  const newest = new Map<string, { item: MissionControlItem; at: number }>();
  for (const item of items) {
    const at = Date.parse(item.activity);
    if (!Number.isFinite(at) || at > nowMs + 60_000 || nowMs - at > WINDOW_MS) continue;
    const key = `${item.source}\u0000${item.account}`;
    const kept = newest.get(key);
    if (!kept || at > kept.at) newest.set(key, { item, at });
  }
  return [...newest.values()]
    .toSorted((a, b) => b.at - a.at)
    .slice(0, MAX_INSIGHTS)
    .map(({ item }) => {
      const label = insightSourceLabels[item.source];
      return {
        id: item.id,
        source: item.source,
        from: item.account && item.account !== label ? `${label} · ${item.account}` : label,
        title: item.title,
        detail: item.detail,
        url: item.url,
        at: item.activity,
      };
    });
}
