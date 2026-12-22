import { setDiaReady } from "~/browser/diaLinks";
import type { DiaPaneInput, DiaPaneStatus } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { observeResize } from "~/lib/observeResize";
import { moveWorkspaceFocus, workspaceAreaProps } from "../lib/workspaceFocus";
import { Button } from "./ui/button";

export function DiaPage() {
  return (
    <main
      {...workspaceAreaProps("dia", 1, "Dia")}
      data-slot="sidebar-inset"
      className="relative flex h-dvh min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <DiaPane />
    </main>
  );
}

const messages = {
  loading: "Opening Dia…",
  permission:
    "Allow Screddy IDE in System Settings → Privacy & Security → Accessibility to control Dia, then try again.",
  screen:
    "Allow Screddy IDE in System Settings → Privacy & Security → Screen & System Audio Recording to display Dia. Reopen Screddy IDE if macOS asks.",
  unavailable:
    "Couldn’t open Dia. Check that Dia is installed in Applications, then try again in the Screddy IDE desktop app.",
  small: "Enlarge the workspace to show Dia.",
  closed: "The Dia window is closed.",
};

const modifiers = (e: MouseEvent | KeyboardEvent) =>
  Number(e.shiftKey) |
  (Number(e.ctrlKey) << 1) |
  (Number(e.altKey) << 2) |
  (Number(e.metaKey) << 3);

function connectInput(
  canvas: HTMLCanvasElement,
  send: (input: DiaPaneInput) => void,
  enabled: () => boolean,
) {
  const abort = new AbortController();
  const options = { signal: abort.signal };
  const focused = () =>
    enabled() && canvas.ownerDocument.activeElement === canvas && canvas.ownerDocument.hasFocus();
  const point = (event: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    const clamp = (n: number) => Math.max(0, Math.min(n, 1));
    return {
      x: clamp((event.clientX - box.left) / box.width),
      y: clamp((event.clientY - box.top) / box.height),
    };
  };
  const keys = new Map<string, string>();
  let click = { time: -Infinity, x: 0, y: 0, count: 0, button: -1 };
  let pressed: Extract<DiaPaneInput, { x: number }> | undefined;
  let pointerId: number | undefined;
  const release = () => {
    if (pressed) send({ ...pressed, kind: "up", modifiers: 0 });
    pressed = undefined;
    if (pointerId !== undefined && canvas.hasPointerCapture(pointerId))
      canvas.releasePointerCapture(pointerId);
    pointerId = undefined;
    for (const [code, key] of keys) send({ kind: "keyUp", code, key, modifiers: 0, repeat: false });
    keys.clear();
  };
  const pointer = (event: PointerEvent) => {
    if (!event.isPrimary || !enabled()) return;
    if (event.type === "pointerdown") canvas.focus({ preventScroll: true });
    if (!focused()) return;
    const kind =
      event.type === "pointerdown"
        ? "down"
        : event.type === "pointerup"
          ? "up"
          : pressed
            ? "drag"
            : "move";
    if (kind === "down") {
      if (event.button > 2 || pressed) return;
      click = {
        count:
          click.button === event.button &&
          event.timeStamp - click.time < 500 &&
          Math.hypot(event.clientX - click.x, event.clientY - click.y) < 5
            ? click.count + 1
            : 1,
        time: event.timeStamp,
        x: event.clientX,
        y: event.clientY,
        button: event.button,
      };
      pointerId = event.pointerId;
      if (event.isTrusted) canvas.setPointerCapture(pointerId);
    } else if (kind === "up" && !pressed) return;
    const input = {
      kind,
      ...point(event),
      button: pressed?.button ?? Math.max(event.button, 0),
      clicks: kind === "move" ? 0 : click.count,
      dx: 0,
      dy: 0,
      modifiers: modifiers(event),
    } as const;
    event.preventDefault();
    send(input);
    pressed = kind === "down" || kind === "drag" ? input : undefined;
    if (kind === "up") pointerId = undefined;
  };
  for (const type of ["pointerdown", "pointermove", "pointerup"] as const)
    canvas.addEventListener(type, pointer, options);
  canvas.addEventListener("pointercancel", release, options);
  canvas.addEventListener(
    "lostpointercapture",
    () => {
      if (pressed) release();
    },
    options,
  );
  canvas.addEventListener("blur", release, options);
  window.addEventListener("blur", release, options);
  canvas.addEventListener("contextmenu", (event) => event.preventDefault(), options);
  canvas.addEventListener(
    "wheel",
    (event) => {
      if (!focused()) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
      send({
        kind: "scroll",
        ...point(event),
        button: 0,
        clicks: 0,
        dx: event.deltaX * scale,
        dy: event.deltaY * scale,
        modifiers: modifiers(event),
      });
    },
    { ...options, passive: false },
  );
  const keyboard = (event: KeyboardEvent) => {
    if (!focused()) return;
    if (event.metaKey && ["KeyQ", "Tab", "Backquote"].includes(event.code)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.code === "F6") {
      if (event.type === "keydown") {
        canvas.blur();
        if (!moveWorkspaceFocus(event.shiftKey ? -1 : 1, "dia")) {
          (canvas.closest<HTMLElement>("[data-workspace-area]") ?? canvas.parentElement)?.focus();
        }
      }
      return;
    }
    const kind = event.type === "keydown" ? "keyDown" : "keyUp";
    if (kind === "keyDown") keys.set(event.code, event.key);
    else if (!keys.delete(event.code)) return;
    send({
      kind,
      code: event.code,
      key: event.key,
      modifiers: modifiers(event),
      repeat: event.repeat,
    });
  };
  canvas.addEventListener("keydown", keyboard, options);
  canvas.addEventListener("keyup", keyboard, options);
  return {
    release,
    dispose: () => {
      release();
      abort.abort();
    },
  };
}

