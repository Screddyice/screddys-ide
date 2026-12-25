import type { DesktopBridge, MissionControlItem } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

// The feed, map and banners take independent snapshots. Keep the confirmed revision
// across those snapshots, but let a task reopened at the provider appear again.
type Completion = { activity: string; state: "pending" | "completed" };
type Snapshot = ReadonlyMap<string, Completion>;
const empty: Snapshot = new Map();
const snapshots = new WeakMap<DesktopBridge, Snapshot>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function update(bridge: DesktopBridge, id: string, value?: Completion) {
  const next = new Map(snapshots.get(bridge));
  next.delete(id);
  if (value) next.set(id, value);
  if (next.size > 512) {
    for (const [key, entry] of next) {
      if (entry.state === "completed") {
        next.delete(key);
        break;
      }
    }
  }
  snapshots.set(bridge, next);
  for (const notify of listeners) notify();
}

export function completionState(snapshot: Snapshot, item: MissionControlItem) {
  const entry = snapshot.get(item.id);
  return entry?.state === "pending" || entry?.activity === item.activity ? entry?.state : undefined;
}

export function useMissionControlCompletions() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  return useSyncExternalStore(
    subscribe,
    () => (bridge ? (snapshots.get(bridge) ?? empty) : empty),
    () => empty,
  );
}

export async function completePriority(bridge: DesktopBridge, item: MissionControlItem) {
  if (item.source !== "tasks" && item.source !== "linear") return;
  if (completionState(snapshots.get(bridge) ?? empty, item)) return;
  update(bridge, item.id, { activity: item.activity, state: "pending" });
  try {
    const result = await bridge.runMissionControlAction({
      kind: item.source === "tasks" ? "complete-task" : "complete-linear",
      itemId: item.id,
    });
    update(
      bridge,
      item.id,
      result.ok ? { activity: item.activity, state: "completed" } : undefined,
    );
    return result;
  } catch (error) {
    update(bridge, item.id);
    throw error;
  }
}
