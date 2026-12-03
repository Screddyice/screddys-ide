import {
  CONTEXT_LIMITS,
  type ContextGraphInput,
  shownPriorities,
} from "./MissionControlContextGraph.logic";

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
  // The same caps the map draws with, so the draft never names something the map does not show.
  const projects = input.projects.slice(0, CONTEXT_LIMITS.projects);
  const threads = input.threads.slice(0, CONTEXT_LIMITS.threads);
  // Exactly the priorities the map draws. Lessons are dated context, not work that could be done
  // or stale, so they stay out.
  const items = shownPriorities(input.items);
  const agents = input.agents.slice(0, CONTEXT_LIMITS.agents);
  const machine = new Map(input.environments.map((entry) => [entry.id, entry.label]));
  // A machine without a label gets a neutral number, never its internal id, and keeps that number
  // so two unlabelled machines stay distinguishable.
  const unlabelled = new Map<string, string>();
  const machineName = (environmentId: string) => {
    const label = machine.get(environmentId);
    if (label) return label;
    if (!unlabelled.has(environmentId)) {
      // Skip any number a real machine is already called, so two headings never match.
      const taken = new Set([...machine.values(), ...unlabelled.values()]);
      let number = 1;
      while (taken.has(`machine ${number}`)) number += 1;
      unlabelled.set(environmentId, `machine ${number}`);
    }
    return unlabelled.get(environmentId)!;
  };
  const titleCount = new Map<string, number>();
  for (const project of projects)
    titleCount.set(project.title, (titleCount.get(project.title) ?? 0) + 1);
  // Same-named projects on different machines are different places: name the machine to tell them apart.
  const heading = new Map(
    projects.map((project) => [
      project.key,
      (titleCount.get(project.title) ?? 0) > 1
        ? `${project.title} (${machineName(project.environmentId)})`
        : project.title,
    ]),
  );
  const byProject = new Map<string, { heading: string; threads: string[] }>();
  for (const thread of threads) {
    const key =
      thread.projectKey !== null && heading.has(thread.projectKey) ? thread.projectKey : "";
    const group = byProject.get(key) ?? { heading: heading.get(key) ?? "No project", threads: [] };
    group.threads.push(`${thread.title} (${thread.provider})`);
    byProject.set(key, group);
  }
  const section = (title: string, lines: readonly string[]) =>
    lines.length > 0 ? [`${title}\n${collapse(lines).join("\n")}`] : [];
  return [
    "Help me organize my context in Screddy and clean it up. This is everything on my Mission Control context map right now.",
    "Threads, by project:",
    ...[...byProject.values()].map(
      (group) => `${group.heading}\n${collapse(group.threads).join("\n")}`,
    ),
    ...section(
      "Priorities:",
      items.map((item) => `${item.title} (${item.source})`),
    ),
    ...section(
      "Agents running outside Screddy:",
      agents.map((agent) => `${agent.title} (${agent.source})`),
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
