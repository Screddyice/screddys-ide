import { expect, it, vi } from "vite-plus/test";
import { stubGlobal } from "../../test/render";
import { configureDiaLinks, openDiaLink, setDiaReady } from "./diaLinks";

it("waits for Dia, preserves click order and keeps destinations out of navigation", async () => {
  const openInDia = vi.fn(async () => true);
  const navigate = vi.fn(async () => {});
  using _bridge = stubGlobal("desktopBridge", { diaPane: vi.fn(), openInDia });
  configureDiaLinks(navigate);
  setDiaReady(false);
  for (const url of [
    "file:///tmp/a",
    "javascript:alert(1)",
    "https://name:pass@example.org",
    "http://",
    "https://a\nb",
  ]) {
    expect(openDiaLink(url)).toBe(false);
  }
  expect(openDiaLink("https://example.org/path?q=1#view")).toBe(true);
  expect(openDiaLink("http://localhost:3000")).toBe(true);
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  expect(openInDia).not.toHaveBeenCalled();
  setDiaReady(true);
  await vi.waitFor(() => expect(openInDia).toHaveBeenCalledTimes(2));
  expect(navigate.mock.calls).toEqual([[], []]);
  expect(openInDia.mock.calls).toEqual([
    ["https://example.org/path?q=1#view"],
    ["http://localhost:3000/"],
  ]);
  setDiaReady(false);
});
