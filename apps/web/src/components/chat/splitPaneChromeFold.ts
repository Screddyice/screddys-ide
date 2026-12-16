import type { ContextMenuItem } from "@t3tools/contracts";

import type { SplitPaneCount } from "./SplitThreadButton";

/**
 * Split pane headers adapt to the width of their own pane, not the window. Below these pane widths
 * the lower-priority icons leave the header and move into the pane's "..." menu. The CSS and the
 * menu share these numbers so an icon is never both shown and listed, or neither.
 */
const PANE_FOLD_APPEARANCE_REM = 36;
const PANE_FOLD_SPLIT_REM = 24;

/** Tailwind container-query classes keyed to the thresholds above (pane container `chat-pane`). */
export const FOLD_HIDE_BELOW_APPEARANCE_CLASS = "@max-[36rem]/chat-pane:hidden";
export const FOLD_HIDE_BELOW_SPLIT_CLASS = "@max-[24rem]/chat-pane:hidden";

const PANE_CHROME_MENU_PREFIX = "pane-chrome:";

export interface FoldedChrome {
  /** Hide-toolbar eye and the light/dark toggle. */
  readonly appearanceAndToolbar: boolean;
  /** The split-screen layout picker. */
  readonly split: boolean;
}

export function foldedChromeForWidth(paneWidthPx: number, rootFontPx: number): FoldedChrome {
  const rem = paneWidthPx / (rootFontPx > 0 ? rootFontPx : 16);
  return {
    appearanceAndToolbar: rem < PANE_FOLD_APPEARANCE_REM,
    split: rem < PANE_FOLD_SPLIT_REM,
  };
}

export type PaneChromeAction = "hide-toolbar" | "toggle-appearance" | `split:${SplitPaneCount}`;

const layoutLabels: Record<SplitPaneCount, string> = {
  1: "Single pane",
  2: "2 panes",
  3: "3 panes",
  4: "4 panes",
};

export function paneChromeMenuId(action: PaneChromeAction): string {
  return `${PANE_CHROME_MENU_PREFIX}${action}`;
}

export function parsePaneChromeMenuId(id: string): PaneChromeAction | null {
  if (!id.startsWith(PANE_CHROME_MENU_PREFIX)) return null;
  const action = id.slice(PANE_CHROME_MENU_PREFIX.length);
  if (action === "hide-toolbar" || action === "toggle-appearance") return action;
  const match = /^split:([1-4])$/.exec(action);
  return match ? (action as PaneChromeAction) : null;
}

/** Menu entries for the icons the pane header folded away at this width. */
export function buildFoldedChromeItems(options: {
  readonly folded: FoldedChrome;
  /** Whether this pane's header carries the workspace split control. */
  readonly hasSplitControl: boolean;
  readonly nextAppearance: "light" | "dark";
  readonly paneCount: SplitPaneCount | null;
}): ReadonlyArray<ContextMenuItem<string>> {
  const items: ContextMenuItem<string>[] = [];
  if (options.folded.appearanceAndToolbar) {
    items.push({
      id: paneChromeMenuId("toggle-appearance"),
      label: `Switch to ${options.nextAppearance} mode`,
      icon: options.nextAppearance === "dark" ? "moon" : "sun",
    });
    items.push({
      id: paneChromeMenuId("hide-toolbar"),
      label: "Hide toolbar",
      icon: "eye-off",
    });
  }
  if (options.folded.split && options.hasSplitControl && options.paneCount !== null) {
    const paneCount = options.paneCount;
    items.push({
      id: paneChromeMenuId(`split:${paneCount}`),
      label: "Split screen",
      icon: "columns-2",
      children: ([1, 2, 3, 4] as const).map((count) => ({
        id: paneChromeMenuId(`split:${count}`),
        label: layoutLabels[count],
        checked: count === paneCount,
      })),
    });
  }
  const first = items[0];
  if (first) items[0] = { ...first, separatorBefore: false };
  return items;
}
