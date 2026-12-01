import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { resolveSidebarThreadStatus } from "../Sidebar.logic";

export type SplitPickerWorkingLabel = "Setting up" | "Goal" | "Working";

export function splitPickerWorkingLabel(
  thread: EnvironmentThreadShell,
): SplitPickerWorkingLabel | null {
  const status = resolveSidebarThreadStatus(thread);
  if (status === "preparing") return "Setting up";
  if (status !== "working") return null;
  return thread.goal?.status === "active" ? "Goal" : "Working";
}

export function groupSplitPickerThreads<T extends EnvironmentThreadShell>(
  threads: readonly T[],
): { readonly working: readonly T[]; readonly settled: readonly T[] } {
  const working: T[] = [];
  const settled: T[] = [];
  for (const thread of threads) {
    (splitPickerWorkingLabel(thread) === null ? settled : working).push(thread);
  }
  return { working, settled };
}
