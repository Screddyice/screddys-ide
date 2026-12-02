import { expect, it } from "vite-plus/test";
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
      assistant={undefined}
      assistantStatus={null}
    />,
  );
  const canvas = page.getByRole("img", { name: /Your context/ }).element();

  // React listens for wheel passively, so only a listener on the canvas itself can cancel it.
  const pinch = wheel({ ctrlKey: true });
  canvas.dispatchEvent(pinch);
  expect(pinch.defaultPrevented).toBe(true);

  const commandScroll = wheel({ metaKey: true });
  canvas.dispatchEvent(commandScroll);
  expect(commandScroll.defaultPrevented).toBe(true);

  const scroll = wheel({});
  canvas.dispatchEvent(scroll);
  expect(scroll.defaultPrevented).toBe(false);
});
