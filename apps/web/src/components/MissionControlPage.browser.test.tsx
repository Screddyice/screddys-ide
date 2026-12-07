import type { DesktopBridge } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { render, stubGlobal } from "../../test/render";
import { MissionControlPage } from "./MissionControlPage";

it("defaults to Top priorities and shows the selected view beneath the Mission Control heading", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(900, 420);
  const getMissionControl = vi.fn<DesktopBridge["getMissionControl"]>().mockResolvedValue({
    configured: true,
    fetchedAt: null,
    mailboxes: [],
    items: [],
    sources: [],
    context: null,
    nextCursor: null,
  });
  const getMissionControlAgentActivity = vi
    .fn<DesktopBridge["getMissionControlAgentActivity"]>()
    .mockResolvedValue({ checkedAt: null, rows: [], sources: [] });
  using _bridge = stubGlobal("desktopBridge", {
    getMissionControl,
    getMissionControlAgentActivity,
    getClientSettings: async () => null,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
  } satisfies Partial<DesktopBridge>);
  await using screen = await render(<MissionControlPage />);
  const selector = screen.getByRole("combobox", { name: "Mission Control view" });
  expect(selector.elements()).toHaveLength(1);
  await expect.element(selector).toHaveTextContent("Top priorities");
  const workspace = screen.getByRole("region", { name: "Mission Control", exact: true }).element();
  const title = screen.getByRole("heading", { name: "Mission Control", exact: true });
  const priorities = screen.getByRole("heading", { name: "Top priorities", exact: true });
  await expect.element(priorities).toBeVisible();
  const box = (element: Element) => element.getBoundingClientRect();
  expect(box(selector.element()).top).toBeGreaterThan(box(title.element()).bottom);
  expect(box(selector.element()).bottom).toBeLessThan(box(priorities.element()).top);
  expect(getMissionControl).toHaveBeenCalledWith({
    view: "priorities",
    filter: "all",
    refresh: false,
  });
  // The Running tile counts outside agents, so the page reads the cached activity feed once.
  expect(getMissionControlAgentActivity).toHaveBeenCalledWith(false);

  const scrollArea = workspace.lastElementChild as HTMLElement;
  scrollArea.scrollTop = scrollArea.scrollHeight;
  expect(scrollArea.scrollTop).toBeGreaterThan(0);
  await selector.click();
  await expect
    .element(page.getByRole("option", { name: "Top priorities" }))
    .toHaveAttribute("aria-selected", "true");
  await page.getByRole("option", { name: "Agent activity" }).click();
  expect(scrollArea.scrollTop).toBe(0);
  await expect.element(selector).toHaveTextContent("Agent activity");
  await expect.element(screen.getByRole("heading", { name: "Agent activity" })).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "Top priorities" }))
    .not.toBeInTheDocument();

  await selector.click();
  await page.getByRole("option", { name: "Top priorities" }).click();
  await expect.element(selector).toHaveTextContent("Top priorities");
  await expect.element(screen.getByRole("heading", { name: "Top priorities" })).toBeVisible();
});

it("counts agents running outside Screddy in the Running tile and lists them", async () => {
  const getMissionControl = vi.fn<DesktopBridge["getMissionControl"]>().mockResolvedValue({
    configured: true,
    fetchedAt: null,
    mailboxes: [],
    items: [],
    sources: [],
    context: null,
    nextCursor: null,
  });
  const row = {
    provider: "grok",
    source: "Grok Build on this Mac",
    detail: "",
    updatedAt: null,
    url: null,
  } as const;
  const getMissionControlAgentActivity = vi
    .fn<DesktopBridge["getMissionControlAgentActivity"]>()
    .mockResolvedValue({
      checkedAt: null,
      rows: [
        { ...row, id: "grok-local:1", title: "Fix the build", status: "running" },
        { ...row, id: "grok-local:2", title: "Old session", status: "recent" },
      ],
      sources: [],
    });
  using _bridge = stubGlobal("desktopBridge", {
    getMissionControl,
    getMissionControlAgentActivity,
    getClientSettings: async () => null,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
  } satisfies Partial<DesktopBridge>);
  await using screen = await render(<MissionControlPage />);
  const running = screen.getByRole("button", { name: /^Running/ });
  await expect.element(running).toHaveTextContent("Running1");
  await running.click();
  await expect.element(screen.getByText("Fix the build")).toBeVisible();
  await expect.element(screen.getByText("Old session")).not.toBeInTheDocument();
});

