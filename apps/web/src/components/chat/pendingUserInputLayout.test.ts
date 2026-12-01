import { expect, it } from "vite-plus/test";

import {
  PENDING_USER_INPUT_SCROLL_GAP_PX,
  PENDING_USER_INPUT_SCROLL_REM_CAP,
  PENDING_USER_INPUT_SCROLL_VIEWPORT_FRACTION,
  pendingUserInputScrollMaxHeight,
} from "./pendingUserInputLayout";

it("caps a long options list to the space left above the composer", () => {
  expect(
    pendingUserInputScrollMaxHeight({
      clipTop: 100,
      composerTop: 420,
      nonScrollDockHeight: 48,
      viewportHeight: 900,
      rootFontSizePx: 16,
    }),
  ).toBe(420 - 100 - PENDING_USER_INPUT_SCROLL_GAP_PX - 48);
});

it("keeps the existing 24rem and 40dvh upper bounds when the pane is tall", () => {
  const remCap = PENDING_USER_INPUT_SCROLL_REM_CAP * 16;
  const viewportCap = 2000 * PENDING_USER_INPUT_SCROLL_VIEWPORT_FRACTION;
  expect(
    pendingUserInputScrollMaxHeight({
      clipTop: 0,
      composerTop: 1800,
      nonScrollDockHeight: 40,
      viewportHeight: 2000,
      rootFontSizePx: 16,
    }),
  ).toBe(Math.min(remCap, viewportCap));
});

it("does not go below zero when the window is shorter than the title and composer", () => {
  expect(
    pendingUserInputScrollMaxHeight({
      clipTop: 200,
      composerTop: 220,
      nonScrollDockHeight: 48,
      viewportHeight: 300,
      rootFontSizePx: 16,
    }),
  ).toBe(0);
});

it("honors a custom gap", () => {
  expect(
    pendingUserInputScrollMaxHeight({
      clipTop: 0,
      composerTop: 300,
      nonScrollDockHeight: 50,
      viewportHeight: 800,
      rootFontSizePx: 16,
      gapPx: 12,
    }),
  ).toBe(238);
});