function DiaPane() {
  const pane = useRef<HTMLDivElement>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<DiaPaneStatus | "loading">("loading");
  const bridge = window.desktopBridge;
  const supported = Boolean(bridge?.diaPane && bridge.onDiaFrame && bridge.diaInput);
  const displayedState = supported ? state : "unavailable";
  const retry = useRef<() => void>(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native capture follows pane size and document visibility
  useEffect(() => {
    const element = pane.current;
    if (!canvas || !element) return;
    const show = bridge?.diaPane;
    const context = canvas.getContext("2d", { alpha: false });
    if (!show || !bridge.onDiaFrame || !bridge.diaInput || !context) return;
    let alive = true;
    let active = false;
    let status: DiaPaneStatus | "loading" = "loading";
    let hasImage = false;
    let generation = 0;
    let revision = 0;
    let boundsKey = "";
    let latest: Uint8Array | undefined;
    let decoding = false;
    let firstFrameTimer: number | undefined;
    const input = connectInput(
      canvas,
      bridge.diaInput,
      () => active && !document.hidden && status === "ready" && hasImage,
    );
    const report = (value: DiaPaneStatus) => {
      status = value;
      setDiaReady(value === "ready", value !== "ready");
      window.clearTimeout(firstFrameTimer);
      if (value === "ready" && !hasImage) {
        firstFrameTimer = window.setTimeout(() => {
          if (alive && active && !hasImage) report("unavailable");
        }, 6000);
      }
      if (value !== "ready") {
        generation++;
        latest = undefined;
        hasImage = false;
        input.release();
        context.clearRect(0, 0, canvas.width, canvas.height);
      }
      setState(value === "ready" && !hasImage ? "loading" : value);
    };
    const decode = async () => {
      decoding = true;
      try {
        while (latest) {
          const data = latest;
          const version = generation;
          latest = undefined;
          const bitmap = await createImageBitmap(
            new Blob([new Uint8Array(data)], { type: "image/jpeg" }),
          );
          try {
            if (version !== generation || !alive || !active) continue;
            if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
            if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
            context.drawImage(bitmap, 0, 0);
            if (!hasImage) {
              hasImage = true;
              window.clearTimeout(firstFrameTimer);
              if (status === "ready") setState("ready");
            }
          } finally {
            bitmap.close();
          }
        }
      } catch {
        if (alive && active && !hasImage && status === "ready") report("unavailable");
      } finally {
        decoding = false;
      }
    };
    const offFrame = bridge.onDiaFrame((bytes) => {
      if (!active || !alive || document.hidden || (status !== "loading" && status !== "ready"))
        return;
      latest = bytes;
      if (!decoding) void decode();
    });
    const offStatus = bridge.onDiaStatus?.((value) => {
      if (!active || !alive) return;
      revision++;
      report(value);
    });
    const stop = () => {
      window.clearTimeout(firstFrameTimer);
      revision++;
      generation++;
      active = false;
      setDiaReady(false);
      hasImage = false;
      latest = undefined;
      boundsKey = "";
      status = "loading";
      input.release();
      context.clearRect(0, 0, canvas.width, canvas.height);
      return show(null).catch(() => undefined);
    };
    const update = () => {
      if (!alive) return;
      if (document.hidden) {
        if (active) void stop();
        setState("loading");
        return;
      }
      const { x, y, width, height } = element.getBoundingClientRect();
      const key = [x, y, width, height].join(",");
      if (key === boundsKey) return;
      boundsKey = key;
      active = true;
      const version = ++revision;
      void show({ x, y, width, height })
        .then((value) => {
          if (version === revision) report(value);
        })
        .catch(() => {
          if (version === revision) report("unavailable");
        });
    };
    retry.current = () => {
      setState("loading");
      void stop().then(update);
    };
    // CSS follows every frame of the sidebar animation. Only reconfigure the
    // native stream once the workspace settles, using the final measured bounds.
    let resizeTimer: number | undefined;
    const offResize = observeResize(element, () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(update, 75);
    });
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      alive = false;
      offResize();
      window.clearTimeout(resizeTimer);
      offFrame();
      offStatus?.();
      document.removeEventListener("visibilitychange", update);
      void stop();
      input.dispose();
    };
  }, [bridge, canvas]);
  return (
    <div
      ref={pane}
      tabIndex={-1}
      className="relative min-h-0 w-full flex-1 overflow-hidden bg-dia-surface"
    >
      <canvas
        ref={setCanvas}
        role="application"
        aria-label="Live Dia window. Press F6 to return to the IDE."
        data-keybinding-capture=""
        tabIndex={displayedState === "ready" ? 0 : -1}
        inert={displayedState !== "ready"}
        className="absolute inset-0 block size-full touch-none outline-none inert:invisible"
      />
      {displayedState !== "ready" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-4 text-center text-white">
          <p role="status" className="max-w-md text-sm text-white/90">
            {messages[displayedState]}
          </p>
          {supported && canvas && state !== "loading" && state !== "small" && (
            <Button onClick={() => retry.current()}>Try again</Button>
          )}
        </div>
      )}
    </div>
  );
}
