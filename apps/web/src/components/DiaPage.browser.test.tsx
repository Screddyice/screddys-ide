import type { DesktopBridge, DiaPaneInput, DiaPaneStatus } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { DiaPage } from "./DiaPage";

function bridge(initial: DiaPaneStatus = "ready") {
  const previous = window.desktopBridge;
  let frame: ((bytes: Uint8Array) => void) | undefined;
  let status: ((status: DiaPaneStatus) => void) | undefined;
  const diaPane = vi.fn<NonNullable<DesktopBridge["diaPane"]>>().mockResolvedValue(initial);
  const diaInput = vi.fn<(input: DiaPaneInput) => void>();
  const offFrame = vi.fn();
  const offStatus = vi.fn();
  const methods = {
    diaPane,
    diaInput,
    onDiaFrame(cb) {
      frame = cb;
      return offFrame;
    },
    onDiaStatus(cb) {
      status = cb;
      return offStatus;
    },
  } satisfies Partial<DesktopBridge>;
  window.desktopBridge = methods as unknown as DesktopBridge;
  return {
    diaPane,
    diaInput,
    offFrame,
    offStatus,
    frame: (bytes: Uint8Array) => frame?.(bytes),
    status: (value: DiaPaneStatus) => status?.(value),
    [Symbol.dispose]() {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
}

async function jpeg(width: number) {
  const sample = document.createElement("canvas");
  sample.width = width;
  sample.height = 8;
  const context = sample.getContext("2d")!;
  context.fillStyle = "red";
  context.fillRect(0, 0, width, 8);
  const blob = await new Promise<Blob>((resolve) =>
    sample.toBlob((value) => resolve(value!), "image/jpeg"),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

it("draws the native window below the title bar and forwards only focused live input", async () => {
  using native = bridge();
  await using screen = await render(
    <div className="flex">
      <aside style={{ width: 200 }} />
      <DiaPage />
    </div>,
  );
  await vi.waitFor(() => expect(native.diaPane).toHaveBeenCalledTimes(1));
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[role="application"]')!;
  const key = (type: string, code: string, key: string) =>
    canvas.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, code, key }));
  const rect = canvas.getBoundingClientRect();
  const area = canvas.closest("main")!.getBoundingClientRect();
  expect(rect.top).toBe(area.top + 52);
  expect(rect.bottom).toBe(area.bottom);
  expect(rect.right).toBe(area.right);
  expect(rect.left).toEqual(document.querySelector("aside")!.getBoundingClientRect().right);
  key("keydown", "KeyA", "a");
  expect(native.diaInput).not.toHaveBeenCalled();
  native.frame(await jpeg(16));
  await vi.waitFor(() => expect(canvas.inert).toBe(false));
  expect(canvas.width).toBe(16);
  expect(canvas.getContext("2d")!.getImageData(3, 3, 1, 1).data[0]).toBeGreaterThan(240);
  const left = rect.left + canvas.clientWidth / 2;
  const top = rect.top + canvas.clientHeight / 4;
  canvas.dispatchEvent(
    new PointerEvent("pointerdown", {
      button: 0,
      isPrimary: true,
      clientX: left,
      clientY: top,
      shiftKey: true,
    }),
  );
  expect(native.diaInput).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "down", x: 0.5, y: 0.25, modifiers: 1 }),
  );
  canvas.dispatchEvent(
    new PointerEvent("pointermove", { isPrimary: true, clientX: -10, clientY: top }),
  );
  expect(native.diaInput).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "drag", x: 0 }));
  canvas.dispatchEvent(new PointerEvent("pointerup", { isPrimary: true }));
  expect(native.diaInput).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "up" }));
  canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 35, clientX: left, clientY: top }));
  expect(native.diaInput).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "scroll", dy: 35 }),
  );
  key("keydown", "KeyA", "a");
  key("keyup", "KeyA", "a");
  expect(native.diaInput).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "keyUp", code: "KeyA" }),
  );
  expect(
    canvas.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyQ", key: "q", metaKey: true, cancelable: true }),
    ),
  ).toBe(true);
  key("keydown", "F6", "F6");
  native.diaInput.mockClear();
  key("keydown", "KeyB", "b");
  expect(native.diaInput).not.toHaveBeenCalled();
  expect(native.diaPane).toHaveBeenCalledTimes(1);
  await screen.rerender(<div />);
  expect(native.diaPane).toHaveBeenLastCalledWith(null);
  expect(native.offStatus).toHaveBeenCalledOnce();
  expect(native.offFrame).toHaveBeenCalledOnce();
});

