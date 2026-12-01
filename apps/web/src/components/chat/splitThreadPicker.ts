import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { resolveSidebarThreadStatus } from "../Sidebar.logic";
import { isTextingAssistantThread } from "../voice/jarvisVoice.logic";

export type SplitPickerWorkingLabel = "Setting up" | "Goal" | "Working";

export function splitPickerWorkingLabel(
  thread: EnvironmentThreadShell,
): SplitPickerWorkingLabel | null {
  const status = resolveSidebarThreadStatus(thread);
  if (status === "preparing") return "Setting up";
  if (status !== "working") return null;
  return thread.goal?.status === "active" ? "Goal" : "Working";
}

// The statuses the sidebar's folder dot treats as needing Shawn. A thread in one
// of these never hides under Settled, even if it was settled earlier.
const ATTENTION_STATUSES = new Set<ReturnType<typeof resolveSidebarThreadStatus>>([
  "approval",
  "input",
  "request",
  "limited",
  "needs_you",
]);

/**
 * Settled means the same thing as in the sidebar: the thread was settled
 * (`settledOverride === "settled"`), not merely that it isn't running.
 */
export function isSplitPickerThreadSettled(thread: EnvironmentThreadShell): boolean {
  return (
    thread.settledOverride === "settled" &&
    !ATTENTION_STATUSES.has(resolveSidebarThreadStatus(thread))
  );
}

export function groupSplitPickerThreads<T extends EnvironmentThreadShell>(
  threads: readonly T[],
): {
  readonly working: readonly T[];
  readonly active: readonly T[];
  readonly settled: readonly T[];
} {
  const working: T[] = [];
  const active: T[] = [];
  const settled: T[] = [];
  for (const thread of threads) {
    // Shawn's iMessage chat is private, not work: it stays out of the picker like Mission Control.
    if (isTextingAssistantThread(thread)) continue;
    if (isSplitPickerThreadSettled(thread)) settled.push(thread);
    else if (splitPickerWorkingLabel(thread) !== null) working.push(thread);
    else active.push(thread);
  }
  return { working, active, settled };
}
