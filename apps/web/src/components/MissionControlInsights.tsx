import type { MissionControlItem } from "@t3tools/contracts";
import { completionState, useMissionControlCompletions } from "./missionControlCompletions";
import {
  ChevronRightIcon,
  DatabaseIcon,
  FileTextIcon,
  HeartPulseIcon,
  LightbulbIcon,
  OrbitIcon,
  ScanSearchIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";

import { formatRelativeTimeLabel } from "../timestampFormat";
import {
  CARD_SWIPE_START,
  aiInsightCards,
  cardSwipe,
  missionControlInsights,
  missionControlInsightsInput,
  type MissionControlInsight,
} from "./MissionControlInsights.logic";
import { GmailIcon, GoogleTasksIcon, LinearIcon, SlackIcon } from "./Icons";
import { Button } from "./ui/button";
import { useBannersSilent } from "./bannerSilence";
import { useCardRounds } from "./missionControlCardRotation";

const icons = {
  email: GmailIcon,
  slack: SlackIcon,
  linear: LinearIcon,
  nebos: OrbitIcon,
  srcos: DatabaseIcon,
  tasks: GoogleTasksIcon,
  context: FileTextIcon,
  lessons: LightbulbIcon,
  health: HeartPulseIcon,
  ai: ScanSearchIcon,
} satisfies Record<MissionControlInsight["source"], unknown>;

// A gesture has ended once its scroll events stop for this long.
const SWIPE_END_MS = 180;

// One model call per feed snapshot: reopening Mission Control reuses the lines it already wrote.
const writtenByFeed = new Map<string, Promise<readonly string[]>>();

function useInsights() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const environmentId = usePrimaryEnvironmentId();
  const canWrite =
    useAtomValue(serverEnvironment.writeMissionControlInsights.permissionAtom(environmentId)) &&
    environmentId !== null;
  const write = useAtomCommand(serverEnvironment.writeMissionControlInsights, {
    reportFailure: false,
  });
  const completed = useMissionControlCompletions();
  const [snapshot, setSnapshot] = useState<{ items: readonly MissionControlItem[]; now: number }>();
  const openItems =
    snapshot?.items.filter((item) => completionState(completed, item) !== "completed") ?? [];
  const latest = missionControlInsights(openItems, snapshot?.now ?? 0);
  const [written, setWritten] = useState<readonly MissionControlInsight[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop's cached feed, asks the model about it once per snapshot, and drops answers after unmount
  useEffect(() => {
    if (!bridge?.getMissionControl) return;
    let active = true;
    void bridge.getMissionControl({ view: "priorities", refresh: false }).then(
      (data) => {
        const now = Date.parse(data.fetchedAt ?? "") || Date.now();
        if (!active) return;
        setSnapshot({ items: data.items, now });
        const input = missionControlInsightsInput(data.items, now);
        if (!canWrite || input.items.length === 0) return;
        const key = JSON.stringify([
          environmentId,
          data.fetchedAt,
          data.items.map(({ id, activity }) => [id, activity]),
        ]);
        let lines = writtenByFeed.get(key);
        if (!lines) {
          lines = write({ environmentId, input }).then((result) =>
            result._tag === "Success" ? result.value.insights : [],
          );
          writtenByFeed.set(key, lines);
        }
        void lines.then((value) => {
          if (active) setWritten(aiInsightCards(value, new Date(now).toISOString()));
        });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [bridge, canWrite, environmentId, write]);
  return written.length > 0 && openItems.length === snapshot?.items.length
    ? [...written, ...latest]
    : latest;
}

/** Two-finger horizontal trackpad swipes over the card step through it, one card per swipe. */
function useCardSwipe(count: number, onStep: (step: number) => void) {
  const ref = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- React's wheel listener is passive, so only a native one can stop the page scrolling sideways
  useEffect(() => {
    const element = ref.current;
    if (!element || count < 2) return;
    let state = CARD_SWIPE_START;
    let end: number | undefined;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      const next = cardSwipe(state, event.deltaX, event.deltaY);
      state = next.state;
      const { step } = next;
      if (step !== 0) onStep(step);
      window.clearTimeout(end);
      end = window.setTimeout(() => {
        state = CARD_SWIPE_START;
      }, SWIPE_END_MS);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onWheel);
      window.clearTimeout(end);
    };
  }, [count, onStep]);
  return ref;
}

/** The newest thing from each connection, one card at a time; it moves on by itself, or swipe or press Next. */
export function MissionControlInsights() {
  const insights = useInsights();
  // `direction` is 0 until the first move, so the card does not animate when the page opens.
  const [{ index, direction }, setView] = useState({ index: 0, direction: 0 });
  const step = (by: number) =>
    setView((view) => ({ index: view.index + by, direction: Math.sign(by) }));
  const count = insights.length;
  const swipeRef = useCardSwipe(count, step);
  const restart = () => setView({ index: 0, direction: 0 });
  const round = useCardRounds(
    "insights",
    insights.map((entry) => entry.id),
    index,
    step,
    restart,
  );
  const silent = useBannersSilent();
  if (count === 0 || silent) return null;
  const position = ((index % count) + count) % count;
  const motion = direction === 0 ? undefined : direction > 0 ? "next" : "previous";
  const insight = insights[position]!;
  const Icon = icons[insight.source];
  const url = insight.url;
  const time = formatRelativeTimeLabel(insight.at);
  return (
    <section
      ref={swipeRef}
      aria-label="Latest from your connections"
      className="relative pb-2"
      {...round.hold}
    >
      {count > 1 && (
        <div
          aria-hidden="true"
          className="absolute inset-x-6 bottom-0 h-6 rounded-2xl border border-border bg-card/70"
        />
      )}
      <div
        data-motion={motion}
        className="mission-control-insight-card relative flex items-center gap-3 rounded-2xl border border-border bg-card py-2.5 pr-2 pl-3"
      >
        <span
          key={`icon:${index}`}
          className="mission-control-insight-slide flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted"
        >
          <Icon aria-hidden="true" className="size-4.5 text-foreground" />
        </span>
        <button
          type="button"
          key={`text:${index}`}
          disabled={!url}
          onClick={() => url && void window.desktopBridge?.openExternal(url)}
          className="mission-control-insight-slide min-w-0 flex-1 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="block truncate text-xs text-muted-foreground">
            {insight.from}
            {time && ` · ${time}`}
          </span>
          <span className="block truncate text-sm font-medium text-foreground" dir="auto">
            {insight.title}
          </span>
          {insight.detail && (
            <span className="block truncate text-xs text-muted-foreground" dir="auto">
              {insight.detail}
            </span>
          )}
        </button>
        {count > 1 && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Next, ${position + 1} of ${count}`}
            onClick={() => step(1)}
          >
            <ChevronRightIcon />
          </Button>
        )}
      </div>
    </section>
  );
}
