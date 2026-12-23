import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { use } from "react";
import * as Option from "effect/Option";
import "~/index.css";

import { act, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import {
  type DesktopSplitWorkspaceRoute,
  readDesktopSplitWorkspace,
  saveDesktopSplitWorkspace,
} from "../../desktopSplitWorkspace";
import { makeThreadFixture } from "../../test-fixtures";
import { WorkspaceTitlebarControls } from "./PanelLayoutControls";
import { PrimarySplitPaneMoveContext, SplitPaneMoveHandle } from "./SplitPaneMoveHandle";
import { SplitThreadWorkspace } from "./SplitThreadWorkspace";
import { tryOpenThreadInSplitWorkspace } from "./splitWorkspaceOpen";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
} from "./threadContextDrag";

const fixtures = vi.hoisted(() => ({
  titles: ["Build", "Review", "Design", "Release"],
  workingTitles: new Set<string>(),
  settledTitles: new Set<string>(),
}));
const projectRef = {
  environmentId: EnvironmentId.make("environment-test"),
  projectId: ProjectId.make("project-test"),
};
const draftId = DraftId.make("split-pane-test-draft");
const newThreadId = ThreadId.make("split-pane-test-thread");

vi.mock("../../state/entities", () => ({
  readThreadShell: ({ threadId }: ScopedThreadRef) =>
    fixtures.titles.includes(threadId)
      ? makeThreadFixture({ id: threadId, title: threadId })
      : null,
  useVisibleThreadShells: () =>
    fixtures.titles.map((title) =>
      makeThreadFixture({
        id: ThreadId.make(title),
        title,
        ...(fixtures.settledTitles.has(title) ? { settledOverride: "settled" as const } : {}),
        ...(fixtures.workingTitles.has(title)
          ? {
              runtime: {
                status: "running" as const,
                activeRunId: null,
                activityStartedAt: "2026-01-01T00:00:00.000Z",
                providerInstanceId: ProviderInstanceId.make("codex"),
                providerName: "Codex",
                lastError: null,
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            }
          : {}),
      }),
    ),
  useQuietThreadShell: () => null,
  useAnyEnvironmentHiding: () => false,
  useHiddenThreadKeys: () => new Set(),
  useProjects: () => [
    {
      id: projectRef.projectId,
      environmentId: projectRef.environmentId,
      title: "Workspace",
      workspaceRoot: "/Users/test/workspace",
    },
  ],
}));
vi.mock("../../state/shell", () => ({
  useEnvironmentShellStatus: () => "live",
}));
vi.mock("../../state/threads", () => ({
  useEnvironmentThread: () => ({ data: Option.none(), status: "empty" }),
  useOpenThreadFamily: () => undefined,
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: [{ environmentId: projectRef.environmentId, connection: { phase: "connected" } }],
  }),
}));
vi.mock("../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/session")>()),
  useEnvironmentsWithScope: () => new Set([projectRef.environmentId]),
}));
vi.mock("../../hooks/useEnsureProjectFolder", () => ({
  useEnsureProjectFolder: () => async () => projectRef.projectId,
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => {
    useComposerDraftStore
      .getState()
      .createIndependentDraft("project-test", projectRef, draftId, newThreadId, {});
    return { draftId, threadId: newThreadId };
  },
}));

vi.mock("../ChatView", () => ({
  default: ({ threadId, routeKind }: { threadId: string; routeKind: string }) => (
    <textarea aria-label={`Message ${threadId}`} data-route-kind={routeKind} />
  ),
}));

vi.mock("./AppearanceToggleButton", () => ({
  AppearanceToggleButton: () => null,
}));

it("selects four distinct threads and retains the remaining panes when one closes", async () => {
  await using screen = await render(<SplitThreadWorkspace standalone initialPaneCount={2} />);
  await screen.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "4 panes" }).click();

  await screen.getByRole("button", { name: "Choose a thread for pane 1" }).click();
  await expect.element(screen.getByRole("group", { name: "Threads for pane 1" })).toBeVisible();
  await screen.getByRole("button", { name: "Choose a thread for pane 2" }).click();
  await expect.element(screen.getByRole("group", { name: "Threads for pane 2" })).toBeVisible();
  await expect
    .element(screen.getByRole("group", { name: "Threads for pane 1" }))
    .not.toBeInTheDocument();

  for (const [index, title] of fixtures.titles.entries()) {
    const pane = screen.getByRole("region", { name: `Pane ${index + 1}`, exact: true });
    await pane.getByRole("button", { name: /Choose a thread/ }).click();
    if (index > 0) {
      await expect
        .element(pane.getByRole("button", { name: "Build", exact: true }))
        .not.toBeInTheDocument();
    }
    await pane.getByRole("textbox", { name: "Search threads" }).fill(title);
    await pane.getByRole("button", { name: title, exact: true }).click();
    await expect.element(pane.getByRole("textbox", { name: `Message ${title}` })).toBeVisible();
  }

  await expect.element(screen.getByRole("textbox", { name: /^Message / })).toHaveLength(4);
  await screen.getByRole("button", { name: "Close pane 2" }).click();
  await expect.element(screen.getByRole("textbox", { name: /^Message / })).toHaveLength(3);
  await expect.element(screen.getByRole("textbox", { name: "Message Release" })).toBeVisible();
});

