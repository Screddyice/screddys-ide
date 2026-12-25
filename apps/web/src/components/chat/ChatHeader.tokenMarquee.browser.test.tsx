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

const translateX = (element: HTMLElement) =>
  new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;

it("scrolls the overflowing header token counter right to left as a seamless one-way ticker", async () => {
  await using _view = await mount(200);
  await expect.poll(() => counter().getAttribute("data-overflow-marquee")).toBe("scrolling");
  const style = getComputedStyle(track());
  expect(style.animationName).toBe("overflow-marquee");
  expect(style.animationTimingFunction).toBe("linear");
  expect(style.animationIterationCount).toBe("infinite");
  expect(style.animationDirection).toBe("normal");
  // The text is rendered twice, the second copy hidden from assistive tech, so the loop has no jump.
  const copies = [...track().children] as HTMLElement[];
  expect(copies).toHaveLength(2);
  expect(copies[1]!.getAttribute("aria-hidden")).toBe("true");
  expect(copies[1]!.textContent).toBe(copies[0]!.textContent);
  expect(copies[0]!.getBoundingClientRect().width).toBeGreaterThan(counter().clientWidth);
  // The loop distance is one copy plus the gap, so the second copy lands where the first started.
  const gap = copies[1]!.getBoundingClientRect().left - copies[0]!.getBoundingClientRect().right;
  const distance = Number.parseFloat(track().style.getPropertyValue("--overflow-marquee-distance"));
  expect(distance).toBeCloseTo(copies[0]!.getBoundingClientRect().width + gap, 0);
  // The counter stays inside the breadcrumb and never runs under the "..." menu, the first button here.
  const menu = document.querySelector<HTMLElement>("[data-split-chrome-overflow]")!;
  expect(menu.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(counter().getBoundingClientRect().right).toBeLessThanOrEqual(
    menu.getBoundingClientRect().left + 0.5,
  );
  // The text keeps moving left.
  const first = translateX(track());
  await expect.poll(() => translateX(track())).toBeLessThan(first - 0.5);
});

it("shows the header token counter static when it fits", async () => {
  await using _view = await mount(1100);
  await expect.poll(() => counter().clientWidth).toBeGreaterThan(0);
  expect(counter().getAttribute("data-overflow-marquee")).toBe("static");
  expect(getComputedStyle(track()).animationName).toBe("none");
  expect(track().scrollWidth).toBeLessThanOrEqual(counter().clientWidth + 1);
  expect(track().children).toHaveLength(1);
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
    await using _view = await mount(200);
    await expect.poll(() => counter().getAttribute("data-overflow-marquee")).toBe("truncated");
    expect(track().classList.contains("overflow-marquee-track")).toBe(false);
    expect(getComputedStyle(track()).textOverflow).toBe("ellipsis");
  } finally {
    window.matchMedia = media;
  }
});