it("retries a screen permission failure and pauses when hidden", async () => {
  using native = bridge("screen");
  await using screen = await render(<DiaPage />);
  await expect.element(screen.getByText(/Screen & System Audio Recording/)).toBeVisible();
  native.diaPane.mockResolvedValue("ready");
  await page.getByRole("button", { name: "Try again" }).click();
  await vi.waitFor(() => expect(native.diaPane).toHaveBeenCalledTimes(3));
  native.frame(await jpeg(12));
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[role="application"]')!;
  await vi.waitFor(() => expect(canvas.inert).toBe(false));
  using hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(native.diaPane).toHaveBeenLastCalledWith(null);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(canvas.inert).toBe(true));
  native.status("permission");
  await expect.element(screen.getByText(/Accessibility/)).toBeVisible();
});

it("drops superseded frames while a JPEG is decoding", async () => {
  using native = bridge();
  await using screen = await render(<DiaPage />);
  await vi.waitFor(() => expect(native.diaPane).toHaveBeenCalledOnce());
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[role="application"]')!;
  const sizes = await Promise.all([10, 20, 30].map(jpeg));
  using decode = vi.spyOn(window, "createImageBitmap");
  for (const data of sizes) native.frame(data);
  await vi.waitFor(() => expect(canvas.width).toBe(30));
  expect(decode).toHaveBeenCalledTimes(2);
  expect(native.diaPane).toHaveBeenCalledOnce();
  await screen.rerender(<div />);
});

it("keeps Dia below the IDE controls across sidebar changes without restarting Dia", async () => {
  using native = bridge();
  await using screen = await render(
    <div className="flex w-full" data-slot="sidebar-wrapper" data-sidebar-state="expanded">
      <aside style={{ width: 240 }} />
      <DiaPage />
    </div>,
  );
  await vi.waitFor(() => expect(native.diaPane).toHaveBeenCalledOnce());
  const aside = screen.container.querySelector("aside")!;
  const canvas = screen.container.querySelector("canvas")!;
  const host = aside.parentElement!;
  const initial = canvas.getBoundingClientRect();
  native.frame(await jpeg(20));
  await vi.waitFor(() => expect(canvas.inert).toBe(false));
  for (const width of [0, 240]) {
    host.dataset.sidebarState = width === 0 ? "collapsed" : "expanded";
    aside.style.width = width + "px";
    const rect = canvas.getBoundingClientRect();
    expect(rect.left).toBe(host.getBoundingClientRect().left + width);
    expect(rect.right).toBe(initial.right);
    expect(rect.top).toBe(host.getBoundingClientRect().top + 52);
    expect(rect.bottom).toBe(initial.bottom);
    expect(rect.width).toBe(initial.width + 240 - width);
    await vi.waitFor(() =>
      expect(native.diaPane).toHaveBeenLastCalledWith({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      }),
    );
    expect(canvas.inert).toBe(false);
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 0,
        isPrimary: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
    expect(native.diaInput).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "down", x: 0.5, y: 0.5 }),
    );
    canvas.dispatchEvent(new PointerEvent("pointerup", { isPrimary: true }));
  }
  expect(native.diaPane).not.toHaveBeenCalledWith(null);
  expect(native.offFrame).not.toHaveBeenCalled();
});
