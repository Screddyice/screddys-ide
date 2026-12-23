import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  type ChatCanvasMeasurements,
} from "./canvasStore";
import type { ChatCanvasPreview } from "./chatCanvasLayout";

const threadRef = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const otherThreadRef = { ...threadRef, threadId: ThreadId.make("thread-2") };
const measurements = (width: number, height = 900): ChatCanvasMeasurements => ({
  origin: { x: 260, y: 40 },
  width,
  height,
  padding: 48,
  maxChatWidth: 768,
  minChatWidth: 640,
  composerHeight: 180,
  timelineGutter: 0,
  findBar: null,
});
const preview: ChatCanvasPreview = {
  key: "browser:one",
  width: 320,
  position: null,
  source: { width: 1600, height: 1000 },
};

describe("chat canvas model", () => {
  it("shows the details card inline only where the canvas fits it beside the chat", () => {
    const resolve = (width: number) =>
      resolveChatCanvasModel({
        measurements: measurements(width),
        detailsCardMeasurement: null,
        threadRef,
        preview: null,
        detailsCardInlineOpen: true,
      }).detailsCardMode;
    expect(resolve(1400)).toBe("inline");
    expect(resolve(900)).toBe("popover");
  });

  it("moves the card into a popover when a preview below it leaves too little height", () => {
    const resolve = (fullContentHeight: number) =>
      resolveChatCanvasModel({
        measurements: measurements(1100, 300),
        detailsCardMeasurement: { threadRef, width: 280, fullContentHeight },
        threadRef,
        preview: { ...preview, position: { x: 760, y: 150 }, lastInteraction: "drag" },
        detailsCardInlineOpen: true,
      });
    const model = resolve(400);
    expect(model.layout.overlapsDetailsCard).toBe(true);
    expect(model.detailsCardMode).toBe("popover");
  });

  it("leaves the chat alone while the preview floats, and keeps its dock in window coordinates", () => {
    const resolve = (canvasPreview: ChatCanvasPreview | null) =>
      resolveChatCanvasModel({
        measurements: measurements(1100),
        detailsCardMeasurement: null,
        threadRef,
        preview: canvasPreview,
        detailsCardInlineOpen: false,
      });
    const docked = resolve(preview);
    const floating = resolve({ ...preview, floating: true });
    expect(floating.layout).toEqual(resolve(null).layout);
    expect(docked.layout.chat).not.toEqual(floating.layout.chat);
    expect(floating.previewDock).toEqual({
      ...docked.layout.frame,
      x: docked.layout.frame!.x + 260,
      y: docked.layout.frame!.y + 40,
    });
  });

  it("ignores a details card measured for another thread", () => {
    const model = resolveChatCanvasModel({
      measurements: measurements(1100, 300),
      detailsCardMeasurement: { threadRef: otherThreadRef, width: 280, fullContentHeight: 400 },
      threadRef,
      preview: { ...preview, position: { x: 760, y: 150 }, lastInteraction: "drag" },
      detailsCardInlineOpen: true,
    });
    expect(model.layout.overlapsDetailsCard).toBe(false);
    expect(model.detailsCardMode).toBe("inline");
  });

  it("returns the chat lane to its full width when the details card is hidden", () => {
    const width = 1100;
    const measured = { threadRef, width: 280, fullContentHeight: 320 };
    const open = resolveChatCanvasModel({
      measurements: measurements(width),
      detailsCardMeasurement: measured,
      threadRef,
      preview: null,
      detailsCardInlineOpen: true,
    });
    const hidden = resolveChatCanvasModel({
      measurements: measurements(width),
      detailsCardMeasurement: measured,
      threadRef,
      preview: null,
      detailsCardInlineOpen: false,
    });
    const clear = resolveChatCanvasModel({
      measurements: measurements(width),
      detailsCardMeasurement: null,
      threadRef,
      preview: null,
      detailsCardInlineOpen: true,
    });
    expect(open.layout.chat.width).toBeLessThan(clear.layout.chat.width);
    expect(hidden.layout.chat).toEqual(clear.layout.chat);
  });

  it("keeps the details card below a reserved top inset", () => {
    const model = resolveChatCanvasModel({
      measurements: measurements(1400),
      detailsCardMeasurement: null,
      threadRef,
      preview: null,
      detailsCardInlineOpen: true,
      minimumTopInset: 40,
    });
    expect(model.detailsCardTopInset).toBe(40);
    expect(model.detailsCardPlacement?.y).toBe(52);

    const belowFindBar = resolveChatCanvasModel({
      measurements: {
        ...measurements(1400),
        findBar: { left: 0, right: 280, bottom: 80 },
      },
      detailsCardMeasurement: null,
      threadRef,
      preview: null,
      detailsCardInlineOpen: true,
      minimumTopInset: 40,
    });
    expect(belowFindBar.detailsCardTopInset).toBe(80);
  });

  it("keeps state identity when a measurement repeats", () => {
    const store = createChatCanvasStore();
    store.getState().setMeasurements(measurements(1400));
    const before = store.getState();
    store.getState().setMeasurements(measurements(1400));
    store.getState().measureDetailsCard({ threadRef, width: 280, fullContentHeight: 300 });
    const measured = store.getState();
    store.getState().measureDetailsCard({ threadRef, width: 280, fullContentHeight: 300 });
    expect(measured.measurements).toBe(before.measurements);
    expect(store.getState()).toBe(measured);
  });
});
