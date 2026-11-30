import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { SwarmThreadInput } from "@t3tools/shared/agentSwarm";

const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const KNOWN_DRIVERS = [
  "claudeAgent",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "kiro",
  "pi",
  "muse",
] as const;

/** The driver behind a provider instance id such as `codex` or `codex-work`. */
export function driverOfInstance(instanceId: string): string {
  return KNOWN_DRIVERS.find((driver) => instanceId.startsWith(driver)) ?? instanceId;
}

type SwarmThreadShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "title"
  | "providerInstanceId"
  | "modelSelection"
  | "activeProviderThreadId"
  | "lineage"
  | "delegatedFrom"
  | "runtime"
  | "archivedAt"
  | "deletedAt"
>;

/** This IDE's threads with a run in progress right now; finished and idle threads drop out. */
export function runningSwarmThreads(
  threads: readonly SwarmThreadShell[],
): readonly SwarmThreadInput[] {
  const running: SwarmThreadInput[] = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const runtime = thread.runtime;
    if (!runtime?.activeRunId || !ACTIVE_RUN_STATUSES.has(runtime.status)) continue;
    const instance = runtime.providerInstanceId ?? thread.providerInstanceId;
    running.push({
      key: `${thread.environmentId}\0${thread.id}`,
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      provider: driverOfInstance(instance),
      model: thread.modelSelection?.model ?? null,
      providerThreadId: thread.activeProviderThreadId ?? null,
      isSubagent:
        thread.lineage.relationshipToParent === "subagent" ||
        (thread.delegatedFrom !== null && thread.delegatedFrom !== undefined),
      startedAt: runtime.activityStartedAt ?? null,
    });
  }
  return running;
}
