import type { DesktopBridge, MissionControlConnector } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";
import { MissionControlConnectors } from "./MissionControlConnectors";

const row = (
  source: MissionControlConnector["source"],
  name: string,
  state: MissionControlConnector["state"],
  setup: MissionControlConnector["setup"],
): MissionControlConnector => ({ source, account: name, name, reads: "", state, note: "", setup });

it("gives every connector that is set up a Reconnect button, and reconnects without typing", async () => {
  const getMissionControlConnectors = vi
    .fn<NonNullable<DesktopBridge["getMissionControlConnectors"]>>()
    .mockResolvedValue([
      row("slack", "Slack", "unavailable", "connection"),
      row("linear", "Linear", "ready", "connection"),
      row("context", "Workspace context file", "unavailable", "path"),
      row("lessons", "Lessons", "ready", "none"),
      row("tasks", "Google Tasks", "off", "connection"),
    ]);
  const reconnectMissionControlConnector = vi
    .fn<NonNullable<DesktopBridge["reconnectMissionControlConnector"]>>()
    .mockResolvedValueOnce({ ok: true, signedIn: true })
    .mockResolvedValueOnce({ ok: false, error: "The sign-in was not finished." })
    .mockResolvedValueOnce({ ok: true, signedIn: false });
  using _bridge = stubGlobal("desktopBridge", {
    getMissionControlConnectors,
    reconnectMissionControlConnector,
  } satisfies Partial<DesktopBridge>);
  await using screen = await render(<MissionControlConnectors />);
  const reconnect = (name: string) => screen.getByRole("button", { name: `Reconnect ${name}` });

  // Every connector that is set up has the button; one that was never set up has Set up instead.
  for (const name of ["Slack", "Linear", "Workspace context file", "Lessons"]) {
    await expect.element(reconnect(name)).toBeVisible();
  }
  await expect.element(reconnect("Google Tasks")).not.toBeInTheDocument();

  // A finished sign-in rereads the list by itself.
  await reconnect("Slack").click();
  expect(reconnectMissionControlConnector).toHaveBeenLastCalledWith({
    source: "slack",
    account: "Slack",
  });
  await vi.waitFor(() => expect(getMissionControlConnectors).toHaveBeenCalledTimes(2));

  // An unfinished one says so on its row and leaves the list alone.
  await reconnect("Linear").click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The sign-in was not finished.");
  expect(getMissionControlConnectors).toHaveBeenCalledTimes(2);

  // A connector with no account sign-in is read again, and its setup opens while it is not answering.
  await reconnect("Workspace context file").click();
  await expect
    .element(screen.getByRole("form", { name: "Set up Workspace context file" }))
    .toBeVisible();
  expect(getMissionControlConnectors).toHaveBeenCalledTimes(3);
});
