import { EllipsisIcon } from "lucide-react";

import { useSplitPaneChromeMenu } from "../../hooks/useSplitPaneChromeMenu";
import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

/**
 * "..." that appears only once a pane header has folded icons away, for headers with no
 * visible thread actions button. It lists exactly the icons hidden at the pane's current width.
 */
export function SplitPaneChromeOverflowButton({ className }: { readonly className?: string }) {
  const menu = useSplitPaneChromeMenu();
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="More pane actions"
      aria-haspopup="menu"
      data-split-chrome-overflow
      className={cn(
        // Keep in step with PANE_FOLD and CHAT_HEADER_FOLD in splitPaneChromeFold.ts.
        "hidden shrink-0 [-webkit-app-region:no-drag] @max-[36rem]/chat-pane:inline-flex @max-[26rem]/chat-header:inline-flex",
        className,
      )}
      onClick={(event) => {
        const anchor = event.currentTarget;
        const items = menu.items(anchor);
        const api = readLocalApi();
        if (items.length === 0 || !api) return;
        const rect = anchor.getBoundingClientRect();
        void api.contextMenu
          .show<string>(items, { x: rect.left, y: rect.bottom + 4 })
          .then((id) => {
            if (id) menu.run(id);
          });
      }}
    >
      <EllipsisIcon aria-hidden />
    </Button>
  );
}
