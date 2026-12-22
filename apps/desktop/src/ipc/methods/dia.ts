// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Native helper pipes and deadlines run in Electron window event handlers.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { DiaPaneStatus } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { BrowserWindow, Rectangle } from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";
import { diaInputCommand, readDiaFrames } from "./diaStream.ts";

export function diaWebUrl(raw: string): string | null {
  if (!/^https?:\/\//i.test(raw) || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  const url = URL.parse(raw);
  return url && !url.username && !url.password ? url.href : null;
}

const windowIds = new WeakMap<BrowserWindow, string>();

// JXA receives the destination over stdin, never as executable text or a process argument.
const createTab = `
ObjC.import("Foundation");
const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const request = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
const dia = Application("company.thebrowser.dia");
const pane = dia.windows().find(w => w.id().toUpperCase() === request.id);
if (!pane) throw Error("Dia window closed");
pane.tabs.push(dia.Tab({url: request.url}));
`;

const encodeTab = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, url: Schema.String })),
);

export const openInDia = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_IN_DIA_CHANNEL,
  payload: Schema.String,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openInDia")(function* (raw, event) {
    const url = diaWebUrl(raw);
    if (!url || (yield* HostProcess.Platform) !== "darwin") return false;
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (
      Option.isNone(owner) ||
      owner.value.webContents.id !== event?.sender.id ||
      owner.value.webContents.mainFrame !== event?.senderFrame
    )
      return false;
    const id = windowIds.get(owner.value);
    if (!id) return false;
    return yield* Effect.callback<boolean>((resume) => {
      const child = NodeChildProcess.execFile(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", createTab],
        { timeout: 10000 },
        (error) => resume(Effect.succeed(!error)),
      );
      child.stdin?.on("error", () => child.kill());
      child.stdin?.end(encodeTab({ id, url }));
      return Effect.sync(() => {
        child.kill();
      });
    });
  }),
});

const paneStatus = Schema.Literals([
  "ready",
  "permission",
  "screen",
  "unavailable",
  "small",
  "closed",
]);
export function fitDiaPane(frame: Rectangle, pane: Rectangle, zoom: number): Rectangle | null {
  const x = Math.max(0, Math.round(pane.x * zoom));
  const y = Math.max(0, Math.round(pane.y * zoom));
  const width = Math.min(frame.width, Math.round((pane.x + pane.width) * zoom)) - x;
  const height = Math.min(frame.height, Math.round((pane.y + pane.height) * zoom)) - y;
  if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) return null;
  return { x: frame.x + x, y: frame.y + y, width, height };
}

