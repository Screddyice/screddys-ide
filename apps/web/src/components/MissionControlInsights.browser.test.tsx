import type { DesktopBridge, MissionControlItem } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render, stubGlobal } from "../../test/render";
import { MissionControlInsights } from "./MissionControlInsights";

const now = "2026-12-01T12:00:00.000Z";
const base: MissionControlItem = {
  id: "gmail:Personal:a",
  source: "email",
  account: "Personal",
  title: "Review the plan",
  detail: "",
  url: null,
  activity: now,
  due: null,
  urgency: "normal",
  canReply: true,
};
const items: MissionControlItem[] = [
  base,
  { ...base, id: "linear:1", source: "linear", account: "", title: "Fix checkout test" },
  { ...base, id: "slack:1", source: "slack", account: "", title: "Promote the deploy" },
];

it("shows each new banner for 10 seconds once, holds under the pointer, then stops", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    getMissionControl: vi.fn<DesktopBridge["getMissionControl"]>().mockResolvedValue({
      configured: true,
      fetchedAt: now,
      mailboxes: [],
      items,
      sources: [],
      context: null,
      nextCursor: null,
    }),
  } satisfies Partial<DesktopBridge>);
  await using screen = await render(<MissionControlInsights />);
  await expect.element(screen.getByText("Review the plan")).toBeVisible();
  using _timers = fakeTimers();

  await vi.advanceTimersByTimeAsync(9_000);
  await expect.element(screen.getByText("Review the plan")).toBeVisible();
  await vi.advanceTimersByTimeAsync(1_000);
  await expect.element(screen.getByText("Fix checkout test")).toBeVisible();

  const banner = screen.getByRole("region", { name: "Latest from your connections" }).element();
  banner.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(30_000);
  await expect.element(screen.getByText("Fix checkout test")).toBeVisible();

  banner.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(10_000);
  await expect.element(screen.getByText("Promote the deploy")).toBeVisible();

  // The round is over: nothing new, so the last card stays put.
  await vi.advanceTimersByTimeAsync(60_000);
  await expect.element(screen.getByText("Promote the deploy")).toBeVisible();
});