it("groups working, active and settled threads and still filters and activates them", async () => {
  fixtures.workingTitles.add("Build");
  fixtures.settledTitles.add("Review");
  try {
    await using screen = await render(<SplitThreadWorkspace standalone initialPaneCount={2} />);
    const pane = screen.getByRole("region", { name: "Pane 1", exact: true });
    await pane.getByRole("button", { name: /Choose a thread/ }).click();

    const workingHeading = pane.getByRole("heading", { name: /^Working/ }).element();
    const activeHeading = pane.getByRole("heading", { name: /^Active/ }).element();
    const settledHeading = pane.getByRole("heading", { name: /^Settled/ }).element();
    const design = pane.getByRole("button", { name: "Design", exact: true }).element();
    const build = pane.getByRole("button", { name: /^Build/ }).element();
    const review = pane.getByRole("button", { name: "Review", exact: true }).element();
    const follows = (earlier: Node, later: Node) =>
      (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(workingHeading, build)).toBe(true);
    expect(follows(build, activeHeading)).toBe(true);
    expect(follows(activeHeading, design)).toBe(true);
    expect(follows(design, settledHeading)).toBe(true);
    expect(follows(settledHeading, review)).toBe(true);
    expect(build.querySelector("[data-thread-working]")).not.toBeNull();
    expect(build.textContent).toContain("Working");
    expect(review.querySelector("[data-thread-working]")).toBeNull();

    const search = pane.getByRole("textbox", { name: "Search threads" });
    await search.fill("Rev");
    await expect.element(pane.getByRole("heading", { name: /^Working/ })).not.toBeInTheDocument();
    await expect.element(pane.getByRole("button", { name: "Review", exact: true })).toBeVisible();
    await search.fill("Bui");
    await expect.element(pane.getByRole("heading", { name: /^Settled/ })).not.toBeInTheDocument();
    await expect.element(pane.getByRole("button", { name: /^Build/ })).toBeVisible();
    await search.fill("zzz");
    await expect.element(pane.getByText("No matching threads")).toBeVisible();
    await search.fill("");

    pane.getByRole("button", { name: "Review", exact: true }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(pane.getByRole("textbox", { name: "Message Review" })).toBeVisible();
  } finally {
    fixtures.workingTitles.delete("Build");
    fixtures.settledTitles.delete("Review");
  }
});

it("starts and promotes a new thread inside the selected pane", async () => {
  await using screen = await render(<SplitThreadWorkspace standalone initialPaneCount={2} />);
  const first = screen.getByRole("region", { name: "Pane 1", exact: true });
  const second = screen.getByRole("region", { name: "Pane 2", exact: true });
  await first.getByRole("button", { name: /Choose a thread/ }).click();
  await first.getByRole("button", { name: "Build", exact: true }).click();
  await second.getByRole("button", { name: /Choose a thread/ }).click();
  await second.getByRole("button", { name: "New thread", exact: true }).click();
  await second.getByRole("button", { name: "Workspace", exact: true }).click();
  const composer = second.getByRole("textbox", { name: `Message ${newThreadId}` });
  await expect.element(composer).toHaveAttribute("data-route-kind", "draft");

  const node = composer.element();
  await act(() => {
    const store = useComposerDraftStore.getState();
    store.markDraftThreadPromoting(draftId, {
      environmentId: projectRef.environmentId,
      threadId: newThreadId,
    });
    store.finalizePromotedDraftThread(draftId);
  });
  await expect.element(composer).toHaveAttribute("data-route-kind", "server");
  expect(composer.element()).toBe(node);
  await expect.element(first.getByRole("textbox", { name: "Message Build" })).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/");
});

function PrimaryChatForMoveTest() {
  const move = use(PrimarySplitPaneMoveContext);
  return (
    <>
      {move && <SplitPaneMoveHandle move={move} title="Build" />}
      <textarea aria-label="Message Build" />
    </>
  );
}

it("restores ordered panes and independent draft IDs and clears the layout when closed", async () => {
  const prior = readDesktopSplitWorkspace();
  using _restoreStorage = { [Symbol.dispose]: () => saveDesktopSplitWorkspace(prior) };
  const build = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Build") };
  const review = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Review") };
  const route = { kind: "server", threadRef: build } satisfies DesktopSplitWorkspaceRoute;
  const restoredDraftId = DraftId.make("restored-split-pane-draft");
  const restoredDraftThreadId = ThreadId.make("restored-split-pane-thread");
  useComposerDraftStore
    .getState()
    .createIndependentDraft("project-test", projectRef, restoredDraftId, restoredDraftThreadId, {});
  saveDesktopSplitWorkspace({
    route,
    panes: [
      { kind: "thread", threadRef: review },
      { kind: "primary" },
      { kind: "blank" },
      { kind: "draft", draftId: restoredDraftId },
    ],
  });
  await using screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace currentThread={build} persistenceRoute={route}>
        <PrimaryChatForMoveTest />
      </SplitThreadWorkspace>
    </div>,
  );
  await expect
    .element(
      screen
        .getByRole("region", { name: "Pane 1" })
        .getByRole("textbox", { name: "Message Review" }),
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Move pane 2", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("region", { name: "Pane 3" }).getByText("Drag a thread here"))
    .toBeVisible();
  await expect
    .element(
      screen
        .getByRole("region", { name: "Pane 4" })
        .getByRole("textbox", { name: `Message ${restoredDraftThreadId}` }),
    )
    .toHaveAttribute("data-route-kind", "draft");
  await screen.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "Single pane" }).click();
  await expect.poll(readDesktopSplitWorkspace).toBeNull();
  await expect.element(screen.getByRole("textbox", { name: "Message Build" })).toBeVisible();
});

