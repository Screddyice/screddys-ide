import "~/index.css";
import { page } from "vite-plus/test/browser";
import type { DesktopBridge } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { BlurtVoiceButton } from "./BlurtVoiceButton";

it("turns Blurt mode on and off in the Blurt app, and shows that it is on", async () => {
  const switchBlurtMode = vi
    .fn<NonNullable<DesktopBridge["switchBlurtMode"]>>()
    .mockImplementation(async (on) => ({ on: on ?? false }));
  const originalBridge = window.desktopBridge;
  const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
  window.desktopBridge = {
    ...originalBridge,
    switchBlurtMode,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ error: "Blurt is not running." }),
  } as DesktopBridge;
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  try {
    await using screen = await render(
      <BlurtVoiceButton canStart runs={[]} messages={[]} onSend={vi.fn()} />,
    );
    await screen.getByRole("button", { name: "Turn on Blurt mode" }).click();
    await expect.element(screen.getByText("Blurt mode is on")).toBeVisible();
    await screen.getByRole("button", { name: "Turn off Blurt mode" }).click();
    await expect.element(screen.getByRole("button", { name: "Turn on Blurt mode" })).toBeVisible();
    // Reads (no argument) happen on mount and focus; only the two clicks switch it.
    expect(switchBlurtMode.mock.calls.map(([on]) => on).filter((on) => on !== undefined)).toEqual([
      true,
      false,
    ]);
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
    if (platform) Object.defineProperty(navigator, "platform", platform);
    else Reflect.deleteProperty(navigator, "platform");
  }
});

it("keeps every pane's button showing the one Blurt mode", async () => {
  const originalBridge = window.desktopBridge;
  const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
  window.desktopBridge = {
    ...originalBridge,
    switchBlurtMode: vi
      .fn<NonNullable<DesktopBridge["switchBlurtMode"]>>()
      .mockImplementation(async (on) => ({ on: on ?? false })),
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ error: "Blurt is not running." }),
  } as DesktopBridge;
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  try {
    await using screen = await render(
      <div>
        <BlurtVoiceButton canStart runs={[]} messages={[]} onSend={vi.fn()} />
        <BlurtVoiceButton canStart splitPane runs={[]} messages={[]} onSend={vi.fn()} />
      </div>,
    );
    await screen.getByRole("button", { name: "Turn on Blurt mode" }).first().click();
    await expect
      .element(screen.getByRole("button", { name: "Turn off Blurt mode" }).nth(1))
      .toBeVisible();
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
    if (platform) Object.defineProperty(navigator, "platform", platform);
    else Reflect.deleteProperty(navigator, "platform");
  }
});

it("says why when Blurt mode cannot turn on", async () => {
  const originalBridge = window.desktopBridge;
  const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
  window.desktopBridge = {
    ...originalBridge,
    switchBlurtMode: vi
      .fn<NonNullable<DesktopBridge["switchBlurtMode"]>>()
      .mockImplementation(async (on) =>
        on === undefined ? { error: "unused" } : { error: "Open Blurt to use Blurt mode." },
      ),
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ error: "Blurt is not running." }),
  } as DesktopBridge;
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  try {
    await using screen = await render(
      <BlurtVoiceButton canStart runs={[]} messages={[]} onSend={vi.fn()} />,
    );
    await screen.getByRole("button", { name: "Turn on Blurt mode" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Open Blurt to use Blurt mode.");
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
    if (platform) Object.defineProperty(navigator, "platform", platform);
    else Reflect.deleteProperty(navigator, "platform");
  }
});

it("updates every pane when Blurt mode is turned off in Blurt", async () => {
  const originalBridge = window.desktopBridge;
  const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
  let announce!: (result: { mode: boolean }) => void;
  window.desktopBridge = {
    ...originalBridge,
    switchBlurtMode: vi
      .fn<NonNullable<DesktopBridge["switchBlurtMode"]>>()
      .mockResolvedValue({ on: true }),
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtModeHandoff: vi.fn().mockResolvedValue(undefined),
    turnBlurtModeHandoff: vi
      .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
      .mockReturnValueOnce(new Promise((resolve) => (announce = resolve)))
      .mockReturnValue(new Promise(() => {})),
  } as DesktopBridge;
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  try {
    await using screen = await render(
      <div>
        <BlurtVoiceButton canStart runs={[]} messages={[]} onSend={vi.fn()} />
        <BlurtVoiceButton canStart={false} splitPane runs={[]} messages={[]} onSend={vi.fn()} />
      </div>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Turn off Blurt mode" }).nth(1))
      .toBeVisible();
    await vi.waitFor(() => expect(announce).toBeDefined());
    announce({ mode: false });
    await expect
      .element(screen.getByRole("button", { name: "Turn on Blurt mode" }).nth(1))
      .toBeVisible();
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
    if (platform) Object.defineProperty(navigator, "platform", platform);
    else Reflect.deleteProperty(navigator, "platform");
  }
});

it.each([
  ["xai", "Grok Voice"],
  ["openai", "OpenAI Voice"],
] as const)(
  "requires consent for %s before connecting and reports unavailable access",
  async (provider, name) => {
    const connect = vi.fn().mockRejectedValue(new Error("unavailable"));
    const onSend = vi.fn();
    await using screen = await render(
      <BlurtVoiceButton
        canStart
        runs={[]}
        messages={[]}
        onSend={onSend}
        route={{ provider, microphone: "", connect }}
      />,
    );
    await screen.getByRole("button", { name: "Start " + name }).click();
    await expect
      .element(page.getByText("Voice API charges may apply.", { exact: false }))
      .toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(connect).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Start " + name }).click();
    await page.getByRole("button", { name: "Use " + name }).click();
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not connect to voice",
      ),
    );
    await vi.waitFor(() => expect(document.querySelector('[data-slot="dialog-popup"]')).toBeNull());
    expect(connect).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  },
);

it("cancels a pending connection when the active thread needs approval", async () => {
  let complete!: (url: string) => void;
  const connected = new Promise<string>((resolve) => {
    complete = resolve;
  });
  const connect = vi.fn((_signal: AbortSignal) => connected);
  const onSend = vi.fn();
  const renderButton = (needsAttention: boolean) => (
    <BlurtVoiceButton
      canStart={!needsAttention}
      needsAttention={needsAttention}
      runs={[]}
      messages={[]}
      onSend={onSend}
      route={{ provider: "openai", microphone: "", connect }}
    />
  );
  await using screen = await render(renderButton(false));
  await screen.getByRole("button", { name: "Start OpenAI Voice" }).click();
  await page.getByRole("button", { name: "Use OpenAI Voice" }).click();
  await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
  await screen.rerender(renderButton(true));
  expect(connect.mock.calls[0]![0].aborted).toBe(true);
  complete("ws://local.invalid");
  await vi.waitFor(() => expect(document.querySelector('[data-slot="dialog-popup"]')).toBeNull());
  expect(screen.container.textContent).toContain("Review the request");
  expect(onSend).not.toHaveBeenCalled();
});
