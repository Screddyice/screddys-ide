import { describe, expect, it, vi } from "vite-plus/test";

import { createPageScrollController } from "~/components/chat/pageScrollController";
import { installPageKeyScrolling, registerTimelinePageScroller } from "./pageKeyScrolling";

function mount(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  const uninstall = installPageKeyScrolling();
  return {
    find: (id: string) => root.querySelector<HTMLElement>(`#${id}`)!,
    [Symbol.dispose]() {
      uninstall();
      root.remove();
    },
  };
}

const scroller = (id: string, inner = "", style = "") =>
  `<div id="${id}" style="height:200px;overflow-y:auto;${style}">${inner}<div style="height:2000px"></div></div>`;
const main = (inner: string) =>
  `<main data-slot="sidebar-inset" style="position:fixed;inset:0 0 auto 300px;height:200px">${inner}</main>`;

function press(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  window.dispatchEvent(new KeyboardEvent("keyup", { key }));
  return event.defaultPrevented;
}

describe("page keys", () => {
  it("glide the main page when nothing is focused", async () => {
    using page = mount(scroller("side") + main(scroller("content")));
    expect(press("PageDown")).toBe(true);
    expect(page.find("content").scrollTop).toBe(0);
    await vi.waitFor(() => expect(page.find("content").scrollTop).toBe(164));
    expect(page.find("side").scrollTop).toBe(0);
  });

  it("follow the focused area, then the last one clicked", async () => {
    using page = mount(
      scroller("side", '<button id="item">Item</button><p id="text">Text</p>') +
        main(scroller("content")),
    );
    press("PageDown", page.find("item"));
    await vi.waitFor(() => expect(page.find("side").scrollTop).toBe(164));
    page.find("text").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    press("PageUp");
    await vi.waitFor(() => expect(page.find("side").scrollTop).toBe(0));
    expect(page.find("content").scrollTop).toBe(0);
  });

  it("stay with the clicked area after its clicked row is gone", () => {
    using page = mount(
      scroller("side", '<div><p id="row">Row</p></div>') + main(scroller("content")),
    );
    const row = page.find("row");
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    row.parentElement!.remove();
    page.find("side").scrollTop = 5000;
    // The side area is at its end, so only the main page could take this key.
    expect(press("PageDown")).toBe(false);
  });

  it("chain out of a finished inner area unless it contains its scrolling", () => {
    using page = mount(
      main(
        scroller(
          "outer",
          scroller("chained") + scroller("contained", "", "overscroll-behavior:contain"),
        ),
      ),
    );
    for (const id of ["chained", "contained"]) page.find(id).scrollTop = 5000;
    expect(press("PageDown", page.find("contained"))).toBe(false);
    expect(press("PageDown", page.find("chained"))).toBe(true);
  });

  it.each([
    ["a text field", '<input id="target">', {}],
    ["a list that pages itself", '<div id="target" role="listbox" tabindex="0"></div>', {}],
    ["text being composed", '<button id="target"></button>', { isComposing: true }],
    ["a shortcut", '<button id="target"></button>', { metaKey: true }],
  ])("leave %s alone", (_name, html, init) => {
    using page = mount(main(scroller("content", html)));
    expect(press("PageDown", page.find("target"), init)).toBe(false);
  });

  // macOS scrolls an editor with these keys; elsewhere they move its caret.
  it.each([
    ["MacIntel", true],
    ["Linux x86_64", false],
  ])("in an open file on %s glide: %s", (platform, glides) => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    using page = mount(
      main(scroller("content", '<div id="target" role="textbox" contenteditable="true"></div>')),
    );
    expect(press("PageDown", page.find("target"))).toBe(glides);
  });

  it("belong to the main chat when nothing is focused, whatever covers the middle", () => {
    const panel = (id: string, attributes = "") =>
      `<div ${attributes} style="position:absolute;inset:0 0 0 20%">${scroller(id)}</div>`;
    using page = mount(
      main(scroller("chat") + panel("file") + panel("side-chat", "data-side-chat-pane")),
    );
    const onScrollStart = vi.fn();
    using registrations = new DisposableStack();
    for (const id of ["side-chat", "chat"]) {
      const container = page.find(id);
      const controller = createPageScrollController({
        getContainer: () => container,
        getScrollPaddingBottomPx: () => 0,
        onScrollStart: () => onScrollStart(id),
      });
      registrations.defer(registerTimelinePageScroller(container, controller));
    }
    expect(press("PageDown")).toBe(true);
    expect(onScrollStart.mock.calls).toEqual([["chat"]]);

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.style.cssText = "position:fixed;inset:0";
    registrations.defer(() => dialog.remove());
    document.body.append(dialog);
    expect(press("PageDown")).toBe(false);
  });
});
