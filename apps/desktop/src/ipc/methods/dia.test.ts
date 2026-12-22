// @effect-diagnostics nodeBuiltinImport:off -- Exercise the native helper protocol using Node child-process streams.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import type * as NodeChildProcess from "node:child_process";
import type { BrowserWindow } from "electron";
import * as Channels from "../channels.ts";
import { readDiaFrames, diaInputCommand } from "./diaStream.ts";
import { expect, it, vi } from "vite-plus/test";
import { attachDiaPane, diaWebUrl, fitDiaPane } from "./dia.ts";

it("keeps web routes, fragments and local development ports", () => {
  expect(diaWebUrl("http://localhost:5173/path?q=1#view")).toBe(
    "http://localhost:5173/path?q=1#view",
  );
  expect(diaWebUrl("https://example.org")).toBe("https://example.org/");
});
it("rejects local files, credentials, app links and invalid input", () => {
  for (const value of [
    "file:///tmp/test",
    "javascript:alert(1)",
    "https://user:pass@example.org",
    "screem://test",
    "--args",
    "http://",
    "https://a\nb",
  ])
    expect(diaWebUrl(value)).toBeNull();
});

it("fits the actual browser inside a scaled pane on a secondary display", () => {
  const host = { x: -1200, y: 30, width: 1200, height: 800 };
  expect(fitDiaPane(host, { x: 200, y: 40, width: 800, height: 800 }, 1.25)).toEqual({
    x: -950,
    y: 80,
    width: 950,
    height: 750,
  });
  expect(fitDiaPane(host, { x: 700, y: 40, width: 800, height: 600 }, 1)).toEqual({
    x: -500,
    y: 70,
    width: 500,
    height: 600,
  });
  expect(fitDiaPane(host, { x: -20, y: -20, width: 64, height: 60 }, 1)).toEqual({
    x: -1200,
    y: 30,
    width: 44,
    height: 40,
  });
  expect(fitDiaPane(host, { x: 1200, y: 0, width: 80, height: 60 }, 1)).toBeNull();
});

it("reassembles split frame headers and payloads, rejecting invalid lengths", () => {
  const seen: Buffer[] = [];
  const read = readDiaFrames((frame) => seen.push(frame));
  for (const data of [
    [0, 0],
    [0, 3, 1],
    [2, 3, 0, 0, 0, 1, 4],
  ])
    expect(read(Buffer.from(data))).toBe(true);
  expect(seen.map((frame) => [...frame])).toEqual([[1, 2, 3], [4]]);
  for (const length of [0, 16 * 1024 * 1024 + 1]) {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(length);
    expect(read(header)).toBe(false);
  }
});

const pointer = { kind: "down", x: 0.5, y: 0.2, button: 1, clicks: 1, modifiers: 8, dx: 0, dy: 0 };
const key = { kind: "keyUp", code: "KeyA", key: "A", modifiers: 1, repeat: false };
it("limits coordinates, key sizes and control fields before writing to the native process", () => {
  expect(diaInputCommand({ ...pointer, targetPid: 123 })).toEqual(pointer);
  expect(diaInputCommand(key)).toEqual(key);
  for (const field of [
    { x: NaN },
    { x: 2 },
    { button: -1 },
    { dy: Infinity },
    { modifiers: 32 },
    { kind: "show" },
    { kind: "keyDown" },
  ])
    expect(diaInputCommand({ ...pointer, ...field })).toBeNull();
  expect(diaInputCommand({ ...key, key: "a".repeat(129) })).toBeNull();
});

it("isolates input, bounds frame delivery and retains the same helper across tab changes", async () => {
  const worker = Object.assign(new NodeEvents.EventEmitter(), {
    stdin: new NodeStream.PassThrough(),
    stdout: new NodeStream.PassThrough(),
    stderr: new NodeStream.PassThrough(),
  });
  const writes: string[] = [];
  worker.stdin.on("data", (chunk: Buffer) => writes.push(chunk.toString().trim()));
  const launch = vi.fn(() => worker);
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    ipc: new NodeEvents.EventEmitter(),
    mainFrame: {},
    send: vi.fn(),
    isDestroyed: () => false,
    getZoomFactor: () => 1,
  });
  let focused = true;
  const win = Object.assign(new NodeEvents.EventEmitter(), {
    webContents: contents,
    getMediaSourceId: () => "window:123:0",
    isFocused: () => focused,
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
  });
  const update = attachDiaPane(
    win as unknown as BrowserWindow,
    "/helper",
    launch as unknown as typeof NodeChildProcess.spawn,
  );
  const rect = { x: 0, y: 0, width: 80, height: 60 };
  const showing = update(rect);
  expect(launch).toHaveBeenCalledWith("/helper", ["123"], expect.anything());
  worker.stderr.write("ready\n");
  expect(await showing).toBe("ready");
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const input = (frame: object) => contents.ipc.emit(Channels.DIA_INPUT_CHANNEL, frame, pointer);
  input({ ...event, senderFrame: {} });
  input({ ...event, sender: {} });
  focused = false;
  input(event);
  expect(writes).toHaveLength(1);
  focused = true;
  input(event);
  expect(JSON.parse(writes[1]!)).toEqual(pointer);
  const frame = () => worker.stdout.write(Buffer.from([0, 0, 0, 1, 255]));
  frame();
  frame();
  const sent = () => contents.send.mock.calls.filter(([ch]) => ch === Channels.DIA_FRAME_CHANNEL);
  expect(sent()).toHaveLength(1);
  contents.ipc.emit(Channels.DIA_FRAME_ACK_CHANNEL, event, sent()[0]![1]);
  frame();
  expect(sent()).toHaveLength(2);
  expect(await update(null)).toBe("closed");
  input(event);
  frame();
  expect(sent()).toHaveLength(2);
  expect(writes).toHaveLength(3);
  expect(JSON.parse(writes[2]!)).toEqual({ kind: "hide" });
  const reopening = update(rect);
  worker.stderr.write("screen\n");
  expect(await reopening).toBe("screen");
  expect(launch).toHaveBeenCalledTimes(1);
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  expect(JSON.parse(writes.at(-1)!)).toEqual({ kind: "hide" });
  win.emit("closed");
  worker.emit("close");
});
