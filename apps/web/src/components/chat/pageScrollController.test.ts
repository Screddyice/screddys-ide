import { describe, expect, test } from "vite-plus/test";

import { createPageScrollController, getTimelinePageScrollKey } from "./pageScrollController";

describe("page scroll helpers", () => {
  const composerPageScrollEvent = (
    overrides: Partial<Parameters<typeof getTimelinePageScrollKey>[0]> = {},
  ) => ({
    altKey: false,
    clientHeight: 200,
    ctrlKey: false,
    defaultPrevented: false,
    isComposing: false,
    key: "PageDown",
    keyCode: 34,
    metaKey: false,
    scrollHeight: 200,
    scrollTop: 0,
    shiftKey: false,
    ...overrides,
  });

  test("leaves page keys to IME composition", () => {
    expect(getTimelinePageScrollKey(composerPageScrollEvent({ isComposing: true }))).toBeNull();
    expect(getTimelinePageScrollKey(composerPageScrollEvent({ keyCode: 229 }))).toBeNull();
  });

  test("leaves page keys to an overflowing composer until it reaches the boundary", () => {
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 0 })),
    ).toBeNull();
    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 400,
        }),
      ),
    ).toBeNull();

    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 0,
        }),
      ),
    ).toBe("PageUp");
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 400 })),
    ).toBe("PageDown");
  });

  test("hands off page keys within a fractional pixel of the composer boundary", () => {
    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 0.5,
        }),
      ),
    ).toBe("PageUp");
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 399.5 })),
    ).toBe("PageDown");
  });
});

const FRAME_MS = 8;
const PAGE_PX = 964;

function setup({ scrollTop = 0, scrollHeight = 20_000, reducedMotion = false } = {}) {
  let now = 0;
  let nextHandle = 1;
  let interrupt: (() => void) | null = null;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { at: number; run: () => void }>();
  const container = {
    clientHeight: 1000,
    scrollHeight,
    scrollTop,
    getBoundingClientRect: () => ({ height: 1000 }),
  };
  const controller = createPageScrollController({
    getContainer: () => container,
    getScrollPaddingBottomPx: () => 0,
    env: {
      now: () => now,
      requestAnimationFrame: (run) => {
        frames.set(nextHandle, run);
        return nextHandle++;
      },
      cancelAnimationFrame: (handle) => void frames.delete(handle),
      setTimeout: (run, delay) => {
        timers.set(nextHandle, { at: now + delay, run });
        return nextHandle++;
      },
      clearTimeout: (handle) => void timers.delete(handle),
      prefersReducedMotion: () => reducedMotion,
      onUserInterrupt: (stop) => {
        interrupt = stop;
        return () => {
          interrupt = null;
        };
      },
    },
  });
  /** Runs `count` frames and returns how far each one moved. */
  const run = (count: number, frameMs = FRAME_MS) =>
    Array.from({ length: count }, () => {
      const before = container.scrollTop;
      now += frameMs;
      const pendingTimers = Array.from(timers);
      for (const [handle, timer] of pendingTimers) {
        if (timer.at > now) continue;
        timers.delete(handle);
        timer.run();
      }
      const pendingFrames = Array.from(frames);
      for (const [handle, frame] of pendingFrames) {
        frames.delete(handle);
        frame(now);
      }
      return container.scrollTop - before;
    });
  const tap = (key: "PageUp" | "PageDown") => {
    controller.handleKeyDown(key);
    controller.handleKeyUp(key);
  };
  return {
    container,
    controller,
    run,
    tap,
    isAnimating: () => frames.size > 0,
    interrupt: () => interrupt?.(),
  };
}

describe("page scroll motion", () => {
  test("eases one page in small steps and settles softly on the exact page", () => {
    const { container, run, tap, isAnimating } = setup();
    tap("PageDown");
    const steps = run(100);

    expect(container.scrollTop).toBe(PAGE_PX);
    expect(isAnimating()).toBe(false);
    const peak = Math.max(...steps);
    expect(peak).toBeLessThan(PAGE_PX / 12);
    expect(steps.every((step) => step >= 0)).toBe(true);
    const slowing = steps.slice(steps.indexOf(peak)).filter((step) => step > 0);
    expect(slowing.pop()).toBeLessThan(0.5);
    expect(slowing).toEqual(slowing.toSorted((a, b) => b - a));
  });

  test("a second press keeps the speed and lands two pages away", () => {
    const { container, run, tap } = setup();
    tap("PageDown");
    const beforePress = run(12).at(-1)!;
    tap("PageDown");
    expect(run(1)[0]).toBeGreaterThanOrEqual(beforePress);
    run(120);
    expect(container.scrollTop).toBe(2 * PAGE_PX);
  });

  test("reversing turns back one page from where the reader is", () => {
    const { container, run, tap } = setup({ scrollTop: 5000 });
    tap("PageDown");
    run(12);
    const turnedAt = container.scrollTop;
    tap("PageUp");
    run(120);
    expect(container.scrollTop).toBe(turnedAt - PAGE_PX);
  });

  test("holding keeps moving and letting go coasts to a stop", () => {
    const { container, controller, run, isAnimating } = setup({ scrollHeight: 200_000 });
    controller.handleKeyDown("PageDown");
    const cruising = run(150).at(-1)!;
    expect(container.scrollTop).toBeGreaterThan(2 * PAGE_PX);
    controller.handleKeyUp("PageDown");
    const coast = run(100);
    expect(coast[0]).toBeGreaterThan(0);
    expect(coast[0]).toBeLessThanOrEqual(cruising);
    expect(isAnimating()).toBe(false);
  });

  test("stops at the end of the content, also while held", () => {
    const { container, controller, run, isAnimating } = setup({ scrollHeight: 2500 });
    controller.handleKeyDown("PageDown");
    run(200);
    expect(container.scrollTop).toBe(1500);
    expect(isAnimating()).toBe(false);
  });

  test("reaches the end when the content grows during the glide", () => {
    const { container, run, tap } = setup({ scrollTop: 1000, scrollHeight: 2500 });
    tap("PageDown");
    run(15);
    container.scrollHeight += 100;
    run(120);
    expect(container.scrollTop).toBe(1600);
  });

  test("moves with content that shifts during the glide", () => {
    const { container, run, tap } = setup({ scrollTop: 5000 });
    tap("PageUp");
    run(5);
    container.scrollTop += 300;
    run(120);
    expect(container.scrollTop).toBe(5300 - PAGE_PX);
  });

  test("carries on after a stalled frame instead of lurching to the end", () => {
    const { container, run, tap } = setup();
    tap("PageDown");
    run(5);
    expect(run(1, 300)[0]).toBeLessThan(PAGE_PX / 3);
    run(100);
    expect(container.scrollTop).toBe(PAGE_PX);
  });

  test("hands over at once when the reader scrolls another way", () => {
    const { container, run, tap, interrupt, isAnimating } = setup();
    tap("PageDown");
    run(5);
    const stoppedAt = container.scrollTop;
    interrupt();
    run(20);
    expect(container.scrollTop).toBe(stoppedAt);
    expect(isAnimating()).toBe(false);
  });

  test("jumps without motion when the reader asked for less of it", () => {
    const { container, controller, isAnimating } = setup({ reducedMotion: true });
    controller.handleKeyDown("PageDown");
    expect(container.scrollTop).toBe(PAGE_PX);
    // Holding the key repeats it.
    controller.handleKeyDown("PageDown");
    expect(container.scrollTop).toBe(2 * PAGE_PX);
    expect(isAnimating()).toBe(false);
  });
});
