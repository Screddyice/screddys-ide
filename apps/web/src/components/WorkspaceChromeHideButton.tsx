import { EyeIcon, EyeOffIcon } from "lucide-react";

import { isElectron } from "../env";
import { useWorkspaceChromeHidden } from "../workspaceChromeHidden";
import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const hideTrigger = (
  <Button variant="ghost" size="icon-sm" className="[-webkit-app-region:no-drag]" />
);

/** Ghost eye that sits in the toolbar row and hides workspace chrome. */
export function WorkspaceChromeHideButton() {
  const [, setHidden] = useWorkspaceChromeHidden();
  return (
    <Tooltip>
      <TooltipTrigger
        render={hideTrigger}
        aria-label="Hide toolbar"
        onClick={() => setHidden(true)}
      >
        <EyeOffIcon aria-hidden />
      </TooltipTrigger>
      <TooltipPopup side="bottom">Hide toolbar</TooltipPopup>
    </Tooltip>
  );
}

/**
 * When the toolbar is hidden, one floating iOS-style glass eye in the top-right
 * corner restores it. A thin drag strip keeps the macOS window movable.
 */
export function WorkspaceChromeRevealLayer() {
  const [hidden, setHidden] = useWorkspaceChromeHidden();
  if (!hidden) return null;
  return (
    <>
      {isElectron ? (
        <div
          aria-hidden
          data-workspace-chrome-drag=""
          className="pointer-events-auto fixed inset-x-0 top-0 z-40 h-3 drag-region"
        />
      ) : null}
      <div
        className="pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] z-50 flex h-[var(--workspace-topbar-height)] items-center [-webkit-app-region:no-drag]"
        data-workspace-chrome-reveal=""
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="chrome-glass-button pointer-events-auto flex size-8 items-center justify-center rounded-full text-foreground"
              />
            }
            aria-label="Show toolbar"
            onClick={() => setHidden(false)}
          >
            <EyeIcon className="size-4" aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="bottom">Show toolbar</TooltipPopup>
        </Tooltip>
      </div>
    </>
  );
}
