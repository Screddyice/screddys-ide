/** Spring stiffness: 90% of a page in about 0.2 s, at rest in about 0.5 s. */
const GLIDE_OMEGA_PER_MS = 0.018;
const GLIDE_REST_PX = 0.25;
const GLIDE_REST_PX_PER_MS = 0.02;
/** A stalled frame moves this much at most, so the glide pauses rather than lurches. */
const GLIDE_MAX_FRAME_MS = 32;

const HOLD_DELAY_MS = 200;
const HOLD_PAGE_MS = 160;
const HOLD_ACCELERATION_MS = 400;
const HOLD_MAX_MULTIPLIER = 2;

const PAGE_SCROLL_ALIGNMENT_OFFSET_PX = 36;
const PAGE_SCROLL_BOUNDARY_EPSILON_PX = 1;

export type PageScrollKey = "PageUp" | "PageDown";

type PageScrollMetrics = {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
};

export function canScrollInDirection(
  { clientHeight, scrollHeight, scrollTop }: PageScrollMetrics,
  key: PageScrollKey,
): boolean {
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const clampedScrollTop = Math.min(maxScrollTop, Math.max(0, scrollTop));
  return key === "PageUp"
    ? clampedScrollTop > PAGE_SCROLL_BOUNDARY_EPSILON_PX
    : clampedScrollTop < maxScrollTop - PAGE_SCROLL_BOUNDARY_EPSILON_PX;
}

export function getTimelinePageScrollKey({
  altKey,
  clientHeight,
  ctrlKey,
  defaultPrevented,
  isComposing,
  key,
  keyCode,
  metaKey,
  scrollHeight,
  scrollTop,
  shiftKey,
}: {
  altKey: boolean;
  clientHeight: number;
  ctrlKey: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
  key: string;
  keyCode: number;
  metaKey: boolean;
  scrollHeight: number;
  scrollTop: number;
  shiftKey: boolean;
}): PageScrollKey | null {
  if (key !== "PageUp" && key !== "PageDown") {
    return null;
  }
  if (
    defaultPrevented ||
    isComposing ||
    keyCode === 229 ||
    altKey ||
    ctrlKey ||
    metaKey ||
    shiftKey
  ) {
    return null;
  }

  const editorCanScroll = canScrollInDirection({ clientHeight, scrollHeight, scrollTop }, key);
  return editorCanScroll ? null : key;
}

type PageScrollContainer = PageScrollMetrics & {
  getBoundingClientRect: () => {
    height: number;
  };
};

type PageScrollEnv = {
  now: () => number;
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (handle: number) => void;
  setTimeout: (callback: () => void, delay: number) => number;
  clearTimeout: (handle: number) => void;
  prefersReducedMotion: () => boolean;
  /** Calls back when the reader starts moving the view another way. Returns the unsubscribe. */
  onUserInterrupt: (stop: () => void) => () => void;
};

const INTERRUPTING_KEYS = new Set(["Home", "End", "Enter", "Escape"]);

function onUserInterrupt(stop: () => void): () => void {
  const listeners = new AbortController();
  const options = { capture: true, passive: true, signal: listeners.signal };
  for (const type of ["wheel", "touchstart", "pointerdown"]) {
    window.addEventListener(type, stop, options);
  }
  window.addEventListener(
    "keydown",
    (event) => {
      if (INTERRUPTING_KEYS.has(event.key)) stop();
    },
    options,
  );
  return () => listeners.abort();
}

function getDefaultEnv(): PageScrollEnv {
  return {
    now: () => performance.now(),
    requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
    cancelAnimationFrame: (handle) => window.cancelAnimationFrame(handle),
    setTimeout: (callback, delay) => window.setTimeout(callback, delay),
    clearTimeout: (handle) => window.clearTimeout(handle),
    prefersReducedMotion: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    onUserInterrupt,
  };
}

interface Glide {
  position: number;
  /** May lie past the content, so a glide to the end still reaches it when the content grows. */
  target: number;
  velocity: number;
  /** What scrollTop read back after our last write; any difference is someone else's scroll. */
  written: number;
  time: number;
  frame: number;
  readonly unsubscribe: () => void;
}

export interface PageScrollController {
  /** Returns whether the key moves this container. */
  readonly handleKeyDown: (key: PageScrollKey) => boolean;
  readonly handleKeyUp: (key: string) => void;
  readonly releaseActiveKey: () => void;
  /** Stops any motion where it is, for code about to place the view itself. */
  readonly cancel: () => void;
}

