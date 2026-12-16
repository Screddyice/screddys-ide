import { use } from "react";
import type { ContextMenuItem } from "@t3tools/contracts";

import { SplitContext } from "../components/chat/SplitThreadButton";
import {
  buildFoldedChromeItems,
  foldedChromeForWidth,
  parsePaneChromeMenuId,
} from "../components/chat/splitPaneChromeFold";
import { useWorkspaceChromeHidden } from "../workspaceChromeHidden";
import { useTheme } from "./useTheme";

/**
 * The header icons a split pane folded into its "..." menu, measured from the pane header that was
 * clicked so the menu always lists exactly the icons the CSS hid at that width.
 */
export function useSplitPaneChromeMenu() {
  const split = use(SplitContext);
  const [, setChromeHidden] = useWorkspaceChromeHidden();
  const { resolvedTheme, setAppearanceMode } = useTheme();
  const nextAppearance = resolvedTheme === "dark" ? "light" : "dark";

  return {
    items(anchor: HTMLElement | null): ReadonlyArray<ContextMenuItem<string>> {
      const header = anchor?.closest<HTMLElement>("[data-split-pane-header]") ?? null;
      const pane = header?.closest<HTMLElement>("[data-split-layout-pane]") ?? header;
      if (!pane || !split) return [];
      const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return buildFoldedChromeItems({
        folded: foldedChromeForWidth(pane.getBoundingClientRect().width, rootFont),
        hasSplitControl: header?.hasAttribute("data-split-pane-leading") ?? false,
        nextAppearance,
        paneCount: split.paneCount,
      });
    },
    /** Runs a folded-icon action; false when the id is not one of ours. */
    run(id: string): boolean {
      const action = parsePaneChromeMenuId(id);
      if (!action) return false;
      if (action === "hide-toolbar") setChromeHidden(true);
      else if (action === "toggle-appearance") setAppearanceMode(nextAppearance);
      else {
        const count = Number(action.slice("split:".length));
        if (count === 1 || count === 2 || count === 3 || count === 4) split?.setPaneCount(count);
      }
      return true;
    },
  };
}