it("moves mounted chats and their drafts through occupied and blank panes", async () => {
  const build = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Build") };
  await using screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace currentThread={build} initialPaneCount={3}>
        <PrimaryChatForMoveTest />
      </SplitThreadWorkspace>
    </div>,
  );
  await screen.getByRole("button", { name: "Choose a thread for pane 2" }).click();
  await screen.getByRole("button", { name: "Review", exact: true }).click();
  const primary = screen.getByRole("textbox", { name: "Message Build" });
  const review = screen.getByRole("textbox", { name: "Message Review" });
  await primary.fill("Primary draft");
  await review.fill("Review draft");
  const primaryNode = primary.element();
  const reviewNode = review.element();

  const reviewGrip = screen.getByRole("button", { name: "Move pane 2", exact: true });
  await reviewGrip.click();
  await page.getByRole("button", { name: "Swap with pane 1" }).click();
  const pane1 = screen.getByRole("region", { name: "Pane 1", exact: true });
  await expect.element(pane1.getByRole("textbox", { name: "Message Review" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Move pane 2", exact: true }))
    .toBeVisible();
  expect(primary.element()).toBe(primaryNode);
  expect(review.element()).toBe(reviewNode);

  await screen.getByRole("button", { name: "Move pane 1", exact: true }).click();
  await page.getByRole("button", { name: "Move to pane 3" }).click();
  const pane3 = screen.getByRole("region", { name: "Pane 3", exact: true });
  await expect.element(pane3.getByRole("textbox", { name: "Message Review" })).toBeVisible();
  await expect.element(pane1.getByText("Drag a thread here")).toBeVisible();
  expect(review.element()).toBe(reviewNode);
  await expect.element(review).toHaveValue("Review draft");
  await expect.element(primary).toHaveValue("Primary draft");
  expect(screen.router?.state.location.pathname).toBe("/");

  await screen.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "Single pane" }).click();
  await expect.element(pane3).not.toBeInTheDocument();
  expect(primary.element()).toBe(primaryNode);
});

it("merges split workspace controls into the first pane header row", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(900, 600);
  await using screen = await render(
    <div className="relative flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace standalone initialPaneCount={2} />
    </div>,
  );
  const layout = document.querySelector("[data-split-layout-active]");
  const header = document.querySelector("[data-split-pane-header]");
  const split = screen.getByRole("button", { name: "Split screen" }).element();
  expect(layout).not.toBeNull();
  expect(header).not.toBeNull();
  expect(header!.getBoundingClientRect().top).toBe(layout!.getBoundingClientRect().top);
  expect(split.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    header!.getBoundingClientRect().top - 1,
  );
  expect(split.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    header!.getBoundingClientRect().bottom + 1,
  );
  expect(split.closest("[data-split-workspace-controls]")).not.toBeNull();
});

it("keeps split thread controls clear of the window toolbar at narrow and wide widths", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(400, 360);
  await using screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace initialPaneCount={2}>
        <WorkspaceTitlebarControls
          showMaximizeControl={false}
          rightPanelOpen={false}
          animationsActive={false}
          maximized={false}
          onToggleMaximized={() => {}}
        >
          <button type="button" className="w-28">
            Window panel control
          </button>
        </WorkspaceTitlebarControls>
        <div aria-label="Primary chat">Primary chat</div>
      </SplitThreadWorkspace>
    </div>,
  );
  const control = screen.getByRole("button", { name: "Window panel control" });
  const pane = screen.getByRole("region", { name: "Pane 2" });
  const chooser = pane.getByRole("button", { name: "Choose a thread for pane 2" });
  const close = pane.getByRole("button", { name: "Close pane 2" });
  const bounds = () => ({
    toolbar: control.element().getBoundingClientRect(),
    chooser: chooser.element().getBoundingClientRect(),
    close: close.element().getBoundingClientRect(),
  });

  expect(bounds().chooser.top).toBeGreaterThanOrEqual(bounds().toolbar.bottom);
  expect(bounds().close.right).toBeLessThanOrEqual(window.innerWidth);
  await chooser.click();
  await pane.getByRole("textbox", { name: "Search threads" }).fill("Review");
  await pane.getByRole("button", { name: "Review", exact: true }).click();
  await expect.element(pane.getByRole("textbox", { name: "Message Review" })).toBeVisible();

  await page.viewport(900, 600);
  await expect.poll(() => bounds().chooser.left).toBeGreaterThan(400);
  const wide = bounds();
  const overlaps = (a: DOMRect, b: DOMRect) =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  expect(overlaps(wide.chooser, wide.toolbar)).toBe(false);
  expect(overlaps(wide.close, wide.toolbar)).toBe(false);
  expect(wide.close.right).toBeLessThanOrEqual(wide.toolbar.left);
  expect(wide.chooser.right).toBeLessThan(wide.close.left);
  await close.click();
  await expect.element(pane).not.toBeInTheDocument();
});

