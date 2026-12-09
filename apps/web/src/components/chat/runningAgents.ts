import type { OrchestrationV2Subagent } from "@t3tools/contracts";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";

export interface RunningAgents {
  readonly threadRunning: boolean;
  /** The thread's subagents that are running now, with display names. */
  readonly subagents: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

export function runningAgents(input: {
  readonly threadRunning: boolean;
  readonly subagents: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "status" | "title"> & { readonly id: string }
  >;
}): RunningAgents {
  return {
    threadRunning: input.threadRunning,
    subagents: input.subagents
      .filter((agent) => agent.status === "running")
      .map((agent) => ({
        id: agent.id,
        name: agent.title ? formatSubagentDisplayTitle(agent.title) : "Subagent",
      })),
  };
}

/** `null` when nothing is running, so the header shows no badge. */
export function runningAgentsLabel(agents: RunningAgents): string | null {
  const count = agents.subagents.length;
  const subagents = `${count} ${count === 1 ? "subagent" : "subagents"}`;
  if (agents.threadRunning) return count === 0 ? "Agent running" : `Agent + ${subagents} running`;
  return count === 0 ? null : `${subagents} running`;
}
