import { expect, it } from "vite-plus/test";

import { deviceTransferPrompt } from "../../lib/deviceTransfer";
import { render } from "../../../test/render";
import { DeviceTransferCard } from "./DeviceTransferCard";

it("announces a completed transfer on the message that started it, and stays off other messages", async () => {
  const text = deviceTransferPrompt({
    sourceLabel: "Shawn's Mac",
    title: "Fix the voice button",
    branch: "fix/voice-button",
    branchState: "pushed",
    uncommitted: false,
    history: { kind: "full" },
  });
  // router: false -- the card has no links and reads nothing from the route.
  await using screen = await render(<DeviceTransferCard text={text} hasAttachedThread />, {
    router: false,
  });
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent(
      "The Device Transfer is completeFrom Shawn's Mac · fix/voice-button · Fix the voice button",
    );

  // The same wording pasted into a message with no attached thread is not a transfer.
  await screen.rerender(<DeviceTransferCard text={text} hasAttachedThread={false} />);
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();

  await screen.rerender(
    <DeviceTransferCard text="Device Transfer from my Mac was slow today" hasAttachedThread />,
  );
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});
