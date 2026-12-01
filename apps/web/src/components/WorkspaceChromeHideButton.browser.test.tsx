import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import "~/index.css";

import { render } from "../../test/render";
import { removeLocalStorageItem, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { WORKSPACE_CHROME_HIDDEN_STORAGE_KEY } from "../workspaceChromeHidden";
import { WorkspaceChromeRevealLayer } from "./WorkspaceChromeHideButton";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

function chromePreference(hidden: boolean) {
  if (hidden) {
    writeLocalStorageValue(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, true, false, Schema.Boolean);
  } else {
    try {
      removeLocalStorageItem(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in some test environments.
    }
  }
  return {
    [Symbol.dispose]() {
      try {
        removeLocalStorageItem(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY);
      } catch {
        // Ignore cleanup failures so they don't mask the test result.
      }
    },
  };
}

function WorkspaceChromeFixture({ title }: { readonly title: string }) {
  return (
    <>
      <WorkspacePageHeader>
        <h1>{title}</h1>
      </WorkspacePageHeader>
      <WorkspaceChromeRevealLayer />
    </>
  );
}

it("hides the toolbar and leaves a glass eye that brings it back", async () => {
  using _pref = chromePreference(false);
  await using screen = await render(<WorkspaceChromeFixture title="Mission Control" />);

  const header = screen.getByRole("banner");
  await expect.element(header).toHaveTextContent("Mission Control");
  await expect.element(screen.getByRole("button", { name: "Hide toolbar" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Show toolbar" }))
    .not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Hide toolbar" }).click();

  await expect.element(header).not.toBeInTheDocument();
  const reveal = screen.getByRole("button", { name: "Show toolbar" });
  await expect.element(reveal).toBeVisible();
  await expect.element(reveal).toHaveClass("chrome-glass-button");
  expect(screen.container.querySelector("[data-workspace-chrome-reveal]")).not.toBeNull();

  await reveal.click();

  await expect.element(screen.getByRole("banner")).toHaveTextContent("Mission Control");
  await expect.element(screen.getByRole("button", { name: "Hide toolbar" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Show toolbar" }))
    .not.toBeInTheDocument();
});

it("shares one persisted hidden state across workspace views", async () => {
  using _pref = chromePreference(false);
  await using screen = await render(
    <>
      <WorkspacePageHeader>
        <h1>Pull requests</h1>
      </WorkspacePageHeader>
      <WorkspacePageHeader>
        <h1>Agent Swarm</h1>
      </WorkspacePageHeader>
      <WorkspaceChromeRevealLayer />
    </>,
  );

  await expect.element(screen.getByRole("heading", { name: "Pull requests" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Agent Swarm" })).toBeVisible();

  await screen.getByRole("button", { name: "Hide toolbar" }).nth(0).click();

  await expect
    .element(screen.getByRole("heading", { name: "Pull requests" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("heading", { name: "Agent Swarm" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Show toolbar" })).toBeVisible();
});

it("starts hidden when the shared preference was already saved", async () => {
  using _pref = chromePreference(true);
  await using screen = await render(<WorkspaceChromeFixture title="Automations" />);

  await expect.element(screen.getByRole("banner")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Show toolbar" })).toBeVisible();
});
