import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "~/components/chat/composerFocusRedirect";
import {
  canScrollInDirection,
  createPageScrollController,
  type PageScrollController,
  type PageScrollKey,
} from "~/components/chat/pageScrollController";
import { registerCommands } from "~/shortcuts/dispatcher";
import { isInSideChatPane } from "./sideChatPane";
import { isMacPlatform } from "./utils";

const EDITABLE_TEXT_SELECTOR = [
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
].join(",");

// Text fields and widgets that give page keys their own meaning.
const OWNS_PAGE_KEYS_SELECTOR = [
  "input",
  "textarea",
  "select",
  "iframe",
  "webview",
  EDITABLE_TEXT_SELECTOR,
  '[role="application"]',
  '[role="combobox"]',
  '[role="grid"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="textbox"]',
  '[role="tree"]',
].join(",");

const controllers = new WeakMap<HTMLElement, PageScrollController>();
const timelines = new Set<HTMLElement>();

/** Registers a chat timeline, whose page motion also follows its follow rules. */
export function registerTimelinePageScroller(
  scroller: HTMLElement,
  controller: PageScrollController,
): () => void {
  controllers.set(scroller, controller);
  timelines.add(scroller);
  return () => {
    timelines.delete(scroller);
    if (controllers.get(scroller) === controller) controllers.delete(scroller);
  };
}

function controllerFor(scroller: HTMLElement): PageScrollController {
  let controller = controllers.get(scroller);
  if (!controller) {
    controller = createPageScrollController({
      getContainer: () => scroller,
      getScrollPaddingBottomPx: () => 0,
    });
    controllers.set(scroller, controller);
  }
  return controller;
}

function ownsPageKeys(focused: Element): boolean {
  if (!focused.closest(OWNS_PAGE_KEYS_SELECTOR)) return false;
  // macOS never moves the caret with page keys, so an open file only scrolls.
  return !(isMacPlatform(navigator.platform) && focused.closest(EDITABLE_TEXT_SELECTOR));
}

function parentAcrossShadow(element: Element): Element | null {
  const root = element.getRootNode();
  return element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
}

/**
 * The scroller a page key moves from `start`, chaining outward the way the
 * browser does. `null` means the content there is already at its edge;
 * `undefined` means nothing around `start` scrolls at all.
 */
function findPageScroller(start: Element, key: PageScrollKey): HTMLElement | null | undefined {
  let overflowing = false;
  for (let element: Element | null = start; element; element = parentAcrossShadow(element)) {
    if (!(element instanceof HTMLElement) || element.scrollHeight <= element.clientHeight) continue;
    const { overflowY, overscrollBehaviorY } = getComputedStyle(element);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    if (canScrollInDirection(element, key)) return element;
    overflowing = true;
    if (overscrollBehaviorY !== "auto") return null;
  }
  return overflowing ? null : undefined;
}

function mainContentElement(): Element | null {
  // Unfocused keys belong to the main chat, unless a dialog or menu is open over it.
  if (!document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)) {
    for (const timeline of timelines) if (!isInSideChatPane(timeline)) return timeline;
  }
  const main = document.querySelector('[data-slot="sidebar-inset"]') ?? document.documentElement;
  const box = main.getBoundingClientRect();
  return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
}

/**
 * Page Up and Page Down glide whichever area the reader is in: the focused one,
 * else the one last clicked, else the main chat or page.
 */
export function installPageKeyScrolling(): () => void {
  // With its ancestors: virtual lists drop the pressed row once it scrolls away.
  let lastPressed: EventTarget[] = [];
  let active: PageScrollController | null = null;
  const release = () => {
    active?.releaseActiveKey();
    active = null;
  };

  const listeners = new AbortController();
  const options = { capture: true, passive: true, signal: listeners.signal };
  window.addEventListener(
    "pointerdown",
    (event) => {
      lastPressed = event.composedPath();
    },
    options,
  );
  window.addEventListener("keyup", (event) => active?.handleKeyUp(event.key), options);
  window.addEventListener("blur", release, { signal: listeners.signal });

  const unregister = registerCommands(
    {},
    {
      onKeyDown: (event) => {
        const { key } = event;
        if (key !== "PageUp" && key !== "PageDown") return false;
        if (event.isComposing || event.keyCode === 229) return false;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;

        const focused = event.composedPath()[0];
        const unfocused =
          !(focused instanceof Element) ||
          focused === document.body ||
          focused === document.documentElement;
        if (!unfocused && ownsPageKeys(focused)) return false;

        const start = unfocused
          ? lastPressed.find((target) => target instanceof Element && target.isConnected)
          : focused;
        let scroller = start instanceof Element ? findPageScroller(start, key) : undefined;
        if (scroller === undefined) {
          const main = mainContentElement();
          scroller = main ? findPageScroller(main, key) : undefined;
        }
        if (!scroller) return false;

        const controller = controllerFor(scroller);
        if (controller !== active) release();
        if (!controller.handleKeyDown(key)) return false;
        active = controller;
        event.preventDefault();
        return true;
      },
    },
  );
  return () => {
    release();
    unregister();
    listeners.abort();
  };
}
