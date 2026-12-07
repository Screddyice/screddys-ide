import type { MissionControlHandoffRequest } from "@t3tools/contracts";

/** What a row's handoff recommendation depends on; two rows with the same key share one answer. */
export function handoffKey(item: {
  readonly source: MissionControlHandoffRequest["source"];
  readonly title: string;
  readonly taskContext?: MissionControlHandoffRequest["taskContext"];
}): string {
  return JSON.stringify({
    source: item.source,
    title: item.title.slice(0, 320),
    taskContext: item.taskContext,
  });
}

/** The rows on screen whose recommendation is not known yet, each once, in order. */
export function missingHandoffKeys(
  keys: ReadonlyArray<string>,
  cache: ReadonlyMap<string, unknown>,
): string[] {
  return [...new Set(keys)].filter((key) => !cache.has(key));
}

/**
 * Adds freshly fetched recommendations and drops the ones for rows no longer on screen, so rows
 * that stayed keep theirs and a row that returns later is looked up again.
 */
export function mergeHandoffs<Route>(
  cache: ReadonlyMap<string, Route>,
  keys: ReadonlyArray<string>,
  fetched: ReadonlyMap<string, Route>,
): Map<string, Route> {
  const next = new Map<string, Route>();
  for (const key of keys) {
    const route = fetched.get(key) ?? cache.get(key);
    if (route !== undefined) next.set(key, route);
  }
  return next;
}

/** Drops recommendations for rows no longer on screen. Returns the same map when none left. */
export function pruneHandoffs<Route>(
  cache: ReadonlyMap<string, Route>,
  keys: ReadonlyArray<string>,
): ReadonlyMap<string, Route> {
  const shown = new Set(keys);
  return [...cache.keys()].every((key) => shown.has(key))
    ? cache
    : mergeHandoffs(cache, keys, new Map());
}
