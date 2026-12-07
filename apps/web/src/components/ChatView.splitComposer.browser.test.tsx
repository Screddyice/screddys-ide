import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getThemeSnapshot, setAppearanceMode } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import { THEME_APPEARANCE_MODE_STORAGE_KEY } from "~/themePalette";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Split pane assignments persist in localStorage; each test starts from an unsplit workspace.
const SPLIT_WORKSPACE_KEY = "screddy:split-workspace:v1";
function isolateSplitWorkspace(): Disposable {
  const saved = localStorage.getItem(SPLIT_WORKSPACE_KEY);
  localStorage.removeItem(SPLIT_WORKSPACE_KEY);
  return {
    [Symbol.dispose]: () => {
      if (saved === null) localStorage.removeItem(SPLIT_WORKSPACE_KEY);
      else localStorage.setItem(SPLIT_WORKSPACE_KEY, saved);
    },
  };
}

// Every test loads the same threads, so the client's cached thread list never shrinks between tests.
const THREAD_NAMES = ["Build", "Review", "Design", "Release"];

// Opening a split snapshots the chat on the main thread and holds input until that finishes.
function skipSplitViewTransition(): Disposable {
  const media = window.matchMedia.bind(window);
  const reduced = {
    matches: true,
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  } as MediaQueryList;
  window.matchMedia = ((query: string) =>
    query === "(prefers-reduced-motion: reduce)"
      ? reduced
      : media(query)) as typeof window.matchMedia;
  return {
    [Symbol.dispose]: () => {
      window.matchMedia = media;
    },
  };
}

const overlay = (editor: Element) => editor.closest<HTMLElement>("[data-chat-composer-overlay]")!;
const height = (element: Element) => element.getBoundingClientRect().height;

async function mountSplitApp(threadNames: readonly string[]) {
  await using stack = new AsyncDisposableStack();
  stack.use(isolateSplitWorkspace());
  const { appearanceMode } = getThemeSnapshot();
  stack.defer(() => {
    setAppearanceMode(appearanceMode);
  });
  setAppearanceMode("light");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  await page.viewport(1512, 980);
  // One exchange leaves the draft hero. Longer transcripts keep layout on the click path.
  const threads = threadNames.map((name) => threadWithHistory(name, 1));
  stack.use(installFakeEnvironment(threads, { acceptCommands: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const primaryEditor = page.getByRole("textbox", { name: `Message Thread ${threadNames[0]}` });
  await expect.element(primaryEditor).toBeVisible();
  return { threads, primaryEditor, cleanup: stack.move() };
}

// Split from one scenario that sat near the 15s budget on CI runners.
// Opposite corners of the 2x2 grid cover both rows and columns without opening every pane.
it("uses a shorter composer in the corner panes of a four-pane split", async () => {
  using _motion = skipSplitViewTransition();
  const app = await mountSplitApp(THREAD_NAMES);
  await using _cleanup = app.cleanup;
  const singlePaneHeight = height(overlay(app.primaryEditor.element()));

  await page.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "4 panes" }).click();
  const corner = page.getByRole("region", { name: "Pane 4", exact: true });
  await corner.getByRole("button", { name: /Choose a thread/ }).click();
  const cornerThread = app.threads[3]!;
  await corner.getByRole("button", { name: cornerThread.title, exact: true }).click();
  await expect
    .element(corner.getByRole("textbox", { name: `Message ${cornerThread.title}` }))
    .toBeVisible();

  for (const thread of [app.threads[0]!, cornerThread]) {
    const editor = page.getByRole("textbox", { name: `Message ${thread.title}` }).element();
    const composer = overlay(editor);
    expect(height(composer)).toBeLessThan(singlePaneHeight - 24);
    const footer = composer.querySelector("[data-chat-composer-footer]")!;
    expect(footer.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      editor.getBoundingClientRect().bottom - 1,
    );
  }
});

it("expands a split composer for multiline drafts and keeps the draft in a single pane", async () => {
  const app = await mountSplitApp(THREAD_NAMES);
  await using _cleanup = app.cleanup;
  const { primaryEditor } = app;
  await page.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "2 panes" }).click();
  // Measure only once the split layout is on screen, not the single-pane height before it.
  await expect.element(page.getByRole("region", { name: "Pane 2", exact: true })).toBeVisible();

  const compactHeight = height(overlay(primaryEditor.element()));
  await primaryEditor.click();
  await userEvent.keyboard(
    "First line{Shift>}{Enter}{/Shift}Second line{Shift>}{Enter}{/Shift}Third line",
  );
  expect(primaryEditor.element().textContent).toMatch(
    /First line[\s\S]*Second line[\s\S]*Third line/,
  );
  await vi.waitFor(() =>
    expect(height(overlay(primaryEditor.element()))).toBeGreaterThan(compactHeight + 20),
  );

  await page.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "Single pane" }).click();
  await expect.element(page.getByRole("button", { name: "Split screen" })).toBeVisible();
  expect(primaryEditor.element().textContent).toMatch(
    /First line[\s\S]*Second line[\s\S]*Third line/,
  );
});