it("shows the Jarvis voice view with its panels, and says how to start when there's no assistant chat", async () => {
  const getMissionControl = vi.fn<DesktopBridge["getMissionControl"]>().mockResolvedValue({
    configured: true,
    fetchedAt: null,
    mailboxes: [],
    items: [
      {
        id: "1",
        source: "linear",
        account: "",
        title: "Ship the billing page",
        detail: "",
        url: null,
        activity: "2026-11-30T00:00:00Z",
        due: null,
        urgency: "high",
      },
    ],
    sources: [],
    context: null,
    nextCursor: null,
  });
  using _bridge = stubGlobal("desktopBridge", {
    getMissionControl,
    getMissionControlAgentActivity: async () => ({ checkedAt: null, rows: [], sources: [] }),
    getClientSettings: async () => null,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
    openBlurtVoice: vi.fn().mockResolvedValue({ ok: true }),
    turnBlurtVoice: vi.fn(),
    closeBlurtVoice: vi.fn().mockResolvedValue(undefined),
  } satisfies Partial<DesktopBridge>);
  await using screen = await render(<MissionControlPage />);
  await screen.getByRole("combobox", { name: "Mission Control view" }).click();
  await page.getByRole("option", { name: "Jarvis" }).click();

  const core = screen.getByRole("button", { name: "Start voice mode" });
  await expect.element(core).toBeVisible();
  await expect.element(core).toBeDisabled();
  await expect
    .element(screen.getByText("Text Screddy once to create the Texting assistant chat."))
    .toBeVisible();
  for (const panel of ["Usage", "Agents", "Priorities", "Transcript"]) {
    await expect.element(screen.getByRole("region", { name: panel, exact: true })).toBeVisible();
  }
  await expect.element(screen.getByText("Ship the billing page")).toBeVisible();
  expect(getMissionControl).toHaveBeenCalledWith({ view: "priorities", refresh: false });
});

it("turns Blurt mode on and off in the Blurt app when you click the centre of the Context map", async () => {
  const switchBlurtMode = vi
    .fn<NonNullable<DesktopBridge["switchBlurtMode"]>>()
    .mockImplementation(async (on) => ({ on: on ?? false }));
  const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  using _bridge = stubGlobal("desktopBridge", {
    getMissionControl: async () => ({
      configured: true,
      fetchedAt: null,
      mailboxes: [],
      items: [],
      sources: [],
      context: null,
      nextCursor: null,
    }),
    getMissionControlAgentActivity: async () => ({ checkedAt: null, rows: [], sources: [] }),
    getClientSettings: async () => null,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
    switchBlurtMode,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ error: "Blurt is not running." }),
  } satisfies Partial<DesktopBridge>);
  try {
    await using screen = await render(<MissionControlPage />);
    await screen.getByRole("combobox", { name: "Mission Control view" }).click();
    await page.getByRole("option", { name: "Jarvis" }).click();
    const context = screen.getByRole("region", { name: "Your context" });
    await expect.element(context.getByText("Click the centre for Blurt mode")).toBeVisible();

    await context.getByRole("img").click();
    await expect
      .element(context.getByText("Blurt mode is on · click the centre to turn it off"))
      .toBeVisible();
    await context.getByRole("img").click();
    await expect.element(context.getByText("Click the centre for Blurt mode")).toBeVisible();
    // Reads (no argument) happen on mount and focus; only the two clicks switch it.
    expect(switchBlurtMode.mock.calls.map(([on]) => on).filter((on) => on !== undefined)).toEqual([
      true,
      false,
    ]);
  } finally {
    if (platform) Object.defineProperty(navigator, "platform", platform);
    else Reflect.deleteProperty(navigator, "platform");
  }
});