it("resizes shared columns and rows and keeps the same pane elements", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1000, 720);
  await using screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace standalone initialPaneCount={3} />
    </div>,
  );
  const pane = (number: number) =>
    screen.getByRole("region", { name: `Pane ${number}`, exact: true }).element();
  const top = pane(1);
  const left = pane(2);
  const right = pane(3);
  const widths = screen.getByRole("separator", { name: "Resize pane widths" });
  const rows = screen.getByRole("separator", { name: "Resize pane rows 1 and 2" });
  const bounds = (element: Element) => element.getBoundingClientRect();
  function drag(handle: Element, target: Element, dx: number, dy: number) {
    const rect = bounds(handle);
    const targetRect = bounds(target);
    const sourcePosition = { x: rect.width / 4, y: rect.height / 2 };
    return userEvent.dragAndDrop(handle, target, {
      sourcePosition,
      targetPosition: {
        x: rect.x + sourcePosition.x + dx - targetRect.x,
        y: rect.y + sourcePosition.y + dy - targetRect.y,
      },
    });
  }

  const initialLeft = bounds(left).width;
  const initialTop = bounds(top).height;
  expect(bounds(widths.element()).x).toBeCloseTo(bounds(left).right - 4, 0);
  expect(bounds(widths.element()).top).toBe(bounds(left).top);
  expect(bounds(rows.element()).y).toBeCloseTo(bounds(top).bottom - 4, 0);
  await drag(widths.element(), right, 80, 0);
  expect(bounds(left).width).toBeCloseTo(initialLeft + 80, 0);
  expect(bounds(top).height).toBe(initialTop);
  await drag(rows.element(), top, 0, -64);
  expect(bounds(top).height).toBeCloseTo(initialTop - 64, 0);
  expect(bounds(left).width).toBeCloseTo(initialLeft + 80, 0);
  await drag(rows.element(), left, 0, 64);
  expect(bounds(top).height).toBeCloseTo(initialTop, 0);
  await drag(widths.element(), left, -80, 0);
  expect(bounds(left).width).toBeCloseTo(initialLeft, 0);
  await drag(widths.element(), right, bounds(right).width - 10, 0);
  expect(bounds(right).width).toBeGreaterThanOrEqual(215);

  await page.viewport(400, 740);
  await expect.element(widths).not.toBeInTheDocument();
  await expect.element(rows).toBeVisible();
  const stackedInitial = bounds(top).height;
  await drag(rows.element(), left, 0, 46);
  expect(bounds(top).height).toBeCloseTo(stackedInitial + 46, 0);
  expect(pane(2)).toBe(left);
  expect(pane(3)).toBe(right);
});

it.each([
  { axis: "x", handleName: "Resize pane widths", dimension: "width" },
  { axis: "y", handleName: "Resize pane rows 1 and 2", dimension: "height" },
] as const)(
  "regrabs the $axis divider after a release over another pane",
  async ({ axis, handleName, dimension }) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _restoreViewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1000, 720);
    await using screen = await render(
      <div className="flex h-dvh min-w-0 flex-col">
        <SplitThreadWorkspace standalone initialPaneCount={4} />
      </div>,
    );
    const first = screen.getByRole("region", { name: "Pane 1", exact: true }).element();
    const next = screen
      .getByRole("region", { name: axis === "x" ? "Pane 2" : "Pane 3", exact: true })
      .element();
    const handle = screen.getByRole("separator", { name: handleName }).element();
    // The macOS input trace delivered move and release outside the divider
    // without activating the pointer capture requested during pointerdown.
    using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});
    const initial = first.getBoundingClientRect()[dimension];

    async function drag(delta: number, destination: Element) {
      const rect = handle.getBoundingClientRect();
      const clientX = rect.x + rect.width / 2;
      const clientY = rect.y + rect.height / 2;
      const pointer = { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1 };
      await act(() => {
        handle.dispatchEvent(
          new PointerEvent("pointerdown", { ...pointer, buttons: 1, clientX, clientY }),
        );
        const released = {
          ...pointer,
          clientX: clientX + (axis === "x" ? delta : 0),
          clientY: clientY + (axis === "y" ? delta : 0),
        };
        destination.dispatchEvent(new PointerEvent("pointermove", released));
        destination.dispatchEvent(new PointerEvent("pointerup", released));
      });
    }

    await drag(72, next);
    expect(first.getBoundingClientRect()[dimension]).toBeCloseTo(initial + 72, 0);
    await drag(-72, first);
    expect(first.getBoundingClientRect()[dimension]).toBeCloseTo(initial, 0);
    await drag(48, next);
    expect(first.getBoundingClientRect()[dimension]).toBeCloseTo(initial + 48, 0);
  },
);

it("opens a dragged sidebar thread in the blank pane without replacing another thread", async () => {
  await using screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace standalone initialPaneCount={2} />
    </div>,
  );
  const first = screen.getByRole("region", { name: "Pane 1", exact: true });
  const second = screen.getByRole("region", { name: "Pane 2", exact: true });
  const pointIn = (pane: typeof first) => {
    const bounds = pane.element().getBoundingClientRect();
    return { x: bounds.left + 25, y: bounds.top + 65 };
  };
  const review = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Review") };
  const build = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Build") };

  await expect.element(second.getByText("Drag a thread here")).toBeVisible();
  const point = pointIn(second);
  moveThreadContextDrag(point, { title: "Review", count: 1 }, [review]);
  try {
    await expect.element(second).toHaveAttribute("data-thread-context-over", "true");
    await act(() => expect(dropThreadContext(point, [review])).toBe(true));
  } finally {
    endThreadContextDrag();
  }
  await expect.element(second.getByRole("textbox", { name: "Message Review" })).toBeVisible();
  await expect.element(second).not.toHaveAttribute("data-thread-context-drop");
  expect(dropThreadContext(point, [build])).toBe(false);

  await act(() => dropThreadContext(pointIn(first), [review]));
  await expect.element(first.getByText("Drag a thread here")).toBeVisible();
  await act(() => dropThreadContext(pointIn(first), [build]));
  await expect.element(first.getByRole("textbox", { name: "Message Build" })).toBeVisible();
  await expect.element(second.getByRole("textbox", { name: "Message Review" })).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/");
});

