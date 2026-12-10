import { MoonStarIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { setBannersSilent, useBannersSilent } from "../bannerSilence";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Silent mode hides banners; the filled moon shows it is on. */
export function SilentModeButton({
  render,
}: {
  readonly render: ComponentProps<typeof TooltipTrigger>["render"];
}) {
  const silent = useBannersSilent();
  const label = silent ? "Silent mode is on: show banners" : "Silent mode: hide banners";
  return (
    <Tooltip>
      <TooltipTrigger
        render={render}
        aria-label={label}
        aria-pressed={silent}
        onClick={() => setBannersSilent(!silent)}
      >
        <MoonStarIcon aria-hidden fill={silent ? "currentColor" : "none"} />
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}
