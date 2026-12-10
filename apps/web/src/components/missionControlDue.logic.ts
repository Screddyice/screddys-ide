import type { MissionControlItem } from "@t3tools/contracts";

export const DUE_BANNER_STORAGE_KEY = "screddys-ide:mission-control-due-dismissed";

const URGENCY_RANK = { urgent: 0, high: 1, normal: 2 } satisfies Record<
  MissionControlItem["urgency"],
  number
>;

const SHORT_MONTH = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

const sourceLabels = {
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

/** The computer's calendar day, as `YYYY-MM-DD`. Not UTC. */
export function localCalendarDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function isCalendarDay(value: string): boolean {
  if (!CALENDAR_DAY.test(value)) return false;
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/** Items due today or earlier. Overdue first, oldest due date first, then urgent, high, normal. */
export function dueItems(
  items: readonly MissionControlItem[],
  today: string,
): Array<MissionControlItem & { due: string }> {
  return items
    .filter((item): item is MissionControlItem & { due: string } => {
      return item.due !== null && isCalendarDay(item.due) && item.due <= today;
    })
    .toSorted((a, b) => {
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      return URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency];
    });
}

/** `Due today`, or `Overdue · Dec 6` for an earlier calendar day. */
export function dueLabel(due: string, today: string): string {
  if (due >= today) return "Due today";
  const month = SHORT_MONTH[Number(due.slice(5, 7)) - 1] ?? "";
  const day = Number(due.slice(8, 10));
  return `Overdue · ${month} ${day}`;
}

export function dueSourceLabel(source: MissionControlItem["source"]): string {
  return sourceLabels[source];
}

/** Mission Control already has its own cards, so the due banner stays off that page. */
export function showsDueBanner(pathname: string): boolean {
  return pathname !== "/";
}

export function dueDismissKey(id: string, due: string): string {
  return `${id}:${due}`;
}

export function dueDismissRecord(today: string, keys: readonly string[]): string {
  return JSON.stringify({ day: today, keys });
}

/**
 * Dismissals stored for `today` stay. A missing record stays missing. Anything else, including
 * yesterday's record, is dropped and the stored value should be cleared.
 */
export function dueDismissalState(
  raw: string | null,
  today: string,
): { readonly keys: readonly string[]; readonly clearStored: boolean } {
  if (raw === null) return { keys: [], clearStored: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { keys: [], clearStored: true };
  }
  if (typeof parsed !== "object" || parsed === null) return { keys: [], clearStored: true };
  const record = parsed as { day?: unknown; keys?: unknown };
  if (record.day !== today || !Array.isArray(record.keys)) {
    return { keys: [], clearStored: true };
  }
  return {
    keys: record.keys.filter((key): key is string => typeof key === "string"),
    clearStored: false,
  };
}
