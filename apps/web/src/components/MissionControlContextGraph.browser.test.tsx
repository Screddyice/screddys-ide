import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { MissionControlContextGraph } from "./MissionControlContextGraph";

const wheel = (init: WheelEventInit) =>
  new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true, ...init });

it("zooms on a pinch or Ctrl-scroll without scrolling the page, and lets plain scrolling through", async () => {
  await using _app = await render(
    <MissionControlContextGraph
      environments={[{ id: "mac", label: "Mac" }]}
      projects={[{ key: "p1", title: "blurt", environmentId: "mac" }]}
      threads={[]}
      agents={[]}
      organizeProject={null}
      assistant={undefined}
      assistantStatus={null}
    />,
  );
  const canvas = page.getByRole("img", { name: /Your context/ }).element() as HTMLCanvasElement;
  const blank = document.createElement("canvas");
  blank.width = canvas.width;
  blank.height = canvas.height;
  // The map draws once and then stays still, so any later change in its pixels is the zoom.
  await vi.waitFor(() => expect(canvas.toDataURL()).not.toBe(blank.toDataURL()));

  // React listens for wheel passively, so only a listener on the canvas itself can cancel it.
  const scroll = wheel({});
  canvas.dispatchEvent(scroll);
  expect(scroll.defaultPrevented).toBe(false);

  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    const before = canvas.toDataURL();
    const zoom = wheel(modifier);
    canvas.dispatchEvent(zoom);
    expect(zoom.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(canvas.toDataURL()).not.toBe(before));
  }
});