it("moves the theme switch into the split workspace and back, saving the choice", async () => {
  const app = await mountSplitApp(THREAD_NAMES);
  await using _cleanup = app.cleanup;
  const sidebarFooter = page.elementLocator(
    document.querySelector('[data-slot="sidebar-footer"]')!,
  );
  const workspace = page.elementLocator(document.querySelector('[data-slot="sidebar-inset"]')!);
  const sidebarDarkMode = sidebarFooter.getByRole("button", { name: "Switch to dark mode" });
  expect(sidebarDarkMode.elements()).toHaveLength(1);

  await page.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "2 panes" }).click();
  await sidebarDarkMode.click();
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect(localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY)).toBe("dark");
  await expect
    .element(workspace.getByRole("button", { name: "Switch to light mode" }))
    .toBeVisible();

  await page.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "Single pane" }).click();
  await workspace.getByRole("button", { name: "Switch to light mode" }).click();
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  expect(localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY)).toBe("light");
  await expect.element(sidebarDarkMode).toBeVisible();
});

it("hides and restores the workspace toolbar without disturbing split chats or their drafts", async () => {
  using _splitWorkspace = isolateSplitWorkspace();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1512, 980);
  const threads = ["Build", "Review", "Design", "Release"].map((name) =>
    threadWithHistory(name, 1),
  );
  using _environment = installFakeEnvironment(threads, { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByRole("textbox", { name: "Message Thread Build" })).toBeVisible();
  await page.getByRole("button", { name: "Split screen" }).click();
  await page.getByRole("menuitemradio", { name: "2 panes" }).click();
  const primary = page.getByRole("button", { name: "Choose a thread for pane 1" });
  await expect.element(primary).toBeVisible();
  const secondary = page.getByRole("button", { name: "Choose a thread for pane 2" });
  const review = page.getByRole("region", { name: "Pane 2", exact: true });
  await secondary.click();
  await review.getByRole("button", { name: "Thread Review", exact: true }).click();
  const draft = review.getByRole("textbox", { name: "Message Thread Review" });
  await draft.click();
  await userEvent.keyboard("Keep this draft");

  await primary.click();
  const picker = page.getByRole("group", { name: "Threads for pane 1" });
  await expect.element(picker).toBeVisible();
  await expect
    .element(picker.getByRole("button", { name: "Thread Review", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Hide toolbar" }).click();
  await expect.element(picker).not.toBeInTheDocument();
  await expect.element(primary).not.toBeInTheDocument();
  await expect.element(secondary).not.toBeInTheDocument();
  await expect.element(page.getByRole("textbox", { name: "Message Thread Build" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Show toolbar" })).toBeVisible();

  await page.getByRole("button", { name: "Show toolbar" }).click();
  await expect.element(primary).toHaveTextContent("Thread Build");
  await primary.click();
  await picker.getByRole("button", { name: "Thread Design", exact: true }).click();
  await expect.element(primary).toHaveTextContent("Thread Design");
  await expect.element(page.getByRole("textbox", { name: "Message Thread Design" })).toBeVisible();
  await expect.element(draft).toHaveTextContent("Keep this draft");
});
