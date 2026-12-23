import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useWorkspaceChromeHidden } from "../workspaceChromeHidden";
import { MissionControlConnectors } from "./MissionControlConnectors";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

/** Every connector that can feed Mission Control context, on a page of its own. */
export function MissionControlConnectionsPage() {
  const [chromeHidden] = useWorkspaceChromeHidden();
  return (
    <SidebarInset
      {...workspaceAreaProps("connections", 1, "Connections")}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} />
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 pb-6",
          chromeHidden ? "pt-workspace-chrome-hidden" : "pt-6",
        )}
      >
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Connections</h1>
          <MissionControlConnectors />
        </div>
      </div>
    </SidebarInset>
  );
}
