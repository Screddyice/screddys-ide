import type {
  DesktopBridge,
  MissionControlHandoff,
  MissionControlHandoffRequest,
  MissionControlItem,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import {
  handoffKey,
  mergeHandoffs,
  missingHandoffKeys,
  pruneHandoffs,
} from "./missionControlHandoffCache";

const UNAVAILABLE: MissionControlHandoff = { kind: "unavailable" };

/**
 * A handoff recommendation for each row, or undefined while one loads. Known rows keep theirs
 * when the list changes, so completing one row does not blank the buttons on the rest.
 */
export function useMissionControlHandoffs(
  bridge: DesktopBridge | undefined,
  items: readonly MissionControlItem[],
): ReadonlyArray<MissionControlHandoff | undefined> {
  const route = bridge?.routeMissionControlItems;
  const keys = items.map(handoffKey);
  const [cache, setCache] = useState<ReadonlyMap<string, MissionControlHandoff>>(() => new Map());
  // Lookups that failed for the rows shown right now. They are not kept as answers, so the next
  // change to the list tries them again.
  const [failed, setFailed] = useState<{ shown: string; keys: ReadonlySet<string> }>();
  const shown = JSON.stringify(keys);
  // When the rows change, forget the ones that left, also when nothing new arrived, so a returning
  // row is looked up again. Adjusted while rendering, as React allows for state derived from props.
  const [pruned, setPruned] = useState(shown);
  if (pruned !== shown) {
    setPruned(shown);
    setCache(pruneHandoffs(cache, keys));
  }
  const missing = JSON.stringify(missingHandoffKeys(keys, cache));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches recommendations for the rows on screen that do not have one yet.
  useEffect(() => {
    const visible = JSON.parse(shown) as string[];
    const wanted = JSON.parse(missing) as string[];
    if (!route || wanted.length === 0) return;
    let active = true;
    const entries = wanted.map((key) => JSON.parse(key) as MissionControlHandoffRequest);
    const batches = [];
    for (let index = 0; index < entries.length; index += 15)
      batches.push(entries.slice(index, index + 15));
    void Promise.all(
      batches.map((batch) =>
        route(batch).then(
          (routes) => batch.map((_, index) => routes[index] ?? UNAVAILABLE),
          () => batch.map(() => null),
        ),
      ),
    ).then((routes) => {
      if (!active) return;
      const answers = routes.flat();
      const fetched = new Map(
        answers.flatMap((handoff, index) => (handoff ? [[wanted[index]!, handoff] as const] : [])),
      );
      setCache((previous) => mergeHandoffs(previous, visible, fetched));
      setFailed({
        shown,
        keys: new Set(wanted.filter((_, index) => answers[index] === null)),
      });
    });
    return () => {
      active = false;
    };
  }, [shown, missing, route]);

  return keys.map(
    (key) =>
      cache.get(key) ?? (failed?.shown === shown && failed.keys.has(key) ? UNAVAILABLE : undefined),
  );
}
