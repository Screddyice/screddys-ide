import type { ComponentPropsWithoutRef } from "react";

import { cn } from "../lib/utils";
import { useWorkspaceChromeHidden } from "../workspaceChromeHidden";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../workspaceTitlebar";
import { WorkspaceChromeHideButton } from "./WorkspaceChromeHideButton";

export function WorkspacePageHeader({
  electron = false,
  reserveNativeControls = electron,
  besidePanelToggle = false,
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"header"> & {
  readonly electron?: boolean;
  readonly reserveNativeControls?: boolean;
  /** The window's right panel toggle sits in this header's corner, so the eye goes to its left. */
  readonly besidePanelToggle?: boolean;
}) {
  const [hidden] = useWorkspaceChromeHidden();
  if (hidden) return null;
  return (
    <header
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)]! min-h-[var(--workspace-topbar-height)]! max-h-[var(--workspace-topbar-height)]! shrink-0 items-center gap-3 pl-(--workspace-gutter-start) pr-workspace-page-chrome [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left,padding-right] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
        electron && "drag-region",
        reserveNativeControls && "wco:pr-workspace-page-chrome-native",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        className,
      )}
      {...props}
    >
      {children}
      <div
        className={cn(
          "absolute top-1/2 right-[var(--workspace-gutter-end)] z-10 flex -translate-y-1/2 items-center [-webkit-app-region:no-drag]",
          reserveNativeControls && "wco:right-[var(--workspace-native-controls-inset)]",
          besidePanelToggle &&
            "right-[calc(var(--workspace-controls-right)+2.375rem)] wco:right-[calc(var(--workspace-controls-right)+2.375rem)]",
        )}
      >
        <WorkspaceChromeHideButton />
      </div>
    </header>
  );
}
