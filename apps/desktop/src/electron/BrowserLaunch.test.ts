import { expect, it, vi } from "vite-plus/test";
import { createExternalOpener } from "./BrowserLaunch.ts";

it("queues cold-start web links without passing destinations to the launch check", async () => {
  const gate = Promise.withResolvers<void>();
  const prepare = vi.fn(async (_scheme: string) => gate.promise);
  const open = vi.fn(async (_url: string) => {});
  const send = createExternalOpener(open, prepare);
  const first = send("darwin", "https://example.org/path?a=1#view");
  const second = send("darwin", "http://localhost:1234/");
  await Promise.resolve();
  expect(open).not.toHaveBeenCalled();
  expect(prepare.mock.calls).toEqual([["https:"]]);
  gate.resolve();
  await Promise.all([first, second]);
  expect(prepare.mock.calls).toEqual([["https:"], ["http:"]]);
  expect(open.mock.calls).toEqual([
    ["https://example.org/path?a=1#view"],
    ["http://localhost:1234/"],
  ]);
});

it("preserves the system handoff if preflight fails and recovers after a rejected link", async () => {
  const prepare = vi.fn().mockRejectedValue(new Error("launch unavailable"));
  const open = vi.fn().mockRejectedValueOnce(new Error("rejected")).mockResolvedValue(undefined);
  const send = createExternalOpener(open, prepare);
  await expect(send("darwin", "https://example.com/1")).rejects.toThrow("rejected");
  await send("darwin", "https://example.com/2");
  expect(open.mock.calls).toEqual([["https://example.com/1"], ["https://example.com/2"]]);
});

it("skips preflight for native protocols and other platforms", async () => {
  const prepare = vi.fn();
  const open = vi.fn().mockResolvedValue(undefined);
  await createExternalOpener(open, prepare)("darwin", "vscode://file/a");
  await createExternalOpener(open, prepare)("linux", "https://example.org");
  expect(prepare).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledTimes(2);
});
