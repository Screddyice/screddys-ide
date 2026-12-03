import type {
  DesktopBridge,
  MissionControlHandoff,
  MissionControlHandoffRequest,
  MissionControlItem,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { handoffKey, mergeHandoffs, missingHandoffKeys } from "./missionControlHandoffCache";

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
  const shown = JSON.stringify(keys);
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
          () => batch.map(() => UNAVAILABLE),
        ),
      ),
    ).then((routes) => {
      if (!active) return;
      const fetched = new Map(routes.flat().map((handoff, index) => [wanted[index]!, handoff]));
      setCache((previous) => mergeHandoffs(previous, visible, fetched));
    });
    return () => {
      active = false;
    };
  }, [shown, missing, route]);

  return keys.map((key) => cache.get(key));
}
