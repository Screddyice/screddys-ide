import type { DesktopBridge, MissionControlItem, MissionControlResponse } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { MissionControlDueBanner } from "./MissionControlDueBanner";
import { DUE_BANNER_STORAGE_KEY } from "./missionControlDue.logic";
import { forgetBannerRounds } from "./missionControlCardRotation";

const feed = (items: MissionControlItem[]): MissionControlResponse => ({
  configured: true,
  fetchedAt: "2026-12-08T20:00:00.000Z",
  mailboxes: [],
  items,
  sources: [],
  context: null,
  nextCursor: null,
});

const item = (
  id: string,
  source: MissionControlItem["source"],
  title: string,
  due: string | null,
  url: string | null = null,
): MissionControlItem => ({
  id,
  source,
  account: "",
  title,
  detail: "",
  url,
  activity: "2026-12-08T12:00:00.000Z",
  due,
  urgency: "normal",
});

function region() {
  return document.querySelector<HTMLElement>("[aria-label='Due from Mission Control']");
}

function text() {
  return region()?.textContent ?? "";
}

function click(name: string | RegExp) {
  const element = page.getByRole("button", { name }).element();
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error("Expected a button");
  }
  element.click();
}

async function settle(
  getMissionControl: ReturnType<typeof vi.fn<DesktopBridge["getMissionControl"]>>,
) {
  await act(async () => {
    await getMissionControl.mock.results.at(-1)?.value;
  });
}

function desktop(items: MissionControlItem[]) {
  forgetBannerRounds();
  const getMissionControl = vi
    .fn<DesktopBridge["getMissionControl"]>()
    .mockResolvedValue(feed(items));
  const openExternal = vi.fn<DesktopBridge["openExternal"]>().mockResolvedValue(true);
  const bridge = stubGlobal("desktopBridge", {
    getMissionControl,
    openExternal,
  } satisfies Partial<DesktopBridge>);
  return { getMissionControl, openExternal, bridge };
}

it("shows a due item, rotates, and opens its link", async () => {
  localStorage.removeItem(DUE_BANNER_STORAGE_KEY);
  using _timers = fakeTimers();
  // The first render reads the clock. Local time, so the day is 8 Dec in every time zone.
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0));
  const { getMissionControl, openExternal, bridge } = desktop([
    item("tasks:1", "tasks", "Pay the invoice", "2026-12-08"),
    item("linear:1", "linear", "Fix the checkout", "2026-12-06", "https://linear.example/1"),
    item("linear:later", "linear", "Plan the launch", "2026-12-20"),
  ]);
  using _bridge = bridge;
  await using _screen = await render(<MissionControlDueBanner />, { router: "/drafts" });
  await settle(getMissionControl);

  expect(getMissionControl).toHaveBeenCalledWith({ view: "priorities", refresh: false });
  expect(document.hidden).toBe(false);
  expect(region()?.parentElement?.parentElement).toBe(document.body);
  expect(text()).toContain("Fix the checkout");
  expect(text()).toContain("Linear · Overdue · Dec 6");
  expect(text()).not.toContain("Plan the launch");

  await act(() => vi.advanceTimersByTime(9_000));
  expect(text()).toContain("Fix the checkout");
  await act(() => vi.advanceTimersByTime(1_000));
  expect(text()).toContain("Pay the invoice");
  expect(text()).toContain("Google Tasks · Due today");

  await act(async () => {
    click("Next, 2 of 2");
  });
  expect(text()).toContain("Fix the checkout");

  await act(async () => {
    click(/Fix the checkout/);
  });
  expect(openExternal).toHaveBeenCalledWith("https://linear.example/1");

  const beforeFocus = getMissionControl.mock.calls.length;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await getMissionControl.mock.results.at(-1)?.value;
  });
  expect(getMissionControl.mock.calls.length).toBeGreaterThan(beforeFocus);
  expect(text()).toContain("Fix the checkout");

  // Each item has had its turn and nothing new arrived, so the banner steps aside.
  await act(() => vi.advanceTimersByTime(10_000));
  expect(region()).toBeNull();
});

it("stays hidden when nothing is due", async () => {
  localStorage.removeItem(DUE_BANNER_STORAGE_KEY);
  using _timers = fakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0));
  const { getMissionControl, bridge } = desktop([
    item("linear:later", "linear", "Plan the launch", "2026-12-20"),
    item("linear:none", "linear", "No due date", null),
  ]);
  using _bridge = bridge;
  await using _screen = await render(<MissionControlDueBanner />, { router: "/settings" });
  await settle(getMissionControl);
  expect(getMissionControl).toHaveBeenCalled();
  expect(region()).toBeNull();
  expect(text()).not.toContain("Plan the launch");
});

it("hides a dismissed item until the next local day", async () => {
  localStorage.removeItem(DUE_BANNER_STORAGE_KEY);
  using _timers = fakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0));
  const { getMissionControl, bridge } = desktop([
    item("linear:1", "linear", "Fix the checkout", "2026-12-08"),
  ]);
  using _bridge = bridge;
  await using screen = await render(<MissionControlDueBanner />, { router: "/drafts" });
  await settle(getMissionControl);
  expect(text()).toContain("Fix the checkout");

  await act(async () => {
    click("Dismiss");
  });
  expect(region()).toBeNull();
  expect(JSON.parse(localStorage.getItem(DUE_BANNER_STORAGE_KEY) ?? "")).toEqual({
    day: "2026-12-08",
    keys: ["linear:1:2026-12-08"],
  });

  await screen.unmount();
  await using again = await render(<MissionControlDueBanner />, { router: "/drafts" });
  await settle(getMissionControl);
  expect(text()).not.toContain("Fix the checkout");

  vi.setSystemTime(new Date(2026, 11, 9, 12, 0, 0));
  await again.unmount();
  await using _nextDay = await render(<MissionControlDueBanner />, { router: "/drafts" });
  await settle(getMissionControl);
  expect(text()).toContain("Fix the checkout");
  expect(text()).toContain("Overdue · Dec 8");
  expect(localStorage.getItem(DUE_BANNER_STORAGE_KEY)).toBeNull();
});

it("is not rendered on Mission Control", async () => {
  localStorage.removeItem(DUE_BANNER_STORAGE_KEY);
  using _timers = fakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0));
  const { getMissionControl, bridge } = desktop([
    item("linear:1", "linear", "Fix the checkout", "2026-12-06"),
  ]);
  using _bridge = bridge;
  await using _screen = await render(<MissionControlDueBanner />, { router: "/" });
  await act(async () => {
    await Promise.resolve();
  });
  expect(getMissionControl).not.toHaveBeenCalled();
  expect(region()).toBeNull();
  expect(text()).not.toContain("Fix the checkout");
});

it("opens Mission Control when the item has no link", async () => {
  localStorage.removeItem(DUE_BANNER_STORAGE_KEY);
  using _timers = fakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0));
  const { getMissionControl, openExternal, bridge } = desktop([
    item("tasks:1", "tasks", "Pay the invoice", "2026-12-08", null),
  ]);
  using _bridge = bridge;
  await using screen = await render(<MissionControlDueBanner />, { router: "/drafts" });
  await settle(getMissionControl);
  await act(async () => {
    click(/Pay the invoice/);
  });
  expect(openExternal).not.toHaveBeenCalled();
  expect(screen.router?.state.location.pathname).toBe("/");
});