it.each(["left", "right"] as const)(
  "previews and opens a split from the %s edge while preserving the current chat",
  async (side) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _restoreViewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(900, 600);
    const build = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Build") };
    const review = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Review") };
    await using screen = await render(
      <div className="flex h-dvh min-w-0 flex-col">
        <SplitThreadWorkspace currentThread={build}>
          <textarea className="size-full" aria-label="Message Build" />
        </SplitThreadWorkspace>
      </div>,
    );
    const primary = screen.getByRole("textbox", { name: "Message Build" });
    await primary.fill("Draft in progress");
    const originalComposer = primary.element();
    const rect = originalComposer.getBoundingClientRect();
    const edge = { x: side === "left" ? rect.left + 12 : rect.right - 12, y: rect.top + 120 };
    const center = { x: rect.left + rect.width / 2, y: edge.y };
    const preview = () => screen.container.querySelector('[data-thread-context-over="true"]');
    try {
      moveThreadContextDrag(edge, { title: "Build", count: 1 }, [build]);
      expect(preview()).toBeNull();
      expect(dropThreadContext(center, [review])).toBe(false);
      moveThreadContextDrag(edge, { title: "Review", count: 1 }, [review]);
      expect(preview()?.getAttribute("data-thread-context-snap-edge")).toBe(side);
      moveThreadContextDrag(center, { title: "Review", count: 1 }, [review]);
      expect(preview()).toBeNull();
      moveThreadContextDrag(edge, { title: "Review", count: 1 }, [review]);
      await act(() => expect(dropThreadContext(edge, [review])).toBe(true));
    } finally {
      endThreadContextDrag();
    }

    const paneNumber = side === "left" ? 1 : 2;
    const pane = screen.getByRole("region", { name: `Pane ${paneNumber}`, exact: true });
    const chooser = pane.getByRole("button", { name: `Choose a thread for pane ${paneNumber}` });
    const close = pane.getByRole("button", { name: `Close pane ${paneNumber}` });
    await expect.element(pane.getByRole("textbox", { name: "Message Review" })).toBeVisible();
    expect(primary.element()).toBe(originalComposer);
    await expect.element(primary).toHaveValue("Draft in progress");
    const primaryX = primary.element().getBoundingClientRect().left;
    const paneX = pane.element().getBoundingClientRect().left;
    expect(paneX < primaryX).toBe(side === "left");
    expect(screen.router?.state.location.pathname).toBe("/");

    await page.viewport(400, 360);
    await expect.poll(() => pane.element().getBoundingClientRect().left).toBe(0);
    expect(chooser.element().getBoundingClientRect().right).toBeLessThan(
      close.element().getBoundingClientRect().left,
    );
    expect(close.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    await close.click();
    await expect.element(pane).not.toBeInTheDocument();
    expect(primary.element()).toBe(originalComposer);
  },
);

const splitThreadRef = (title: string): ScopedThreadRef => ({
  environmentId: projectRef.environmentId,
  threadId: ThreadId.make(title),
});

it("focuses an already open split pane without moving the first thread", async () => {
  await using screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace currentThread={splitThreadRef("Build")} initialPaneCount={2}>
        <textarea aria-label="Message Build" data-route-kind="server" />
      </SplitThreadWorkspace>
    </div>,
  );
  await screen.getByRole("button", { name: "Choose a thread for pane 2" }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();

  const first = screen.getByRole("textbox", { name: "Message Build" });
  const second = screen.getByRole("textbox", { name: "Message Review" });
  const firstNode = first.element();
  const firstLeft = firstNode.getBoundingClientRect().left;
  const secondLeft = second.element().getBoundingClientRect().left;

  await act(() => {
    expect(tryOpenThreadInSplitWorkspace(splitThreadRef("Review"))).toBe(true);
  });

  await expect.element(first).toBeVisible();
  await expect.element(second).toBeVisible();
  expect(first.element()).toBe(firstNode);
  expect(first.element().getBoundingClientRect().left).toBeCloseTo(firstLeft, 0);
  expect(second.element().getBoundingClientRect().left).toBeCloseTo(secondLeft, 0);
  expect(second.element().closest("[data-split-layout-pane]")).toHaveAttribute(
    "data-split-pane-focused",
    "true",
  );
  expect(first.element().closest("[data-split-layout-pane]")).not.toHaveAttribute(
    "data-split-pane-focused",
  );
});

