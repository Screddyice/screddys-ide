import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

vi.mock(import("../ChatMarkdown"), () => ({
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { render } from "../../../test/render";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

function fullyVisible(element: Element, container: Element, tolerance = 1) {
  const box = element.getBoundingClientRect();
  const clip = container.getBoundingClientRect();
  return (
    box.top >= clip.top - tolerance &&
    box.bottom <= clip.bottom + tolerance &&
    box.left >= clip.left - tolerance &&
    box.right <= clip.right + tolerance
  );
}

function verticallyInView(element: Element, container: Element, tolerance = 2) {
  const box = element.getBoundingClientRect();
  const clip = container.getBoundingClientRect();
  return box.top >= clip.top - tolerance && box.bottom <= clip.bottom + tolerance;
}

function ConstrainedQuestionPane({
  paneHeight,
  optionCount,
}: {
  paneHeight: number;
  optionCount: number;
}) {
  return (
    <div
      data-testid="clip-pane"
      style={{
        position: "relative",
        overflow: "hidden",
        height: paneHeight,
        width: 480,
        background: "white",
      }}
    >
      <div
        data-chat-composer-overlay="true"
        style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}
      >
        <div data-slot="composer-banner-attachment">
          <ComposerPendingUserInputPanel
            pendingUserInputs={[
              {
                requestId: RuntimeRequestId.make("question-layout"),
                createdAt: "2026-11-30T00:00:00.000Z",
                dismissible: false,
                responseCapability: "live",
                questions: [
                  {
                    id: "question-0",
                    header: "Choose a rollout plan",
                    question: "How should we ship this change?",
                    options: Array.from({ length: optionCount }, (_, index) => ({
                      label: `Option ${index + 1} title that is reasonably long`,
                      description: `One-line description for option ${index + 1}`,
                    })),
                    multiSelect: false,
                  },
                ],
              },
            ]}
            cwd={undefined}
            threadRef={{
              environmentId: EnvironmentId.make("env"),
              threadId: ThreadId.make("thread"),
            }}
            respondingRequestIds={[]}
            answers={{}}
            questionIndex={0}
            onToggleOption={() => {}}
            onAdvance={() => {}}
            onDismiss={() => {}}
          />
        </div>
        <div
          data-chat-composer-surface="true"
          data-testid="composer-row"
          style={{ background: "white", padding: 12 }}
        >
          <p>Type your own answer, or leave this blank to use the selected option</p>
          <button type="button">Next</button>
        </div>
      </div>
    </div>
  );
}

it("keeps the question title and composer visible and scrolls a long options list in a short pane", async () => {
  await using screen = await render(<ConstrainedQuestionPane paneHeight={280} optionCount={12} />);
  const pane = screen.getByTestId("clip-pane").element();
  const title = screen.getByText("Choose a rollout plan", { exact: true }).element();
  const composer = screen.getByTestId("composer-row").element();
  const first = screen.getByRole("button", { name: /Option 1 title/ }).element();
  const last = screen.getByRole("button", { name: /Option 12 title/ }).element();
  const scroll = pane.querySelector<HTMLElement>("[data-pending-user-input-scroll]");

  expect(pane.getBoundingClientRect().height).toBeCloseTo(280, 0);
  await expect.poll(() => fullyVisible(title, pane)).toBe(true);
  await expect.poll(() => fullyVisible(composer, pane)).toBe(true);
  expect(scroll).not.toBeNull();
  await expect.poll(() => (scroll?.scrollHeight ?? 0) > (scroll?.clientHeight ?? 0) + 1).toBe(true);
  expect(verticallyInView(first, scroll!)).toBe(true);
  expect(verticallyInView(last, scroll!)).toBe(false);

  await expect
    .poll(() => {
      scroll!.scrollTop = Math.max(0, scroll!.scrollHeight - scroll!.clientHeight);
      return verticallyInView(last, scroll!);
    })
    .toBe(true);
  expect(fullyVisible(title, pane)).toBe(true);
  expect(fullyVisible(composer, pane)).toBe(true);
});
