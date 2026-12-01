import { ChevronDownIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { createContext, type ReactNode, type Ref } from "react";

import { Button } from "../ui/button";

/** Compact pane chrome. First-row headers opt into the window titlebar height separately. */
export const splitPaneHeaderClass =
  "flex shrink-0 items-center gap-1 border-b border-border px-1.5";

const titlebarHeightWideClass = "@min-[36rem]/split-workspace:h-[var(--workspace-topbar-height)]";

/** Height for a split pane header. Leading/trailing insets are data attributes. */
export function splitPaneChromeClass(index: number, paneCount: number): string {
  const titlebar =
    index === 0
      ? "h-[var(--workspace-topbar-height)]"
      : paneCount !== 3 && index === 1
        ? titlebarHeightWideClass
        : "";
  return titlebar || "h-8";
}

/** Padding hooks for the merged titlebar: leading split/theme cluster and trailing window controls. */
export function splitPaneChromeAttrs(
  index: number,
  paneCount: number,
  options: { readonly leadingControls?: boolean } = {},
): { "data-split-pane-leading"?: ""; "data-split-pane-trailing"?: "" | "stacked" | "wide" } {
  const attrs: {
    "data-split-pane-leading"?: "";
    "data-split-pane-trailing"?: "" | "stacked" | "wide";
  } = {};
  if (options.leadingControls && index === 0) attrs["data-split-pane-leading"] = "";
  if (paneCount === 3) {
    if (index === 0) attrs["data-split-pane-trailing"] = "";
  } else if (index === 0) {
    attrs["data-split-pane-trailing"] = "stacked";
  } else if (index === 1) {
    attrs["data-split-pane-trailing"] = "wide";
  }
  return attrs;
}

interface SplitPaneThreadSelectorProps {
  readonly paneNumber: number;
  readonly title: string | null;
  readonly pickerId: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly ref?: Ref<HTMLButtonElement>;
}

interface PrimarySplitPaneControlsProps extends SplitPaneThreadSelectorProps {
  readonly hidden: boolean;
  readonly onToggleHidden: () => void;
}

export const PrimarySplitPaneSelectorContext = createContext<{
  readonly controls: Omit<PrimarySplitPaneControlsProps, "title">;
  readonly picker: ReactNode;
  readonly headerClassName?: string;
  readonly headerAttrs?: {
    readonly "data-split-pane-leading"?: "";
    readonly "data-split-pane-trailing"?: "" | "stacked" | "wide";
  };
} | null>(null);

export function PrimarySplitPaneControls({
  hidden,
  onToggleHidden,
  ...selector
}: PrimarySplitPaneControlsProps) {
  const visibilityLabel = hidden ? "Show primary thread selector" : "Hide primary thread selector";
  return (
    <>
      {hidden ? <div className="flex-1" /> : <SplitPaneThreadSelector {...selector} />}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={visibilityLabel}
        title={visibilityLabel}
        onClick={onToggleHidden}
      >
        {hidden ? <EyeIcon aria-hidden /> : <EyeOffIcon aria-hidden />}
      </Button>
    </>
  );
}

export function SplitPaneThreadSelector({
  paneNumber,
  title,
  pickerId,
  open,
  onToggle,
  ref,
}: SplitPaneThreadSelectorProps) {
  return (
    <Button
      ref={ref}
      aria-label={`Choose a thread for pane ${paneNumber}`}
      aria-expanded={open}
      aria-controls={open ? pickerId : undefined}
      title={title ?? undefined}
      variant="outline"
      size="xs"
      className="min-w-0 flex-1 justify-between"
      onClick={onToggle}
    >
      <span className="min-w-0 truncate" dir="auto">
        {title ?? "Choose a thread"}
      </span>
      <ChevronDownIcon aria-hidden="true" className="size-3.5" />
    </Button>
  );
}
