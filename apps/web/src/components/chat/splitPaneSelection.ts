/**
 * Pure split-pane open rules: clicking a thread already on screen only focuses
 * that pane, and a new thread opens in another pane without moving the first.
 */
export const PRIMARY_PANE_ID = "primary";

export type SplitSlotModel = {
  readonly id: string;
  readonly primary: boolean;
  readonly threadKey: string | null;
  readonly selection: string;
  readonly draftId?: string;
};

export type PlanSplitThreadOpenResult =
  | { readonly action: "ignore" }
  | {
      readonly action: "apply";
      readonly slots: readonly SplitSlotModel[];
      readonly focusedPaneId: string;
    };

function threadKeyInSlot(slot: SplitSlotModel, primaryThreadKey: string | null): string | null {
  return slot.primary ? primaryThreadKey : slot.threadKey;
}

export function findSlotIdForThread(
  slots: readonly SplitSlotModel[],
  primaryThreadKey: string | null,
  threadKey: string,
): string | null {
  return slots.find((slot) => threadKeyInSlot(slot, primaryThreadKey) === threadKey)?.id ?? null;
}

/** Never targets the first visual pane when another pane exists. */
export function pickSecondaryTargetId(
  slots: readonly SplitSlotModel[],
  focusedPaneId: string | null,
): string | null {
  if (slots.length < 2) return null;
  const candidates = slots.slice(1);
  const isBlank = (slot: SplitSlotModel) =>
    !slot.primary && slot.threadKey === null && !slot.draftId;
  const blanks = candidates.filter(isBlank);
  if (blanks.length > 0) {
    return blanks.find((slot) => slot.id !== focusedPaneId)?.id ?? blanks[0]?.id ?? null;
  }
  const writable = candidates.filter((slot) => !slot.primary);
  if (writable.length === 0) return null;
  const unfocused = writable.filter((slot) => slot.id !== focusedPaneId);
  return unfocused[0]?.id ?? writable[0]?.id ?? null;
}

function remapPrimaryToExistingSlot(
  slots: readonly SplitSlotModel[],
  existingId: string,
  previousPrimaryKey: string | null,
  requestedKey: string,
): readonly SplitSlotModel[] {
  return slots.map((slot) => {
    if (slot.primary) {
      return {
        id: existingId,
        primary: false,
        threadKey: previousPrimaryKey,
        selection: previousPrimaryKey ?? "",
      };
    }
    if (slot.id === existingId) {
      return {
        id: PRIMARY_PANE_ID,
        primary: true,
        threadKey: requestedKey,
        selection: "",
      };
    }
    return slot;
  });
}

export function planSplitThreadOpen(input: {
  readonly slots: readonly SplitSlotModel[];
  readonly focusedPaneId: string | null;
  readonly primaryThreadKey: string | null;
  readonly requestedKey: string;
  readonly source: "sidebar" | "route";
}): PlanSplitThreadOpenResult {
  const { slots, focusedPaneId, primaryThreadKey, requestedKey, source } = input;
  if (slots.length < 2 || requestedKey.length === 0) return { action: "ignore" };

  const existingId = findSlotIdForThread(slots, primaryThreadKey, requestedKey);

  if (source === "sidebar") {
    if (existingId) {
      return { action: "apply", slots, focusedPaneId: existingId };
    }
    const targetId = pickSecondaryTargetId(slots, focusedPaneId);
    if (!targetId) return { action: "ignore" };
    return {
      action: "apply",
      focusedPaneId: targetId,
      slots: slots.map((slot) => {
        if (slot.id !== targetId || slot.primary) return slot;
        const { draftId: _draftId, ...rest } = slot;
        return {
          ...rest,
          threadKey: requestedKey,
          selection: requestedKey,
        };
      }),
    };
  }

  if (!existingId) return { action: "ignore" };
  const existing = slots.find((slot) => slot.id === existingId);
  if (!existing || existing.primary) return { action: "ignore" };

  return {
    action: "apply",
    focusedPaneId: PRIMARY_PANE_ID,
    slots: remapPrimaryToExistingSlot(slots, existing.id, primaryThreadKey, requestedKey),
  };
}
