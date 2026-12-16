import { describe, expect, it } from "vite-plus/test";

import {
  dropZonePlacesSourceFirst,
  orientationForDropZone,
  splitDropZoneAt,
} from "./splitPaneOrientation";

const rect = { left: 100, top: 50, width: 400, height: 300 };

describe("splitDropZoneAt", () => {
  it("maps each edge band to its zone and the middle to a swap", () => {
    expect(splitDropZoneAt(rect, { x: 300, y: 200 })).toBe("center");
    expect(splitDropZoneAt(rect, { x: 300, y: 60 })).toBe("top");
    expect(splitDropZoneAt(rect, { x: 300, y: 340 })).toBe("bottom");
    expect(splitDropZoneAt(rect, { x: 110, y: 200 })).toBe("left");
    expect(splitDropZoneAt(rect, { x: 490, y: 200 })).toBe("right");
  });

  it("chooses the nearest edge in a corner", () => {
    expect(splitDropZoneAt(rect, { x: 105, y: 80 })).toBe("left");
    expect(splitDropZoneAt(rect, { x: 140, y: 52 })).toBe("top");
  });
});

it("turns edge drops into layouts and keeps the layout for a middle drop", () => {
  expect(orientationForDropZone("bottom", "columns")).toBe("rows");
  expect(orientationForDropZone("top", "columns")).toBe("rows");
  expect(orientationForDropZone("left", "rows")).toBe("columns");
  expect(orientationForDropZone("right", "rows")).toBe("columns");
  expect(orientationForDropZone("center", "rows")).toBe("rows");
  expect(dropZonePlacesSourceFirst("top")).toBe(true);
  expect(dropZonePlacesSourceFirst("left")).toBe(true);
  expect(dropZonePlacesSourceFirst("bottom")).toBe(false);
  expect(dropZonePlacesSourceFirst("right")).toBe(false);
});
