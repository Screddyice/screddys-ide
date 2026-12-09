import type { OrchestrationV2Subagent } from "@t3tools/contracts";

/** The thread's own agent while its turn runs, plus every subagent of it that is running now. */
export function runningAgentCount(input: {
  readonly threadRunning: boolean;
  readonly subagents: ReadonlyArray<Pick<OrchestrationV2Subagent, "status">>;
}): number {
  const subagents = input.subagents.filter((agent) => agent.status === "running").length;
  return (input.threadRunning ? 1 : 0) + subagents;
}

export function runningAgentLabel(count: number): string {
  return `${count} ${count === 1 ? "agent" : "agents"} running`;
}
