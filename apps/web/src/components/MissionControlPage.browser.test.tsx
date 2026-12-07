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
        expect(card.backgroundColor.startsWith("rgba(255, 255, 255")).toBe(!dark);
        // Secondary text on glass is stronger than on a solid page, to hold 4.5:1 over any cover.
        const muted = document.querySelector('[data-slot="sidebar-inset"] .text-muted-foreground')!;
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
      expect(getComputedStyle(map).backgroundImage).toBe("none");
      expect(alpha(getComputedStyle(map).backgroundColor)).toBeLessThan(0.3);
      expect(getComputedStyle(map).backdropFilter).toContain("blur");
      // Buttons in the glass are light chips with black text.
      const chip = screen.getByRole("button", { name: "Organize with Grok" }).element();
      expect(getComputedStyle(chip).color).toBe("rgb(17, 17, 17)");
    }
    // Leaving Mission Control gives the sidebar its solid colour back.
    await vi.waitFor(() => expect(alpha(getComputedStyle(sidebar).backgroundColor)).toBe(1));
  } finally {
    root.classList.toggle("dark", wasDark);
    sidebar.remove();
  }
});
