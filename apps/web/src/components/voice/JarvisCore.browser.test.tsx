import { expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { JarvisCore } from "./JarvisCore";

it("starts voice mode when you press anywhere on the core, and shows who you're talking to", async () => {
  const onPress = vi.fn();
  await using screen = await render(
    <JarvisCore
      phase={null}
      title="GROK"
      subtitle="Texting assistant · grok-4.7"
      onPress={onPress}
    />,
  );
  const core = screen.getByRole("button", { name: "Start voice mode" });
  await expect.element(core).toBeVisible();
  await expect.element(screen.getByText("GROK")).toBeVisible();
  await expect.element(screen.getByText("Texting assistant · grok-4.7")).toBeVisible();
  await core.click({ position: { x: 40, y: 60 } });
  expect(onPress).toHaveBeenCalledTimes(1);
});

it("says what it's doing while voice is on, and offers to stop", async () => {
  await using screen = await render(
    <JarvisCore phase="listening" title="GROK" subtitle="Texting assistant" onPress={() => {}} />,
  );
  await expect.element(screen.getByRole("button", { name: "Stop voice mode" })).toBeVisible();
  await expect.element(screen.getByText("Listening")).toBeVisible();
});
