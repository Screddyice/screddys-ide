import type { DesktopBridge } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { render, stubGlobal } from "../../test/render";
import { removeLocalStorageItem, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { WORKSPACE_CHROME_HIDDEN_STORAGE_KEY } from "../workspaceChromeHidden";
import { MissionControlConnectionsPage } from "./MissionControlConnectionsPage";
import { MissionControlPage } from "./MissionControlPage";
import { WorkspaceChromeRevealLayer } from "./WorkspaceChromeHideButton";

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
  const selector = screen.getByRole("group", { name: "Mission Control view" });
  const tab = (name: string) => selector.getByRole("button", { name, exact: true });
  // Both views are visible tabs with the open one pressed. Connections has its own page, and
  // voice starts from the centre of the map, so neither is a tab.
  expect(
    selector
      .getByRole("button")
      .elements()
      .map((tab) => tab.textContent),
  ).toEqual(["Top priorities", "Agent activity"]);
  await expect.element(tab("Top priorities")).toHaveAttribute("aria-pressed", "true");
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
  await tab("Agent activity").click();
  expect(scrollArea.scrollTop).toBe(0);
  await expect.element(tab("Agent activity")).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("heading", { name: "Agent activity" })).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "Top priorities" }))
    .not.toBeInTheDocument();

  await tab("Top priorities").click();
  await expect.element(tab("Top priorities")).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("heading", { name: "Top priorities" })).toBeVisible();
});

it.each([
  ["Mission Control", MissionControlPage],
  ["Connections", MissionControlConnectionsPage],
])("starts %s below the floating buttons while the toolbar is hidden", async (title, Page) => {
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
    getMissionControlConnectors: async () => [],
    getClientSettings: async () => null,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
  } satisfies Partial<DesktopBridge>);
  writeLocalStorageValue(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, true, false, Schema.Boolean);
  using _pref = {
    [Symbol.dispose]: () => removeLocalStorageItem(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY),
  };
  await using screen = await render(
    <>
      <Page />
      <WorkspaceChromeRevealLayer />
    </>,
  );
  const reveal = screen.getByRole("button", { name: "Show toolbar" });
  await expect.element(reveal).toBeVisible();
  const heading = screen.getByRole("heading", { name: title, exact: true });
  await expect.element(heading).toBeVisible();
  const top = (heading.element().closest("header") ?? heading.element()).getBoundingClientRect()
    .top;
  expect(top).toBeGreaterThan(reveal.element().getBoundingClientRect().bottom);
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

it("lists every connector on the Connections page with its state, and sets them up there", async () => {
  const getMissionControlConnectors = vi
    .fn<NonNullable<DesktopBridge["getMissionControlConnectors"]>>()
    .mockResolvedValue([
      {
        source: "email",
        account: "Work",
        name: "Email · Work",
        reads: "me@example.com",
        state: "ready",
        note: "",
        setup: "mailbox",
      },
      {
        source: "slack",
        account: "Slack",
        name: "Slack",
        reads: "",
        state: "unavailable",
        note: "The sign-in for this account expired or was revoked. Reconnect it in Composio.",
        setup: "connection",
      },
      {
        source: "linear",
        account: "Linear",
        name: "Linear",
        reads: "",
        state: "off",
        note: "Add your Composio Linear connection.",
        setup: "connection",
      },
    ]);
  const setMissionControlConnector = vi
    .fn<NonNullable<DesktopBridge["setMissionControlConnector"]>>()
    .mockResolvedValueOnce({ ok: false, error: "Enter the Composio connection name." })
    .mockResolvedValue({ ok: true });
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
    getMissionControlConnectors,
    setMissionControlConnector,
  } satisfies Partial<DesktopBridge>);
  await using screen = await render(<MissionControlConnectionsPage />);
  await expect.element(screen.getByRole("heading", { name: "Connections" })).toBeVisible();

  const list = screen.getByRole("region", { name: "Context connectors" });
  await expect.element(list.getByText("1 of 3 connectors are feeding context")).toBeVisible();
  await expect.element(list.getByText("me@example.com")).toBeVisible();
  await expect.element(list.getByText("Feeding context", { exact: true })).toBeVisible();
  await expect.element(list.getByText("Not answering")).toBeVisible();
  await expect.element(list.getByText("Reconnect it in Composio.", { exact: false })).toBeVisible();
  await expect
    .element(list.getByRole("listitem").filter({ hasText: "Linear" }).getByText("Not set up"))
    .toBeVisible();
  await expect.element(list.getByText("Add your Composio Linear connection.")).toBeVisible();

  await list.getByRole("button", { name: "Check again" }).click();
  await vi.waitFor(() => expect(getMissionControlConnectors).toHaveBeenCalledTimes(2));

  // Setting a connector up: a refused value shows why, a saved one rereads the list.
  await list.getByRole("button", { name: "Set up Linear" }).click();
  const form = list.getByRole("form", { name: "Set up Linear" });
  await form.getByLabelText("Composio connection name").fill("bad name");
  await form.getByRole("button", { name: "Save" }).click();
  await expect
    .element(form.getByRole("alert"))
    .toHaveTextContent("Enter the Composio connection name.");
  await form.getByLabelText("Composio connection name").fill("linear_work");
  await form.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(() => expect(getMissionControlConnectors).toHaveBeenCalledTimes(3));
  expect(setMissionControlConnector).toHaveBeenLastCalledWith({
    connector: "linear",
    connection: "linear_work",
  });

  // A connector that is set up can be turned off; a mailbox can be added.
  await list.getByRole("button", { name: "Change Slack" }).click();
  await list.getByRole("button", { name: "Turn off" }).click();
  await vi.waitFor(() =>
    expect(setMissionControlConnector).toHaveBeenLastCalledWith({
      connector: "slack",
      connection: "",
    }),
  );
  await list.getByRole("button", { name: "Add a mailbox" }).click();
  const mailbox = list.getByRole("form", { name: "Set up another mailbox" });
  await mailbox.getByLabelText("Mailbox name").fill("Home");
  await mailbox.getByLabelText("Email address").fill("home@example.com");
  await mailbox.getByLabelText("Composio connection name").fill("gmail_home");
  await mailbox.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(() =>
    expect(setMissionControlConnector).toHaveBeenLastCalledWith({
      connector: "email",
      label: "Home",
      email: "home@example.com",
      connection: "gmail_home",
    }),
  );
});

