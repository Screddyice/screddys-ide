export const PENDING_USER_INPUT_SCROLL_GAP_PX = 8;
export const PENDING_USER_INPUT_SCROLL_REM_CAP = 24;
export const PENDING_USER_INPUT_SCROLL_VIEWPORT_FRACTION = 0.4;

function findVerticalClippingAncestor(start: Element): Element {
  let node: Element | null = start.parentElement;
  while (node) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (style && /(hidden|auto|scroll|clip)/.test(style.overflowY) && node.clientHeight > 0) {
      return node;
    }
    node = node.parentElement;
  }
  return start.ownerDocument.documentElement;
}

export function pendingUserInputScrollMaxHeight({
  clipTop,
  composerTop,
  nonScrollDockHeight,
  viewportHeight,
  rootFontSizePx,
  gapPx = PENDING_USER_INPUT_SCROLL_GAP_PX,
}: {
  clipTop: number;
  composerTop: number;
  nonScrollDockHeight: number;
  viewportHeight: number;
  rootFontSizePx: number;
  gapPx?: number;
}): number {
  const remCap = PENDING_USER_INPUT_SCROLL_REM_CAP * rootFontSizePx;
  const viewportCap = viewportHeight * PENDING_USER_INPUT_SCROLL_VIEWPORT_FRACTION;
  const cap = Math.min(remCap, viewportCap);
  const available = composerTop - clipTop - gapPx - nonScrollDockHeight;
  return Math.max(0, Math.min(cap, available));
}

function measurePendingUserInputScrollMaxHeight(root: HTMLElement): number | null {
  const overlay = root.closest("[data-chat-composer-overlay]");
  const clip = findVerticalClippingAncestor(overlay ?? root);
  const scroll = root.querySelector("[data-pending-user-input-scroll]");
  if (!(scroll instanceof HTMLElement)) return null;
  const composer =
    overlay?.querySelector("[data-chat-composer-surface], [data-chat-composer-main-surface]") ??
    null;
  const dock = root.closest("[data-slot=composer-banner-attachment]") ?? root;
  const view = root.ownerDocument.defaultView;
  return pendingUserInputScrollMaxHeight({
    clipTop: clip.getBoundingClientRect().top,
    composerTop:
      composer instanceof Element
        ? composer.getBoundingClientRect().top
        : root.getBoundingClientRect().bottom,
    nonScrollDockHeight:
      dock.getBoundingClientRect().height - scroll.getBoundingClientRect().height,
    viewportHeight: view?.innerHeight ?? 0,
    rootFontSizePx: readRootFontSizePx(root),
  });
}

export function observePendingUserInputScrollMaxHeight(
  root: HTMLElement,
  onChange: (maxHeight: number | null) => void,
): () => void {
  const view = root.ownerDocument.defaultView;
  if (!view) return () => {};

  const update = () => {
    onChange(measurePendingUserInputScrollMaxHeight(root));
  };
  const observer = new view.ResizeObserver(update);
  const observe = (node: Element | null) => {
    if (node) observer.observe(node);
  };

  const overlay = root.closest("[data-chat-composer-overlay]");
  observe(root);
  observe(findVerticalClippingAncestor(overlay ?? root));
  observe(overlay);
  observe(
    overlay?.querySelector("[data-chat-composer-surface], [data-chat-composer-main-surface]") ??
      null,
  );
  observe(root.closest("[data-slot=composer-banner-attachment]") ?? root);
  view.addEventListener("resize", update);
  update();
  return () => {
    observer.disconnect();
    view.removeEventListener("resize", update);
  };
}

function readRootFontSizePx(node: Element): number {
  const raw = node.ownerDocument.defaultView?.getComputedStyle(
    node.ownerDocument.documentElement,
  ).fontSize;
  const size = Number.parseFloat(raw ?? "16");
  return Number.isFinite(size) && size > 0 ? size : 16;
}
