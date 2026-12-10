import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { MissionControlConnectors } from "./MissionControlConnectors";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

/** Every connector that can feed Mission Control context, on a page of its own. */
export function MissionControlConnectionsPage() {
  return (
    <SidebarInset
      {...workspaceAreaProps("connections", 1, "Connections")}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 py-6">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Connections</h1>
          <MissionControlConnectors />
        </div>
      </div>
    </SidebarInset>
  );
}
