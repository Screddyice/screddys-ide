import type { MissionControlItem } from "@t3tools/contracts";
import {
  ChevronRightIcon,
  DatabaseIcon,
  FileTextIcon,
  HeartPulseIcon,
  LightbulbIcon,
  ListChecksIcon,
  MailIcon,
  MessageSquareIcon,
  OrbitIcon,
  SquareKanbanIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { formatRelativeTimeLabel } from "../timestampFormat";
import { missionControlInsights, type MissionControlInsight } from "./MissionControlInsights.logic";
import { Button } from "./ui/button";

const icons = {
  email: MailIcon,
  slack: MessageSquareIcon,
  linear: SquareKanbanIcon,
  nebos: OrbitIcon,
  srcos: DatabaseIcon,
  tasks: ListChecksIcon,
  context: FileTextIcon,
  lessons: LightbulbIcon,
  health: HeartPulseIcon,
} satisfies Record<MissionControlItem["source"], unknown>;

const ADVANCE_MS = 5_000;

function useInsights() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const [insights, setInsights] = useState<readonly MissionControlInsight[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop's cached feed once and drops the answer after unmount
  useEffect(() => {
    if (!bridge?.getMissionControl) return;
    let active = true;
    void bridge.getMissionControl({ view: "priorities", refresh: false }).then(
      (data) => {
        const now = Date.parse(data.fetchedAt ?? "") || Date.now();
        if (active) setInsights(missionControlInsights(data.items, now));
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [bridge]);
  return insights;
}

/**
 * The newest thing from each connection, one card at a time. It moves on every few seconds and
 * holds still while the pointer or keyboard focus is on it.
 */
export function MissionControlInsights() {
  const insights = useInsights();
  const [index, setIndex] = useState(0);
  const [held, setHeld] = useState(false);
  const count = insights.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the timer that moves to the next card while nothing holds it
  useEffect(() => {
    if (count < 2 || held) return;
    const timer = window.setInterval(() => setIndex((value) => value + 1), ADVANCE_MS);
    return () => window.clearInterval(timer);
  }, [count, held]);
  if (count === 0) return null;
  const insight = insights[index % count]!;
  const Icon = icons[insight.source];
  const url = insight.url;
  const time = formatRelativeTimeLabel(insight.at);
  return (
    <section
      aria-label="Latest from your connections"
      className="relative pb-2"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {count > 1 && (
        <div
          aria-hidden="true"
          className="absolute inset-x-6 bottom-0 h-6 rounded-2xl border border-border bg-card/70"
        />
      )}
      <div className="relative flex items-center gap-3 rounded-2xl border border-border bg-card py-2.5 pr-2 pl-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
          <Icon aria-hidden="true" className="size-4.5 text-foreground" />
        </span>
        <button
          type="button"
          key={insight.id}
          disabled={!url}
          onClick={() => url && void window.desktopBridge?.openExternal(url)}
          className="min-w-0 flex-1 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="block truncate text-xs text-muted-foreground">
            {insight.from}
            {time && ` · ${time}`}
          </span>
          <span className="block truncate text-sm font-medium text-foreground" dir="auto">
            {insight.title}
          </span>
        </button>
        {count > 1 && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Next, ${(index % count) + 1} of ${count}`}
            onClick={() => setIndex((value) => value + 1)}
          >
            <ChevronRightIcon />
          </Button>
        )}
      </div>
    </section>
  );
}