it("sits on one of the Team Nebula covers in both themes, and lets it show through the sidebar", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    getMissionControl: async () => ({
      configured: false,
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
  } satisfies Partial<DesktopBridge>);
  const root = document.documentElement;
  const wasDark = root.classList.contains("dark");
  const sidebar = document.createElement("div");
  sidebar.dataset.slot = "sidebar-inner";
  sidebar.className = "bg-sidebar";
  document.body.append(sidebar);
  const alpha = (colour: string) =>
    colour.startsWith("rgb(") ? 1 : Number(/[/,]\s*([\d.]+)\)$/.exec(colour)?.[1] ?? 1);
  try {
    expect(alpha(getComputedStyle(sidebar).backgroundColor)).toBe(1);
    {
      await using screen = await render(<MissionControlPage />);
      await expect.element(screen.getByRole("heading", { name: "Mission Control" })).toBeVisible();
      const cover = document.querySelector<HTMLImageElement>("img[data-mission-control-cover]")!;
      expect(["starlight", "still-lake", "spiral-galaxy", "double-horizon"]).toContain(
        cover.dataset.missionControlCover,
      );
      await vi.waitFor(() => expect(cover.naturalWidth).toBeGreaterThan(0));
      const seen: string[] = [];
      for (const dark of [true, false]) {
        root.classList.toggle("dark", dark);
        // The cover fills the window in both themes.
        expect(getComputedStyle(cover).display).toBe("block");
        expect(cover.getBoundingClientRect().width).toBe(window.innerWidth);
        expect(alpha(getComputedStyle(sidebar).backgroundColor)).toBeLessThan(1);
        // Cards are glass over the cover: light in light theme, grey in dark.
        const card = getComputedStyle(
          document.querySelector('[data-slot="sidebar-inset"] section.bg-card')!,
        );
        expect(alpha(card.backgroundColor)).toBeLessThan(1);
        expect(card.backdropFilter).toContain("blur");
        if (dark) {
          expect(card.backgroundColor).toBe("rgba(38, 42, 50, 0.7)");
          expect(card.backgroundImage).toBe("none");
        } else {
          expect(card.backgroundImage).toContain("linear-gradient(");
          expect(card.backgroundImage).toContain("rgba(255, 255, 255, 0.86)");
          expect(card.backgroundImage).toContain("rgba(255, 255, 255, 0.7)");
        }
        // Secondary text on glass is stronger than on a solid page, to hold 4.5:1 over any cover.
        const muted = document.querySelector(
          '[data-slot="sidebar-inset"] .text-muted-foreground:not([data-slot="toggle"])',
        )!;
        expect(getComputedStyle(muted).color).toBe(dark ? "rgb(212, 212, 212)" : "rgb(63, 63, 70)");
        // The title, map glass and sidebar each have a light and a dark look.
        const looks = [
          getComputedStyle(screen.getByRole("heading", { name: "Mission Control" }).element())
            .color,
          getComputedStyle(screen.getByRole("region", { name: "Your context" }).element())
            .backgroundColor,
          getComputedStyle(sidebar).backgroundColor,
        ];
        seen.push(looks.join("|"));
      }
      expect(seen[0]).not.toBe(seen[1]);
      for (const part of [0, 1, 2]) {
        expect(seen[0]!.split("|")[part]).not.toBe(seen[1]!.split("|")[part]);
      }
      // The map sits in clear glass: a faint tint and a blur, never a dark fill.
      const map = screen.getByRole("region", { name: "Your context" }).element();
      expect(getComputedStyle(map).backgroundImage).toContain("rgba(255, 255, 255, 0.22)");
      expect(alpha(getComputedStyle(map).backgroundColor)).toBeLessThan(0.3);
      expect(getComputedStyle(map).backdropFilter).toContain("blur");
      // The map's action wears the theme's action colour, like New thread. Dark theme's is a
      // light green, so its label and icon are black there.
      const button = screen.getByRole("button", { name: "Organize with Grok" }).element();
      const probe = document.createElement("span");
      probe.style.cssText = "background-color: var(--primary); color: var(--primary-foreground)";
      button.parentElement!.append(probe);
      // The button fades between colours; read the settled one.
      root.classList.add("no-transitions");
      for (const dark of [true, false]) {
        root.classList.toggle("dark", dark);
        const action = getComputedStyle(button);
        const accent = getComputedStyle(probe);
        expect(action.backgroundColor).toBe(accent.backgroundColor);
        expect(action.color).toBe(dark ? "rgb(17, 17, 17)" : accent.color);
        expect(getComputedStyle(button.querySelector("svg")!).color).toBe(action.color);
      }
      probe.remove();
      root.classList.remove("no-transitions");
    }
    // Leaving Mission Control gives the sidebar its solid colour back.
    await vi.waitFor(() => expect(alpha(getComputedStyle(sidebar).backgroundColor)).toBe(1));
  } finally {
    root.classList.toggle("dark", wasDark);
    sidebar.remove();
  }
});
