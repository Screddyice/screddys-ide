import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { scopedProjectKey } from "../../lib/scopedEntities";
import type { HomeProjectScope } from "./homeThreadList";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";

export interface ContextInput {
  environments: readonly (HomeListFilterMenuEnvironment & { connectionState: string })[];
  selectedEnvironmentId: EnvironmentId | null;
  scopes: readonly Pick<HomeProjectScope, "key" | "title" | "projectRefs">[];
  threads: readonly Pick<
    EnvironmentThreadShell,
    "id" | "environmentId" | "projectId" | "archivedAt" | "updatedAt" | "title"
  >[];
}

export function missionContext(input: ContextInput) {
  const connected = input.environments.filter(
    (e) =>
      e.connectionState === "connected" &&
      (!input.selectedEnvironmentId || e.environmentId === input.selectedEnvironmentId),
  );
  const ids = new Set(connected.map((e) => e.environmentId));
  const byRef = new Map<string, string>();
  const groups = input.scopes.filter((scope) => {
    const refs = scope.projectRefs.filter((ref) => ids.has(ref.environmentId));
    for (const ref of refs)
      byRef.set(scopedProjectKey(ref.environmentId, ref.projectId), scope.key);
    return refs.length > 0;
  });
  const buckets = new Map(
    groups.map((group) => [group.key, [] as ContextInput["threads"][number][]]),
  );
  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    const key = byRef.get(scopedProjectKey(thread.environmentId, thread.projectId));
    if (key !== undefined) buckets.get(key)?.push(thread);
  }
  const projects = groups
    .map(({ key, title }) => ({
      key,
      title,
      threads: (buckets.get(key) ?? []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }))
    .sort((a, b) => (b.threads[0]?.updatedAt ?? "").localeCompare(a.threads[0]?.updatedAt ?? ""));
  return { connected, projects };
}
