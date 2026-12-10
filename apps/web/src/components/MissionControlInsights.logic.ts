import type { MissionControlInsightsInput, MissionControlItem } from "@t3tools/contracts";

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
  /** "ai" marks a line the text-generation model wrote from the other items. */
  readonly source: MissionControlItem["source"] | "ai";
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

export interface CardSwipe {
  readonly travel: number;
  /** One swipe moves one card; the rest of its momentum is ignored until the gesture ends. */
  readonly spent: boolean;
}

export const CARD_SWIPE_START: CardSwipe = { travel: 0, spent: false };
const CARD_SWIPE_DISTANCE = 40;

/**
 * Adds one trackpad scroll event to the current gesture. Returns the card step it triggers:
 * 1 for the next card (fingers move left), -1 for the previous, 0 for none. Mostly vertical
 * scrolling is not a swipe, so the page still scrolls past the card.
 */
export function cardSwipe(
  state: CardSwipe,
  deltaX: number,
  deltaY: number,
): { readonly state: CardSwipe; readonly step: -1 | 0 | 1 } {
  if (state.spent || Math.abs(deltaX) <= Math.abs(deltaY)) return { state, step: 0 };
  const travel = state.travel + deltaX;
  if (Math.abs(travel) < CARD_SWIPE_DISTANCE) return { state: { travel, spent: false }, step: 0 };
  return { state: { travel: 0, spent: true }, step: travel > 0 ? 1 : -1 };
}

const MAX_MODEL_ITEMS = 60;
const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

/** The past week's items, newest first, trimmed to what the insights endpoint accepts. */
export function missionControlInsightsInput(
  items: readonly MissionControlItem[],
  nowMs: number,
): MissionControlInsightsInput {
  const recent = items
    .map((item) => ({ item, at: Date.parse(item.activity) }))
    .filter(({ at }) => Number.isFinite(at) && at <= nowMs + 60_000 && nowMs - at <= WINDOW_MS)
    .toSorted((a, b) => b.at - a.at)
    .slice(0, MAX_MODEL_ITEMS);
  return {
    items: recent.map(({ item }) => ({
      source: item.source,
      title: clip(item.title, 300),
      detail: clip(item.detail, 300),
      at: item.activity,
    })),
  };
}

/** The model's lines as cards, shown ahead of the latest-item cards. */
export function aiInsightCards(lines: readonly string[], at: string): MissionControlInsight[] {
  return lines.map((line, index) => ({
    id: `ai-${index}`,
    source: "ai",
    from: "Insight",
    title: line,
    detail: "",
    url: null,
    at,
  }));
}