export function attachDiaPane(win: BrowserWindow, path: string, spawn = NodeChildProcess.spawn) {
  const contents = win.webContents;
  let rect: Rectangle | null = null;
  let worker: NodeChildProcess.ChildProcessWithoutNullStreams | undefined;
  let windowId: string | undefined;
  let showing = false;
  let status: DiaPaneStatus = "closed";
  let firstStatus: Promise<DiaPaneStatus> | undefined;
  let resolveStatus: ((value: DiaPaneStatus) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sequence = 0;
  let inFlight: number | undefined;

  function publish(value: DiaPaneStatus) {
    if (status !== value && !contents.isDestroyed())
      contents.send(IpcChannels.DIA_STATUS_CHANNEL, value);
    if (value === "ready" && windowId) windowIds.set(win, windowId);
    else windowIds.delete(win);
    status = value;
    clearTimeout(timer);
    resolveStatus?.(value);
    resolveStatus = undefined;
    firstStatus = undefined;
  }

  function stop(value: DiaPaneStatus) {
    const proc = worker;
    worker = undefined;
    windowId = undefined;
    showing = false;
    inFlight = undefined;
    if (proc) {
      proc.stdin.end('{"kind":"hide"}\n');
      const deadline = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      }, 1000);
      deadline.unref();
      proc.once("close", () => clearTimeout(deadline));
    }
    publish(value);
  }

  function start() {
    const id = win.getMediaSourceId()?.split(":")[1];
    const proc = spawn(path, [id && /^\d+$/.test(id) ? id : "0"], {
      env: { PATH: "/usr/bin:/bin" },
    });
    worker = proc;
    const failed = () => {
      if (worker === proc) stop("unavailable");
    };
    proc.once("error", failed).once("exit", failed);
    proc.stdin.on("error", failed);
    const consume = readDiaFrames((frame) => {
      if (!showing || inFlight !== undefined || contents.isDestroyed()) return;
      inFlight = ++sequence;
      contents.send(IpcChannels.DIA_FRAME_CHANNEL, inFlight, frame);
    });
    proc.stdout.on("data", (chunk: Buffer) => {
      if (worker === proc && !consume(chunk)) failed();
    });
    NodeReadline.createInterface({ input: proc.stderr }).on("line", (line) => {
      if (worker !== proc) return;
      if (/^window:[A-F0-9-]{36}$/.test(line)) {
        windowId = line.slice(7);
        return;
      }
      if (!showing) return;
      if (
        line === "ready" ||
        line === "permission" ||
        line === "screen" ||
        line === "unavailable" ||
        line === "closed"
      )
        publish(line);
    });
  }

  function hide(value: DiaPaneStatus) {
    if (showing) worker?.stdin.write('{"kind":"hide"}\n');
    showing = false;
    inFlight = undefined;
    publish(value);
    return value;
  }

  function place(): DiaPaneStatus | Promise<DiaPaneStatus> {
    if (!rect || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return hide("closed");
    const bounds = fitDiaPane(win.getContentBounds(), rect, contents.getZoomFactor());
    if (!bounds) return hide("small");
    if (!worker) start();
    if (!showing || (status !== "ready" && !firstStatus)) {
      firstStatus = new Promise((resolve) => {
        resolveStatus = resolve;
      });
      timer = setTimeout(() => stop("unavailable"), 12000);
      timer.unref();
    }
    showing = true;
    worker?.stdin.write(JSON.stringify({ kind: "show", ...bounds }) + "\n");
    return firstStatus ?? status;
  }

  contents.ipc.on(IpcChannels.DIA_FRAME_ACK_CHANNEL, (event, id: unknown) => {
    if (event.senderFrame === contents.mainFrame && id === inFlight) inFlight = undefined;
  });
  contents.ipc.on(IpcChannels.DIA_INPUT_CHANNEL, (event, value: unknown) => {
    if (
      !worker ||
      !showing ||
      status !== "ready" ||
      !win.isFocused() ||
      event.senderFrame !== contents.mainFrame ||
      event.sender !== contents
    )
      return;
    const input = diaInputCommand(value);
    if (!input) return;
    // If the native reader stalls, stop the session before input can accumulate or replay.
    if (worker.stdin.writableLength > 64 * 1024) return stop("unavailable");
    worker.stdin.write(JSON.stringify(input) + "\n");
  });
  win.on("move", place);
  win.on("resize", place);
  win.on("restore", place);
  win.on("show", place);
  win.on("minimize", () => hide("closed"));
  win.on("hide", () => hide("closed"));
  win.on("closed", () => stop("closed"));
  contents.on("render-process-gone", () => {
    rect = null;
    stop("closed");
  });
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      rect = null;
      hide("closed");
    }
  });
  return (next: Rectangle | null) => {
    rect = next;
    return Promise.resolve(place());
  };
}
const panes = new WeakMap<BrowserWindow, ReturnType<typeof attachDiaPane>>();
export const diaPane = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.DIA_PANE_CHANNEL,
  payload: Schema.NullOr(
    Schema.Struct({
      x: Schema.Number,
      y: Schema.Number,
      width: Schema.Number,
      height: Schema.Number,
    }),
  ),
  result: paneStatus,
  handler: Effect.fn("desktop.ipc.diaPane")(function* (bounds, event) {
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (
      Option.isNone(owner) ||
      owner.value.webContents.id !== event?.sender.id ||
      owner.value.webContents.mainFrame !== event?.senderFrame ||
      (yield* HostProcess.Platform) !== "darwin"
    )
      return "unavailable" as const;
    const win = owner.value;
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const update =
      panes.get(win) ?? attachDiaPane(win, NodePath.join(env.resourcesPath, "DiaPane"));
    panes.set(win, update);
    return yield* Effect.promise(() => update(bounds));
  }),
});
