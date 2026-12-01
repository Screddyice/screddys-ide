import { expect, it } from "vite-plus/test";

import {
  splitPaneChromeAttrs,
  splitPaneChromeClass,
  splitPaneHeaderClass,
} from "./SplitPaneThreadSelector";

it("keeps first-row headers on the titlebar and reserves room for workspace controls", () => {
  expect(splitPaneChromeClass(0, 2)).toBe("h-[var(--workspace-topbar-height)]");
  expect(splitPaneChromeAttrs(0, 2, { leadingControls: true })).toEqual({
    "data-split-pane-leading": "",
    "data-split-pane-trailing": "stacked",
  });
  expect(splitPaneChromeClass(1, 2)).toBe(
    "@min-[36rem]/split-workspace:h-[var(--workspace-topbar-height)]",
  );
  expect(splitPaneChromeAttrs(1, 2)).toEqual({ "data-split-pane-trailing": "wide" });

  expect(splitPaneChromeClass(0, 3)).toBe("h-[var(--workspace-topbar-height)]");
  expect(splitPaneChromeAttrs(0, 3, { leadingControls: true })).toEqual({
    "data-split-pane-leading": "",
    "data-split-pane-trailing": "",
  });
  expect(splitPaneChromeClass(1, 3)).toBe("h-8");
  expect(splitPaneChromeAttrs(1, 3)).toEqual({});

  expect(splitPaneChromeClass(2, 4)).toBe("h-8");
  expect(splitPaneHeaderClass).toContain("px-1.5");
  expect(splitPaneHeaderClass).not.toContain("h-8");
});
