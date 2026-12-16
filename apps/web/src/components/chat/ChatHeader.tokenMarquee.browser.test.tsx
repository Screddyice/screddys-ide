import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));

import "~/index.css";
import { render } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";
import { SplitContext } from "./SplitThreadButton";

async function mount(width: number) {
  await page.viewport(Math.max(width, 400), 240);
  return render(
    <SplitContext value={{ paneCount: 1, setPaneCount: () => {}, stacked: false }}>
      <div className="dark flex bg-black text-white" style={{ width }}>
        <ChatHeader
          activeThreadEnvironmentId={EnvironmentId.make("environment")}
          activeThreadId={ThreadId.make("thread")}
          activeThreadTitle="Stop False SearXNG Outage"
          activeThreadRunning={false}
          isServerThread={false}
          activeProject={null}
          parentThreadLink={null}
          onOpenThread={() => {}}
          rightPanelOpen={false}
          onNewThreadInProject={() => {}}
          activeThreadTotalTokens={223_400_000}
        />
      </div>
    </SplitContext>,
  );
}

const counter = () => document.querySelector<HTMLElement>("[data-overflow-marquee]")!;
const track = () => counter().firstElementChild as HTMLElement;

it("scrolls the header token counter like a marquee when it does not fit", async () => {
  await using _view = await mount(330);
  await expect.poll(() => counter().getAttribute("data-overflow-marquee")).toBe("scrolling");
  expect(getComputedStyle(track()).animationName).toBe("overflow-marquee");
  expect(track().scrollWidth).toBeGreaterThan(counter().clientWidth);
  // The counter stays inside the breadcrumb and never runs under the split button.
  const split = document.querySelector<HTMLElement>('button[aria-label="Split screen"]')!;
  expect(counter().getBoundingClientRect().right).toBeLessThanOrEqual(
    split.getBoundingClientRect().left + 0.5,
  );
  // The text moves over time.
  const first = getComputedStyle(track()).transform;
  await expect.poll(() => getComputedStyle(track()).transform).not.toBe(first);
});

it("shows the header token counter static when it fits", async () => {
  await using _view = await mount(1100);
  await expect.poll(() => counter().clientWidth).toBeGreaterThan(0);
  expect(counter().getAttribute("data-overflow-marquee")).toBe("static");
  expect(getComputedStyle(track()).animationName).toBe("none");
  expect(track().scrollWidth).toBeLessThanOrEqual(counter().clientWidth + 1);
});

it("falls back to an ellipsis with reduced motion", async () => {
  const media = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    query === "(prefers-reduced-motion: reduce)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addListener: () => undefined,
          removeListener: () => undefined,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        } as MediaQueryList)
      : media(query)) as typeof window.matchMedia;
  try {
    await using _view = await mount(330);
    await expect.poll(() => counter().getAttribute("data-overflow-marquee")).toBe("truncated");
    expect(track().classList.contains("overflow-marquee-track")).toBe(false);
    expect(getComputedStyle(track()).textOverflow).toBe("ellipsis");
  } finally {
    window.matchMedia = media;
  }
});
