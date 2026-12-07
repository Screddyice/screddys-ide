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
  // The Jarvis view and the Context map's Blurt mode both say how to start.
  const howToStart = "Text Screddy once to create the Texting assistant chat.";
  await expect
    .element(screen.getByRole("region", { name: "Your context" }).getByText(howToStart))
    .toBeVisible();
  expect(screen.getByText(howToStart).elements()).toHaveLength(2);
  // The map's centre, where Blurt mode starts, carries Blurt's logo: blue beside its microphone,
  // where the map's own green and white never are.
  const map = screen.getByRole("img", { name: /^Your context:/ }).element() as HTMLCanvasElement;
  await vi.waitFor(() => {
    const [, green, blue] = map
      .getContext("2d")!
      .getImageData(Math.round(map.width * 0.48), Math.round(map.height / 2), 1, 1).data;
    expect(blue).toBeGreaterThan(green! + 40);
  });
  for (const panel of ["Usage", "Agents", "Priorities", "Transcript"]) {
    await expect.element(screen.getByRole("region", { name: panel, exact: true })).toBeVisible();
  }
  await expect.element(screen.getByText("Ship the billing page")).toBeVisible();
  expect(getMissionControl).toHaveBeenCalledWith({ view: "priorities", refresh: false });
});

it("lists every connector on the Context view with its state, and sets them up there", async () => {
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
  await using screen = await render(<MissionControlPage />);
  await screen.getByRole("combobox", { name: "Mission Control view" }).click();
  await page.getByRole("option", { name: "Context", exact: true }).click();

  const list = screen.getByRole("region", { name: "Context connectors" });
  await expect.element(list.getByText("1 of 3 connectors are feeding context")).toBeVisible();
  await expect.element(list.getByText("me@example.com")).toBeVisible();
  await expect.element(list.getByText("Feeding context", { exact: true })).toBeVisible();
  await expect.element(list.getByText("Not answering")).toBeVisible();
  await expect.element(list.getByText("Reconnect it in Composio.", { exact: false })).toBeVisible();
  await expect.element(list.getByText("Not set up")).toBeVisible();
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
