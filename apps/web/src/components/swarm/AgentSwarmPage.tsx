import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useWorkspaceChromeHidden } from "../../workspaceChromeHidden";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AgentSwarmView, useAgentSwarm } from "./AgentSwarm";

/** A page of its own for the live swarm, so it never sits over a thread or the editor. */
export function AgentSwarmPage() {
  const [chromeHidden] = useWorkspaceChromeHidden();
  const { view, routes, failed } = useAgentSwarm();
  return (
    <SidebarInset
      {...workspaceAreaProps("swarm", 1, "Agent Swarm")}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} />
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 pb-6",
          chromeHidden ? "pt-workspace-chrome-hidden" : "pt-6",
        )}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
          <AgentSwarmView view={view} routes={routes} failed={failed} />
        </div>
      </div>
    </SidebarInset>
  );
}