it("opens a new thread in the other pane and leaves the first pane in place", async () => {
  await using screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace currentThread={splitThreadRef("Build")} initialPaneCount={2}>
        <textarea aria-label="Message Build" data-route-kind="server" />
      </SplitThreadWorkspace>
    </div>,
  );
  await screen.getByRole("button", { name: "Choose a thread for pane 2" }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();

  const firstNode = screen.getByRole("textbox", { name: "Message Build" }).element();
  const firstLeft = firstNode.getBoundingClientRect().left;

  await act(() => {
    expect(tryOpenThreadInSplitWorkspace(splitThreadRef("Design"))).toBe(true);
  });

  await expect.element(screen.getByRole("textbox", { name: "Message Design" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message Build" }).element()).toBe(firstNode);
  expect(firstNode.getBoundingClientRect().left).toBeCloseTo(firstLeft, 0);
  await expect
    .element(screen.getByRole("textbox", { name: "Message Review" }))
    .not.toBeInTheDocument();
  expect(
    screen
      .getByRole("textbox", { name: "Message Design" })
      .element()
      .closest("[data-split-layout-pane]"),
  ).toHaveAttribute("data-split-pane-focused", "true");
});

it("keeps both threads in place when the route changes to the already open pane", async () => {
  const workspace = (title: string) => (
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace currentThread={splitThreadRef(title)} initialPaneCount={2}>
        <textarea aria-label={`Message ${title}`} data-route-kind="server" />
      </SplitThreadWorkspace>
    </div>
  );
  await using screen = await render(workspace("Build"));
  await screen.getByRole("button", { name: "Choose a thread for pane 2" }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();

  const firstLeft = screen
    .getByRole("textbox", { name: "Message Build" })
    .element()
    .getBoundingClientRect().left;
  const secondLeft = screen
    .getByRole("textbox", { name: "Message Review" })
    .element()
    .getBoundingClientRect().left;

  await screen.rerender(workspace("Review"));

  const build = screen.getByRole("textbox", { name: "Message Build" });
  const review = screen.getByRole("textbox", { name: "Message Review" });
  await expect.element(build).toBeVisible();
  await expect.element(review).toBeVisible();
  expect(build.element().getBoundingClientRect().left).toBeCloseTo(firstLeft, 0);
  expect(review.element().getBoundingClientRect().left).toBeCloseTo(secondLeft, 0);
});

const orientationStorageKey = "screddy:split-orientation:v1";

async function withViewport(width: number, height: number) {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

function clearOrientation() {
  return { [Symbol.dispose]: () => window.localStorage.removeItem(orientationStorageKey) };
}

/** Presses a pane's move handle, drags it to a point in the viewport, and optionally releases. */
async function dragPaneHandle(handle: Element, to: { x: number; y: number }, release: boolean) {
  const rect = handle.getBoundingClientRect();
  const from = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const pointer = { bubbles: true, cancelable: true, isPrimary: true, pointerId: 7 };
  // Synthetic pointers are not active in the browser, so capture is requested but not granted.
  using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});
  await act(() => {
    handle.dispatchEvent(
      new PointerEvent("pointerdown", {
        ...pointer,
        button: 0,
        buttons: 1,
        clientX: from.x,
        clientY: from.y,
      }),
    );
    handle.dispatchEvent(
      new PointerEvent("pointermove", {
        ...pointer,
        buttons: 1,
        clientX: from.x + 12,
        clientY: from.y + 12,
      }),
    );
    handle.dispatchEvent(
      new PointerEvent("pointermove", { ...pointer, buttons: 1, clientX: to.x, clientY: to.y }),
    );
    if (release) {
      handle.dispatchEvent(
        new PointerEvent("pointerup", { ...pointer, buttons: 0, clientX: to.x, clientY: to.y }),
      );
    }
  });
}

// Slow CI machines draw the 260 ms pane animation over more than a second, the default poll limit.
const LAYOUT_TRANSITION_TIMEOUT_MS = 5_000;

/** Layout changes run inside a view transition whose overlay swallows hit testing until it ends. */
async function settleLayoutTransition() {
  await expect
    .poll(() => document.getAnimations().filter((a) => a.playState === "running").length, {
      timeout: LAYOUT_TRANSITION_TIMEOUT_MS,
    })
    .toBe(0);
  // The overlay can outlive the animations it reports, so also wait until hit testing reaches the page.
  await expect
    .poll(
      () => {
        const pane = document.querySelector<HTMLElement>("[data-split-layout-pane]");
        if (!pane) return true;
        const box = pane.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return hit !== null && pane.contains(hit);
      },
      { timeout: LAYOUT_TRANSITION_TIMEOUT_MS },
    )
    .toBe(true);
}

async function renderBuildAndReview() {
  const build = { environmentId: projectRef.environmentId, threadId: ThreadId.make("Build") };
  const screen = await render(
    <div className="flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace currentThread={build} initialPaneCount={2}>
        <PrimaryChatForMoveTest />
      </SplitThreadWorkspace>
    </div>,
  );
  await screen.getByRole("button", { name: "Choose a thread for pane 2" }).click();
  await screen.getByRole("button", { name: "Review", exact: true }).click();
  const pane = (title: string) =>
    screen
      .getByRole("textbox", { name: `Message ${title}` })
      .element()
      .closest<HTMLElement>("[data-split-layout-pane]")!;
  return { screen, pane, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

it("stacks two panes by dragging a pane to the top or bottom edge and back to side by side at the left or right edge", async () => {
  using _clear = clearOrientation();
  await using _viewport = await withViewport(1000, 720);
  await using view = await renderBuildAndReview();
  const { screen, pane } = view;
  const layout = document.querySelector<HTMLElement>("[data-split-layout-active]")!;
  const build = pane("Build");
  const review = pane("Review");
  const grip = screen.getByRole("button", { name: "Move pane 2", exact: true }).element();
  const rect = (element: Element) => element.getBoundingClientRect();

  expect(layout.dataset.splitOrientation).toBe("columns");
  expect(rect(review).left).toBeGreaterThan(rect(build).left);
  expect(rect(review).top).toBeCloseTo(rect(build).top, 0);

  // A middle drop still swaps the panes without changing the layout.
  await dragPaneHandle(
    grip,
    { x: rect(build).left + rect(build).width / 2, y: rect(build).top + rect(build).height / 2 },
    true,
  );
  await expect
    .poll(() => rect(review).left < rect(build).left, { timeout: LAYOUT_TRANSITION_TIMEOUT_MS })
    .toBe(true);
  await settleLayoutTransition();
  expect(layout.dataset.splitOrientation).toBe("columns");

  // Hovering the bottom edge highlights that drop zone only.
  const bottomPoint = {
    x: rect(build).left + rect(build).width / 2,
    y: rect(build).bottom - 24,
  };
  await dragPaneHandle(
    screen.getByRole("button", { name: "Move pane 1", exact: true }).element(),
    bottomPoint,
    false,
  );
  const active = document.querySelectorAll("[data-split-drop-active]");
  expect(active).toHaveLength(1);
  expect(active[0]).toHaveAttribute("data-split-drop-zone", "bottom");
  expect(active[0]!.closest("[data-split-layout-pane]")).toBe(build);
  await act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.querySelectorAll("[data-split-drop-active]")).toHaveLength(0);

  // Dropping on an edge stacks the panes: Review (pane 1) goes underneath Build.
  await dragPaneHandle(
    screen.getByRole("button", { name: "Move pane 1", exact: true }).element(),
    bottomPoint,
    true,
  );
  await expect
    .poll(() => layout.dataset.splitOrientation, { timeout: LAYOUT_TRANSITION_TIMEOUT_MS })
    .toBe("rows");
  await settleLayoutTransition();
  expect(window.localStorage.getItem(orientationStorageKey)).toBe('"rows"');
  expect(rect(review).top).toBeGreaterThanOrEqual(rect(build).bottom - 1);
  expect(rect(review).width).toBeCloseTo(rect(build).width, 0);
  expect(pane("Build")).toBe(build);
  expect(pane("Review")).toBe(review);

  // The divider resizes the stacked panes.
  const divider = screen.getByRole("separator", { name: "Resize pane rows 1 and 2" });
  await expect.element(divider).toBeVisible();
  expect(
    getComputedStyle(
      document.querySelector<HTMLElement>('[role="separator"][aria-label="Resize pane widths"]')!,
    ).display,
  ).toBe("none");
  const buildHeight = rect(build).height;
  {
    const handle = divider.element();
    using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});
    const box = rect(handle);
    const x = box.x + 40;
    const y = box.y + box.height / 2;
    const pointer = { bubbles: true, cancelable: true, isPrimary: true, pointerId: 3 };
    await act(() => {
      handle.dispatchEvent(
        new PointerEvent("pointerdown", {
          ...pointer,
          button: 0,
          buttons: 1,
          clientX: x,
          clientY: y,
        }),
      );
      handle.dispatchEvent(
        new PointerEvent("pointermove", { ...pointer, buttons: 1, clientX: x, clientY: y + 60 }),
      );
      handle.dispatchEvent(
        new PointerEvent("pointerup", { ...pointer, buttons: 0, clientX: x, clientY: y + 60 }),
      );
    });
  }
  expect(rect(build).height).toBeGreaterThan(buildHeight + 20);

  // Dropping on the top edge puts the dragged pane above the other one.
  await dragPaneHandle(
    screen.getByRole("button", { name: "Move pane 2", exact: true }).element(),
    { x: rect(build).left + rect(build).width / 2, y: rect(build).top + 24 },
    true,
  );
  await expect
    .poll(() => rect(review).top >= rect(build).bottom - 1, {
      timeout: LAYOUT_TRANSITION_TIMEOUT_MS,
    })
    .toBe(false);
  await settleLayoutTransition();
  expect(layout.dataset.splitOrientation).toBe("rows");
  expect(rect(review).bottom).toBeLessThanOrEqual(rect(build).top + 1);

  // A left or right edge drop returns to side by side.
  await dragPaneHandle(
    screen.getByRole("button", { name: "Move pane 1", exact: true }).element(),
    { x: rect(build).right - 24, y: rect(build).top + rect(build).height / 2 },
    true,
  );
  await expect
    .poll(() => layout.dataset.splitOrientation, { timeout: LAYOUT_TRANSITION_TIMEOUT_MS })
    .toBe("columns");
  expect(window.localStorage.getItem(orientationStorageKey)).toBe('"columns"');
  expect(rect(review).left).toBeGreaterThanOrEqual(rect(build).right - 1);
  expect(rect(review).top).toBeCloseTo(rect(build).top, 0);
  await expect.element(screen.getByRole("separator", { name: "Resize pane widths" })).toBeVisible();
});

it("restores the chosen layout after a restart and flips it from the move menu", async () => {
  using _clear = clearOrientation();
  await using _viewport = await withViewport(1000, 720);
  window.localStorage.setItem(orientationStorageKey, '"rows"');
  await using view = await renderBuildAndReview();
  const { screen, pane } = view;
  const layout = document.querySelector<HTMLElement>("[data-split-layout-active]")!;
  expect(layout.dataset.splitOrientation).toBe("rows");
  expect(pane("Review").getBoundingClientRect().top).toBeGreaterThanOrEqual(
    pane("Build").getBoundingClientRect().bottom - 1,
  );

  await screen.getByRole("button", { name: "Move pane 2", exact: true }).click();
  await page.getByRole("button", { name: "Place panes side by side" }).click();
  await expect.poll(() => layout.dataset.splitOrientation).toBe("columns");
  expect(window.localStorage.getItem(orientationStorageKey)).toBe('"columns"');
});

it("keeps pane order and focus for threads opened while panes are stacked", async () => {
  using _clear = clearOrientation();
  await using _viewport = await withViewport(1000, 720);
  window.localStorage.setItem(orientationStorageKey, '"rows"');
  await using view = await renderBuildAndReview();
  const { pane } = view;
  const build = pane("Build");
  const top = build.getBoundingClientRect().top;
  await act(() => {
    expect(tryOpenThreadInSplitWorkspace(splitThreadRef("Review"))).toBe(true);
  });
  expect(pane("Build")).toBe(build);
  expect(build.getBoundingClientRect().top).toBeCloseTo(top, 0);
  await act(() => {
    expect(tryOpenThreadInSplitWorkspace(splitThreadRef("Design"))).toBe(true);
  });
  await expect.poll(() => document.querySelector("[aria-label='Message Design']")).not.toBeNull();
  expect(pane("Build")).toBe(build);
  expect(build.getBoundingClientRect().top).toBeCloseTo(top, 0);
});

const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom && a.bottom > b.top;

it.each([
  { viewport: 1300, folded: false, splitVisible: true },
  { viewport: 900, folded: true, splitVisible: true },
  { viewport: 640, folded: true, splitVisible: false },
] as const)(
  "adapts the first pane header at a $viewport px window without overlaps",
  async ({ viewport, folded, splitVisible }) => {
    await using _viewport = await withViewport(viewport, 600);
    await using screen = await render(
      <div
        className="relative flex h-dvh min-w-0 flex-col"
        data-sidebar-state="collapsed"
        style={{ "--workspace-titlebar-content-left": "7rem" } as React.CSSProperties}
      >
        <div
          data-testid="sidebar-toggle"
          className="absolute top-2 left-[5rem] z-50 h-7 w-7"
          aria-hidden
        />
        <SplitThreadWorkspace standalone initialPaneCount={2} />
      </div>,
    );
    const pane = screen.getByRole("region", { name: "Pane 1", exact: true });
    const header = pane.element().querySelector<HTMLElement>("[data-split-pane-header]")!;
    const chooser = pane.getByRole("button", { name: "Choose a thread for pane 1" });
    const overflow = pane.getByRole("button", { name: "More pane actions", includeHidden: true });
    const hide = pane.getByRole("button", { name: "Hide toolbar", includeHidden: true });
    const split = pane.getByRole("button", { name: "Split screen", includeHidden: true });
    const sidebar = document.querySelector("[data-testid=sidebar-toggle]")!.getBoundingClientRect();
    const paneWidth = pane.element().getBoundingClientRect().width;
    expect(paneWidth < 30 * 16).toBe(folded);

    const shown = (locator: typeof chooser) => {
      const el = locator.element();
      return getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0;
    };
    expect(shown(overflow)).toBe(folded);
    expect(shown(hide)).toBe(!folded);
    expect(shown(split)).toBe(splitVisible);

    // Every visible control stays inside the header and clear of its neighbours.
    const headerBox = header.getBoundingClientRect();
    const visible = [chooser, overflow, hide, split]
      .filter(shown)
      .map((locator) => locator.element().getBoundingClientRect());
    for (const box of visible) {
      expect(box.left).toBeGreaterThanOrEqual(headerBox.left - 0.5);
      expect(box.right).toBeLessThanOrEqual(headerBox.right + 0.5);
    }
    for (const [index, box] of visible.entries()) {
      for (const other of visible.slice(index + 1)) expect(overlaps(box, other)).toBe(false);
    }
    // The title keeps real room, and the sidebar toggle never covers it.
    const title = chooser.element().getBoundingClientRect();
    expect(title.width).toBeGreaterThanOrEqual(48);
    expect(overlaps(title, sidebar)).toBe(false);
    if (splitVisible) {
      expect(overlaps(split.element().getBoundingClientRect(), sidebar)).toBe(false);
    }
  },
);

it("keeps the folded header controls clear of each other when two panes are stacked", async () => {
  using _clear = clearOrientation();
  await using _viewport = await withViewport(420, 700);
  window.localStorage.setItem(orientationStorageKey, '"rows"');
  await using screen = await render(
    <div className="relative flex h-dvh min-w-0 flex-col">
      <SplitThreadWorkspace standalone initialPaneCount={2} />
    </div>,
  );
  const first = screen.getByRole("region", { name: "Pane 1", exact: true });
  const second = screen.getByRole("region", { name: "Pane 2", exact: true });
  expect(second.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    first.element().getBoundingClientRect().bottom - 1,
  );
  for (const pane of [first, second]) {
    const header = pane.element().querySelector<HTMLElement>("[data-split-pane-header]")!;
    const chooser = pane.getByRole("button", { name: /Choose a thread for pane/ }).element();
    expect(chooser.getBoundingClientRect().width).toBeGreaterThanOrEqual(48);
    expect(chooser.getBoundingClientRect().right).toBeLessThanOrEqual(
      header.getBoundingClientRect().right + 0.5,
    );
  }
  await expect.element(first.getByRole("button", { name: "More pane actions" })).toBeVisible();
  await expect
    .element(second.getByRole("button", { name: "More pane actions" }))
    .not.toBeInTheDocument();
});
