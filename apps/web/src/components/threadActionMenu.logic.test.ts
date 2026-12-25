import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  promptMode: null,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("checks the thread's prompt mode, and hides the choice on servers without one", () => {
    const promptMode = (state: Partial<ThreadActionMenuState>) =>
      buildThreadActionMenuItems({ ...baseState, ...state }).find(
        (item) => item.id === "prompt-mode",
      );
    expect(
      promptMode({ promptMode: "auto" })?.children?.map((child) => [child.id, child.checked]),
    ).toEqual([
      ["prompt-mode:auto", true],
      ["prompt-mode:standard", false],
    ]);
    expect(promptMode({ promptMode: "auto", canOperate: false })?.disabled).toBe(true);
    expect(promptMode({ promptMode: null })).toBeUndefined();
  });

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
  });
});

it("leads from a thread to another machine: continue, set the project up, or pair one", () => {
  const cloud = {
    environmentId: EnvironmentId.make("cloud"),
    projectId: ProjectId.make("p"),
    label: "Cloud box",
  };
  const laptop = { environmentId: EnvironmentId.make("laptop"), label: "Laptop" };
  const children = (transfer: NonNullable<ThreadActionMenuState["transfer"]>) =>
    buildThreadActionMenuItems({ ...baseState, canOperate: false, transfer })
      .find((item) => item.id === "transfer")
      ?.children?.map((child) => [child.id, child.label, child.separatorBefore ?? false]);

  expect(children({ targets: [cloud], setupTargets: [laptop] })).toEqual([
    ["transfer:cloud", "Cloud box", false],
    ["transfer-setup:laptop", "Set up on Laptop…", false],
    ["transfer-pair", "Pair another machine…", true],
  ]);
  // With nothing paired, pairing is the only way forward and needs no divider.
  expect(children({ targets: [], setupTargets: [] })).toEqual([
    ["transfer-pair", "Pair another machine…", false],
  ]);
  for (const id of ["transfer:cloud", "transfer-setup:laptop", "transfer-pair"] as const) {
    expect(threadActionRequiresOperate(id)).toBe(false);
  }
  expect(buildThreadActionMenuItems(baseState).some((item) => item.id === "transfer")).toBe(false);
});
