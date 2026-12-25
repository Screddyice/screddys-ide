import * as Schema from "effect/Schema";

import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";

/** How two split panes sit: side by side (columns) or stacked (rows). */
export type SplitPaneOrientation = "columns" | "rows";

/** Where on the target pane a dragged pane was released. */
export type SplitPaneDropZone = "left" | "right" | "top" | "bottom" | "center";

const storageKey = "screddy:split-orientation:v1";
const StoredOrientation = Schema.Literals(["columns", "rows"]);

export function readSplitPaneOrientation(): SplitPaneOrientation {
  return readLocalStorageValue(storageKey, "columns", StoredOrientation);
}

export function saveSplitPaneOrientation(orientation: SplitPaneOrientation): void {
  writeLocalStorageValue(storageKey, orientation, "columns", StoredOrientation);
}

/** Fraction of a pane's width or height, measured from each edge, that counts as that edge. */
const SPLIT_DROP_EDGE_FRACTION = 0.3;

/**
 * Picks the drop zone for a pointer position inside a pane. Near the top or bottom edge the
 * panes stack; near the left or right edge they sit side by side; the middle keeps the swap.
 */
export function splitDropZoneAt(
  rect: { left: number; top: number; width: number; height: number },
  point: { x: number; y: number },
): SplitPaneDropZone {
  if (rect.width <= 0 || rect.height <= 0) return "center";
  const x = (point.x - rect.left) / rect.width;
  const y = (point.y - rect.top) / rect.height;
  const edges: ReadonlyArray<readonly [SplitPaneDropZone, number]> = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  let best: readonly [SplitPaneDropZone, number] = ["center", SPLIT_DROP_EDGE_FRACTION];
  for (const edge of edges) {
    if (edge[1] < best[1]) best = edge;
  }
  return best[0];
}

/** The orientation a drop zone asks for; the middle keeps the current one. */
export function orientationForDropZone(
  zone: SplitPaneDropZone,
  current: SplitPaneOrientation,
): SplitPaneOrientation {
  if (zone === "top" || zone === "bottom") return "rows";
  if (zone === "left" || zone === "right") return "columns";
  return current;
}

/** Whether the dragged pane should come before the pane it was dropped on. */
export function dropZonePlacesSourceFirst(zone: SplitPaneDropZone): boolean {
  return zone === "top" || zone === "left";
}
