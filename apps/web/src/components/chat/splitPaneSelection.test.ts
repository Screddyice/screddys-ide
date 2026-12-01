import { describe, expect, it } from "vite-plus/test";

import {
  PRIMARY_PANE_ID,
  findSlotIdForThread,
  pickSecondaryTargetId,
  planSplitThreadOpen,
  type SplitSlotModel,
} from "./splitPaneSelection";

const primary = (threadKey: string | null): SplitSlotModel => ({
  id: PRIMARY_PANE_ID,
  primary: true,
  threadKey,
  selection: "",
});

const pane = (id: string, threadKey: string | null, draftId?: string): SplitSlotModel => ({
  id,
  primary: false,
  threadKey,
  selection: threadKey ?? "",
  ...(draftId ? { draftId } : {}),
});

describe("pickSecondaryTargetId", () => {
  it("never targets the first visual pane when another pane exists", () => {
    const slots = [primary("A"), pane("p2", null), pane("p3", "C")];
    expect(pickSecondaryTargetId(slots, PRIMARY_PANE_ID)).toBe("p2");
    expect(pickSecondaryTargetId(slots, "p2")).toBe("p2");
  });

  it("prefers a blank non-focused pane over a filled one", () => {
    const slots = [primary("A"), pane("p2", "B"), pane("p3", null)];
    expect(pickSecondaryTargetId(slots, PRIMARY_PANE_ID)).toBe("p3");
    expect(pickSecondaryTargetId(slots, "p3")).toBe("p3");
  });

  it("replaces an unfocused filled secondary when every secondary is filled", () => {
    const slots = [primary("A"), pane("p2", "B"), pane("p3", "C")];
    expect(pickSecondaryTargetId(slots, PRIMARY_PANE_ID)).toBe("p2");
    expect(pickSecondaryTargetId(slots, "p2")).toBe("p3");
  });

  it("returns null for a single pane or when no writable secondary exists", () => {
    expect(pickSecondaryTargetId([primary("A")], PRIMARY_PANE_ID)).toBeNull();
    expect(pickSecondaryTargetId([pane("p1", "A"), primary("B")], PRIMARY_PANE_ID)).toBeNull();
  });
});

describe("planSplitThreadOpen", () => {
  const twoPane = [primary("A"), pane("p2", "B")];

  it("focuses an already open pane without changing slots or reordering", () => {
    const plan = planSplitThreadOpen({
      slots: twoPane,
      focusedPaneId: PRIMARY_PANE_ID,
      primaryThreadKey: "A",
      requestedKey: "B",
      source: "sidebar",
    });
    expect(plan).toEqual({ action: "apply", slots: twoPane, focusedPaneId: "p2" });
    if (plan.action === "apply") {
      expect(plan.slots.map((slot) => slot.id)).toEqual([PRIMARY_PANE_ID, "p2"]);
    }
  });

  it("focuses the first pane when that thread is already there", () => {
    const plan = planSplitThreadOpen({
      slots: twoPane,
      focusedPaneId: "p2",
      primaryThreadKey: "A",
      requestedKey: "A",
      source: "sidebar",
    });
    expect(plan).toEqual({ action: "apply", slots: twoPane, focusedPaneId: PRIMARY_PANE_ID });
  });

  it("opens a new thread in the other pane and leaves the first pane in place", () => {
    const plan = planSplitThreadOpen({
      slots: twoPane,
      focusedPaneId: PRIMARY_PANE_ID,
      primaryThreadKey: "A",
      requestedKey: "C",
      source: "sidebar",
    });
    expect(plan.action).toBe("apply");
    if (plan.action !== "apply") return;
    expect(plan.focusedPaneId).toBe("p2");
    expect(
      plan.slots.map((slot) => [slot.id, slot.threadKey ?? (slot.primary ? "A" : null)]),
    ).toEqual([
      [PRIMARY_PANE_ID, "A"],
      ["p2", "C"],
    ]);
    expect(plan.slots[0]).toEqual(twoPane[0]);
  });

  it("clears a draft when a new thread replaces that secondary pane", () => {
    const slots = [primary("A"), pane("p2", null, "draft-1")];
    const plan = planSplitThreadOpen({
      slots,
      focusedPaneId: PRIMARY_PANE_ID,
      primaryThreadKey: "A",
      requestedKey: "C",
      source: "sidebar",
    });
    expect(plan.action).toBe("apply");
    if (plan.action !== "apply") return;
    expect(plan.slots[1]).toEqual({
      id: "p2",
      primary: false,
      threadKey: "C",
      selection: "C",
    });
  });

  it("ignores a sidebar click in single-pane mode so the route can change", () => {
    expect(
      planSplitThreadOpen({
        slots: [primary("A")],
        focusedPaneId: PRIMARY_PANE_ID,
        primaryThreadKey: "A",
        requestedKey: "C",
        source: "sidebar",
      }),
    ).toEqual({ action: "ignore" });
  });

  it("retargets the primary identity in place when the route lands on an already open pane", () => {
    const plan = planSplitThreadOpen({
      slots: twoPane,
      focusedPaneId: PRIMARY_PANE_ID,
      primaryThreadKey: "A",
      requestedKey: "B",
      source: "route",
    });
    expect(plan.action).toBe("apply");
    if (plan.action !== "apply") return;
    expect(plan.focusedPaneId).toBe(PRIMARY_PANE_ID);
    expect(plan.slots.map((slot) => [slot.id, slot.primary, slot.threadKey])).toEqual([
      ["p2", false, "A"],
      [PRIMARY_PANE_ID, true, "B"],
    ]);
  });

  it("does not clear or move panes when the route changes to a new thread", () => {
    const plan = planSplitThreadOpen({
      slots: twoPane,
      focusedPaneId: PRIMARY_PANE_ID,
      primaryThreadKey: "A",
      requestedKey: "C",
      source: "route",
    });
    expect(plan).toEqual({ action: "ignore" });
  });

  it("finds the pane already showing a thread", () => {
    expect(findSlotIdForThread(twoPane, "A", "A")).toBe(PRIMARY_PANE_ID);
    expect(findSlotIdForThread(twoPane, "A", "B")).toBe("p2");
    expect(findSlotIdForThread(twoPane, "A", "C")).toBeNull();
  });
});
