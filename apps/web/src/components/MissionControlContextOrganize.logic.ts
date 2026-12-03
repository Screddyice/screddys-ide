import type { ContextGraphInput } from "./MissionControlContextGraph.logic";

const collapse = (lines: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, count]) => (count > 1 ? `- ${line} ×${count}` : `- ${line}`));
};

/**
 * What Grok is asked when the user organizes their context from the map: the map's own names,
 * and an instruction to plan first. Names only; ids and machine addresses stay out.
 */
export function contextOrganizePrompt(input: ContextGraphInput): string {
  const projectTitle = new Map(input.projects.map((project) => [project.key, project.title]));
  const byProject = new Map<string, string[]>();
  for (const thread of input.threads) {
    const project = (thread.projectKey && projectTitle.get(thread.projectKey)) || "No project";
    byProject.set(project, [
      ...(byProject.get(project) ?? []),
      `${thread.title} (${thread.provider})`,
    ]);
  }
  const section = (title: string, lines: readonly string[]) =>
    lines.length > 0 ? [`${title}\n${collapse(lines).join("\n")}`] : [];
  return [
    "Help me organize my context in Screddy and clean it up. This is everything on my Mission Control context map right now.",
    "Threads, by project:",
    ...[...byProject].map(([project, threads]) => `${project}\n${collapse(threads).join("\n")}`),
    ...section(
      "Priorities:",
      input.items.map((item) => `${item.title} (${item.source})`),
    ),
    ...section(
      "Agents running outside Screddy:",
      input.agents.map((agent) => `${agent.title} (${agent.source})`),
    ),
    [
      "Give me a numbered cleanup plan, shortest wins first:",
      "1. threads that are duplicates or repeats and can be merged or settled;",
      "2. threads that look finished or abandoned and can be settled or archived;",
      "3. threads sitting in the wrong project, or with names that say nothing, with a better home or name;",
      "4. priorities that look done, duplicated or stale;",
      "5. a short list of the groups my work really falls into.",
    ].join("\n"),
    "Do not change, settle, archive or delete anything until I approve the plan. After I approve, do the steps you have tools for, and list the ones I have to do by hand.",
  ].join("\n\n");
}

/** The Grok agent to run the cleanup with: the first one that is switched on and installed. */
export function pickOrganizer<Id extends string>(
  providers: ReadonlyArray<{
    readonly instanceId: Id;
    readonly driver: string;
    readonly enabled: boolean;
    readonly installed: boolean;
  }>,
): Id | null {
  return (
    providers.find(
      (provider) => provider.driver === "grok" && provider.enabled && provider.installed,
    )?.instanceId ?? null
  );
}
