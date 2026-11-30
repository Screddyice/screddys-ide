import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AgentSwarmView, useAgentSwarm } from "./AgentSwarm";

/** A page of its own for the live swarm, so it never sits over a thread or the editor. */
export function AgentSwarmPage() {
  const { view, routes, failed } = useAgentSwarm();
  return (
    <SidebarInset
      {...workspaceAreaProps("swarm", 1, "Agent Swarm")}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 py-6">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
          <h1 className="text-xl font-semibold tracking-tight">Agent Swarm</h1>
          <AgentSwarmView view={view} routes={routes} failed={failed} />
        </div>
      </div>
    </SidebarInset>
  );
}
