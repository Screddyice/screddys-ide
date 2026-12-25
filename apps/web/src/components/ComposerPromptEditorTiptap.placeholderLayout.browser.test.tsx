import { createRef } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../test/render";
import { ComposerPromptEditorTiptap as ComposerPromptEditor } from "./ComposerPromptEditorTiptap";

const LONG =
  "Live commit: f7ea87051b8db3d03e4d1aeba62cd90ffa3f978f, which is #653's merge commit. main had nothing newer, so nothing else shipped.";

function Harness({
  split,
  width,
  placeholder,
}: {
  split: boolean;
  width: number;
  placeholder: string;
}) {
  return (
    <div
      data-split-layout-active={split || undefined}
      className="@container/chat-pane"
      style={{ width }}
    >
      <div data-chat-composer-surface="true" className="rounded-2xl border border-border">
        <div data-chat-composer-body="true" className="relative px-4 pt-3.5 pb-2">
          <div className="relative">
            <ComposerPromptEditor
              editorRef={createRef()}
              value=""
              cursor={0}
              richTextEnabled={true}
              contextRecords={new Map()}
              skills={[]}
              disabled={false}
              placeholder={placeholder}
              placeholderSuffix={
                <span data-tab-hint className="ml-2 inline-flex">
                  Tab
                </span>
              }
              onChange={() => {}}
              onPaste={() => {}}
            />
          </div>
        </div>
        <div data-chat-composer-footer="true" className="flex items-center justify-end px-2 pb-2">
          <button type="button">Opus 5.5 Extra High</button>
          <button type="button">Send</button>
        </div>
      </div>
    </div>
  );
}

it.each([
  ["split pane 300 px wide", true, 300],
  ["split pane 560 px wide", true, 560],
  ["single pane 700 px wide", false, 700],
] as const)(
  "keeps a multi-line follow-up suggestion above the composer controls (%s)",
  async (_name, split, width) => {
    await render(<Harness split={split} width={width} placeholder={LONG} />);
    const hint = document.querySelector<HTMLElement>("[data-tab-hint]")!;
    const placeholder = hint.parentElement!;
    const footer = document.querySelector<HTMLElement>("[data-chat-composer-footer]")!;
    // The whole suggestion, including its Tab hint, stays above the controls row.
    expect(hint.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      footer.getBoundingClientRect().top + 0.5,
    );
    expect(placeholder.scrollHeight).toBeLessThanOrEqual(placeholder.clientHeight + 1);
  },
);

it("keeps a one-line placeholder at the compact split composer height", async () => {
  await render(<Harness split width={560} placeholder="Ask anything" />);
  const editor = document.querySelector<HTMLElement>("[data-testid=composer-editor]")!;
  const footer = document.querySelector<HTMLElement>("[data-chat-composer-footer]")!;
  expect(footer.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    editor.getBoundingClientRect().bottom - 1,
  );
  expect(editor.getBoundingClientRect().height).toBeLessThan(40);
});

it.each([
  ["one-line", "Ask anything"],
  ["multi-line", LONG],
] as const)("types into the editor after a click on a %s placeholder", async (_name, text) => {
  // No route is involved; the editor only reads its props.
  await using _screen = await render(<Harness split={false} width={700} placeholder={text} />, {
    router: false,
  });
  const editor = document.querySelector<HTMLElement>("[data-testid=composer-editor]")!;
  const placeholder = document.querySelector<HTMLElement>("[data-tab-hint]")!.parentElement!;
  const box = placeholder.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + 20, box.top + 8) as HTMLElement;
  await userEvent.click(hit);
  await userEvent.keyboard("steer this");
  await expect.element(editor).toHaveTextContent("steer this");
});