export function createPageScrollController({
  getContainer,
  getScrollPaddingBottomPx,
  onScrollStart,
  env = getDefaultEnv(),
}: {
  getContainer: () => PageScrollContainer | null;
  getScrollPaddingBottomPx: () => number;
  onScrollStart?: (key: PageScrollKey) => void;
  env?: PageScrollEnv;
}): PageScrollController {
  let glide: Glide | null = null;
  let activeKey: PageScrollKey | null = null;
  let holdTimeout = 0;
  let holdStart: number | null = null;

  const readPageDistance = (container: PageScrollContainer) =>
    Math.max(
      0,
      container.getBoundingClientRect().height -
        PAGE_SCROLL_ALIGNMENT_OFFSET_PX -
        getScrollPaddingBottomPx(),
    );
  const direction = (key: PageScrollKey) => (key === "PageUp" ? -1 : 1);

  const stopGlide = () => {
    if (!glide) return;
    env.cancelAnimationFrame(glide.frame);
    glide.unsubscribe();
    glide = null;
  };

  const releaseActiveKey = () => {
    if (holdTimeout !== 0) env.clearTimeout(holdTimeout);
    holdTimeout = 0;
    // Aiming this far ahead makes the spring coast to a stop without a change in speed.
    if (glide && holdStart !== null) {
      glide.target = glide.position + glide.velocity / GLIDE_OMEGA_PER_MS;
    }
    holdStart = null;
    activeKey = null;
  };

  const cancel = () => {
    stopGlide();
    releaseActiveKey();
  };

  const step = (container: PageScrollContainer, now: number) => {
    if (!glide) return;
    const elapsed = Math.min(GLIDE_MAX_FRAME_MS, Math.max(0, now - glide.time));
    glide.time = Math.max(glide.time, now);

    const drift = container.scrollTop - glide.written;
    glide.position += drift;
    glide.target += drift;
    if (holdStart !== null && activeKey !== null) {
      const ramp = Math.min(1, Math.max(0, now - holdStart) / HOLD_ACCELERATION_MS);
      const speed =
        (readPageDistance(container) * (1 + ramp * (HOLD_MAX_MULTIPLIER - 1))) / HOLD_PAGE_MS;
      glide.target += speed * elapsed * direction(activeKey);
    }
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const goal = Math.min(maxScrollTop, Math.max(0, glide.target));

    // Critically damped spring, solved exactly so the motion is the same at any frame rate.
    const offset = glide.position - goal;
    const impulse = glide.velocity + GLIDE_OMEGA_PER_MS * offset;
    const decay = Math.exp(-GLIDE_OMEGA_PER_MS * elapsed);
    const nextOffset = (offset + impulse * elapsed) * decay;
    glide.velocity = (glide.velocity - GLIDE_OMEGA_PER_MS * impulse * elapsed) * decay;

    if (
      elapsed > 0 &&
      Math.abs(nextOffset) < GLIDE_REST_PX &&
      Math.abs(glide.velocity) < GLIDE_REST_PX_PER_MS
    ) {
      container.scrollTop = goal;
      stopGlide();
      return;
    }
    glide.position = Math.min(maxScrollTop, Math.max(0, goal + nextOffset));
    container.scrollTop = glide.position;
    glide.written = container.scrollTop;
    glide.frame = env.requestAnimationFrame((time) => step(container, time));
  };

  const glideBy = (container: PageScrollContainer, distance: number) => {
    if (glide) {
      const continues = Math.sign(glide.target - glide.position) === Math.sign(distance);
      glide.target = (continues ? glide.target : glide.position) + distance;
      return;
    }
    glide = {
      position: container.scrollTop,
      target: container.scrollTop + distance,
      velocity: 0,
      written: container.scrollTop,
      time: env.now(),
      frame: env.requestAnimationFrame((time) => step(container, time)),
      unsubscribe: env.onUserInterrupt(cancel),
    };
  };

  return {
    handleKeyDown(key) {
      const container = getContainer();
      if (!container) return false;
      const reducedMotion = env.prefersReducedMotion();
      if (activeKey === key && !reducedMotion) return true;
      if (!canScrollInDirection(container, key)) return false;

      releaseActiveKey();
      activeKey = key;
      onScrollStart?.(key);

      const distance = readPageDistance(container) * direction(key);
      if (reducedMotion) {
        container.scrollTop += distance;
        return true;
      }
      glideBy(container, distance);
      holdTimeout = env.setTimeout(() => {
        holdTimeout = 0;
        if (glide) holdStart = env.now();
      }, HOLD_DELAY_MS);
      return true;
    },
    handleKeyUp(key) {
      if (activeKey === key) releaseActiveKey();
    },
    releaseActiveKey,
    cancel,
  };
}
