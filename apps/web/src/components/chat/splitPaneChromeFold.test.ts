import { describe, expect, it } from "vite-plus/test";

import {
  buildFoldedChromeItems,
  CHAT_HEADER_FOLD,
  foldedChromeForWidth,
  paneChromeMenuId,
  parsePaneChromeMenuId,
} from "./splitPaneChromeFold";

describe("foldedChromeForWidth", () => {
  it("folds the light/dark toggle and toolbar eye below 36rem and the split picker below 24rem", () => {
    expect(foldedChromeForWidth(700, 16)).toEqual({ appearanceAndToolbar: false, split: false });
    expect(foldedChromeForWidth(576, 16)).toEqual({ appearanceAndToolbar: false, split: false });
    expect(foldedChromeForWidth(575, 16)).toEqual({ appearanceAndToolbar: true, split: false });
    expect(foldedChromeForWidth(384, 16)).toEqual({ appearanceAndToolbar: true, split: false });
    expect(foldedChromeForWidth(383, 16)).toEqual({ appearanceAndToolbar: true, split: true });
  });

  it("folds the single-pane header, which is measured without its padding, later", () => {
    const folded = (width: number) => foldedChromeForWidth(width, 16, CHAT_HEADER_FOLD);
    expect(folded(416)).toEqual({ appearanceAndToolbar: false, split: false });
    expect(folded(415)).toEqual({ appearanceAndToolbar: true, split: false });
    expect(folded(256)).toEqual({ appearanceAndToolbar: true, split: false });
    expect(folded(255)).toEqual({ appearanceAndToolbar: true, split: true });
  });

  it("follows the root font size, like the container queries do", () => {
    expect(foldedChromeForWidth(700, 20).appearanceAndToolbar).toBe(true);
    expect(foldedChromeForWidth(576, 0).appearanceAndToolbar).toBe(false);
  });
});

describe("buildFoldedChromeItems", () => {
  const base = { nextAppearance: "light", paneCount: 2 } as const;

  it("lists nothing while every icon is visible", () => {
    expect(
      buildFoldedChromeItems({
        ...base,
        folded: { appearanceAndToolbar: false, split: false },
        hasSplitControl: true,
      }),
    ).toEqual([]);
  });

  it("lists the appearance toggle and the toolbar eye once they fold", () => {
    const items = buildFoldedChromeItems({
      ...base,
      folded: { appearanceAndToolbar: true, split: false },
      hasSplitControl: true,
    });
    expect(items.map((item) => item.label)).toEqual(["Switch to light mode", "Hide toolbar"]);
  });

  it("adds the split picker as a submenu only for the pane that carries it", () => {
    const folded = { appearanceAndToolbar: true, split: true };
    const withSplit = buildFoldedChromeItems({ ...base, folded, hasSplitControl: true });
    const split = withSplit.find((item) => item.label === "Split screen");
    expect(split?.children?.map((item) => [item.label, item.checked])).toEqual([
      ["Single pane", false],
      ["2 panes", true],
      ["3 panes", false],
      ["4 panes", false],
    ]);
    const without = buildFoldedChromeItems({ ...base, folded, hasSplitControl: false });
    expect(without.some((item) => item.label === "Split screen")).toBe(false);
  });
});

it("round-trips menu ids and ignores ids it does not own", () => {
  for (const action of ["hide-toolbar", "toggle-appearance", "split:1", "split:4"] as const) {
    expect(parsePaneChromeMenuId(paneChromeMenuId(action))).toBe(action);
  }
  expect(parsePaneChromeMenuId("pin")).toBeNull();
  expect(parsePaneChromeMenuId("pane-chrome:split:9")).toBeNull();
  expect(parsePaneChromeMenuId("pane-chrome:nope")).toBeNull();
});
