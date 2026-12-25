import { completionState, useMissionControlCompletions } from "./missionControlCompletions";
import type { MissionControlItem } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  DatabaseIcon,
  FileTextIcon,
  HeartPulseIcon,
  LightbulbIcon,
  MoonStarIcon,
  OrbitIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { useStableCallback } from "~/hooks/useStableCallback";

import { GmailIcon, GoogleTasksIcon, LinearIcon, SlackIcon } from "./Icons";
import { setBannersSilent, useBannersSilent } from "./bannerSilence";
import { useCardRounds } from "./missionControlCardRotation";
import {
  DUE_BANNER_STORAGE_KEY,
  dueDismissKey,
  dueDismissRecord,
  dueDismissalState,
  dueItems,
  dueLabel,
  dueSourceLabel,
  localCalendarDay,
  showsDueBanner,
} from "./missionControlDue.logic";
import { Button } from "./ui/button";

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
} satisfies Record<MissionControlItem["source"], unknown>;

function currentCalendarDay(): string {
  return localCalendarDay(new Date());
}

function readDismissals(today: string): { keys: readonly string[]; clearStored: boolean } {
  try {
    return dueDismissalState(localStorage.getItem(DUE_BANNER_STORAGE_KEY), today);
  } catch {
    return { keys: [], clearStored: false };
  }
}

function clearStaleDismissals(today: string): readonly string[] {
  const stored = readDismissals(today);
  if (!stored.clearStored) return stored.keys;
  try {
    localStorage.removeItem(DUE_BANNER_STORAGE_KEY);
  } catch {
    // A later dismiss overwrites the stale record.
  }
  return [];
}

function rememberDismissal(today: string, key: string) {
  try {
    const stored = readDismissals(today);
    const keys = stored.keys.includes(key) ? stored.keys : [...stored.keys, key];
    localStorage.setItem(DUE_BANNER_STORAGE_KEY, dueDismissRecord(today, keys));
  } catch {
    // The item still hides for this visit when storage is blocked.
  }
}

/**
 * Due and overdue Mission Control items, one at a time, on every page except Mission Control.
 * Settings and Usage portal a full-screen dialog to document.body at z-50. This banner
 * portals there too, just above those dialogs and below media dialogs, toasts and menus.
 */
export function MissionControlDueBanner() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const enabled = showsDueBanner(pathname);
  const [today, setToday] = useState(currentCalendarDay);
  const [items, setItems] = useState<readonly MissionControlItem[]>([]);
  const [dismissed, setDismissed] = useState(
    () => new Set(readDismissals(currentCalendarDay()).keys),
  );
  const [{ index, direction }, setView] = useState({ index: 0, direction: 0 });
  // The rotation timer restarts when this identity changes, so a feed refresh must not replace it.
  const step = useStableCallback((by: number) => {
    setView((view) => ({ index: view.index + by, direction: Math.sign(by) }));
  });
  const restart = useStableCallback(() => setView({ index: 0, direction: 0 }));
  const silent = useBannersSilent();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop's cached priorities when the page opens and when the window is shown or focused again
  useEffect(() => {
    if (!enabled) return;
    const bridge = window.desktopBridge;
    if (!bridge?.getMissionControl) return;
    let active = true;
    const load = () => {
      const day = currentCalendarDay();
      const keys = clearStaleDismissals(day);
      if (!active) return;
      setToday(day);
      setDismissed(new Set(keys));
      void bridge.getMissionControl({ view: "priorities", refresh: false }).then(
        (data) => {
          if (active) setItems(data.items);
        },
        () => {},
      );
    };
    load();
    const onFocus = () => load();
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);

  const completed = useMissionControlCompletions();
  const shown = dueItems(items, today).filter(
    (item) =>
      completionState(completed, item) !== "completed" &&
      !dismissed.has(dueDismissKey(item.id, item.due)),
  );
  const count = shown.length;
  const round = useCardRounds(
    "due",
    shown.map((entry) => dueDismissKey(entry.id, entry.due)),
    index,
    step,
    restart,
  );
  if (!enabled || silent || count === 0 || !round.active) return null;

  const position = ((index % count) + count) % count;
  const motion = direction === 0 ? undefined : direction > 0 ? "next" : "previous";
  const item = shown[position]!;
  const Icon = icons[item.source];
  const open = () => {
    if (item.url) void window.desktopBridge?.openExternal(item.url);
    else void navigate({ to: "/" });
  };
  const dismiss = () => {
    const day = currentCalendarDay();
    const key = dueDismissKey(item.id, item.due);
    setToday(day);
    setDismissed((current) => {
      const base = day === today ? current : new Set<string>();
      if (base.has(key)) return base;
      const next = new Set(base);
      next.add(key);
      return next;
    });
    rememberDismissal(day, key);
  };

  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 top-1.5 z-[55] flex justify-center px-3 [-webkit-app-region:no-drag]">
      <section
        aria-label="Due from Mission Control"
        className="pointer-events-auto relative w-full max-w-md pb-1.5"
        {...round.hold}
      >
        {count > 1 && (
          <div
            aria-hidden="true"
            className="absolute inset-x-4 bottom-0 h-5 rounded-2xl border border-border bg-card/70"
          />
        )}
        <div
          data-motion={motion}
          className="mission-control-insight-card dropdown-glass relative flex items-center gap-2.5 rounded-2xl py-1.5 pr-1 pl-2.5 text-popover-foreground shadow-glass"
        >
          <span
            key={`icon:${index}`}
            className="mission-control-insight-slide flex size-8 shrink-0 items-center justify-center rounded-xl bg-muted"
          >
            <Icon aria-hidden="true" className="size-4 text-foreground" />
          </span>
          <button
            type="button"
            key={`text:${index}`}
            onClick={open}
            className="mission-control-insight-slide min-w-0 flex-1 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="block truncate text-xs text-muted-foreground">
              {dueSourceLabel(item.source)} · {dueLabel(item.due, today)}
            </span>
            <span className="block truncate text-sm font-medium text-popover-foreground" dir="auto">
              {item.title}
            </span>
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
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Silent mode: hide banners"
            title="Silent mode: hide banners"
            onClick={() => setBannersSilent(true)}
          >
            <MoonStarIcon />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={dismiss}>
            <XIcon />
          </Button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
