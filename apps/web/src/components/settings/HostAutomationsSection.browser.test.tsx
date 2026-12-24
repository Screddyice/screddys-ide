import type { HostAutomation, HostAutomations } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render, stubGlobal } from "../../../test/render";
import { HostAutomationsSection, hostAutomationChatPrompt } from "./HostAutomationsSection";

const job = (
  fields: Pick<HostAutomation, "id" | "name" | "kind" | "state" | "schedule"> &
    Partial<HostAutomation>,
): HostAutomation => ({
  source: "launchd",
  scope: "user",
  command: "/bin/bash /opt/example/run.sh",
  path: "/opt/example/job.plist",
  ...fields,
});

const bridge = (
  getHostAutomations: () => Promise<HostAutomations>,
  extra: Record<string, unknown> = {},
) =>
  stubGlobal("desktopBridge", {
    getHostAutomations,
    ...extra,
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
  });

it("lists this Mac's jobs by kind, shows a failure and reads again on Refresh", async () => {
  const getHostAutomations = vi.fn(async (): Promise<HostAutomations> => ({
    available: true,
    checkedAt: "2026-11-27T05:00:00.000Z",
    items: [
      job({
        id: "a",
        name: "com.example.backup",
        kind: "scheduled",
        state: "idle",
        schedule: "Sundays at 03:00",
      }),
      job({
        id: "b",
        name: "Daily Email",
        source: "codex",
        command: null,
        path: "/opt/example/automation.toml",
        kind: "scheduled",
        state: "paused",
        schedule: "Daily at 08:00",
      }),
      job({
        id: "c",
        name: "com.example.server",
        kind: "background",
        state: "running",
        schedule: "Always running",
        detail: "PID 12",
      }),
      job({
        id: "d",
        name: "com.example.login",
        kind: "login",
        state: "failed",
        schedule: "At login",
        detail: "Last exit 78",
      }),
    ],
  }));
  using _bridge = bridge(getHostAutomations);
  await using screen = await render(<HostAutomationsSection />);

  await expect.element(screen.getByText("Scheduled · 2")).toBeVisible();
  await expect.element(screen.getByText("Always running · 1")).toBeVisible();
  await expect.element(screen.getByText("At login · 1")).toBeVisible();
  await expect.element(screen.getByText("Failed · Last exit 78")).toBeVisible();
  await expect.element(screen.getByText("Codex")).toBeVisible();
  await expect.element(screen.getByText("/opt/example/automation.toml")).toBeVisible();
  await expect.element(screen.getByText("On demand", { exact: false })).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Refresh" }).click();
  await vi.waitFor(() => expect(getHostAutomations).toHaveBeenCalledTimes(2));
});

it("shows nothing where this Mac's jobs are unavailable", async () => {
  using _bridge = bridge(async () => ({ available: false, checkedAt: null, items: [] }));
  await using screen = await render(<HostAutomationsSection />);
  await expect.element(screen.getByText("On this Mac")).not.toBeInTheDocument();
});

const mine = job({
  id: "launchd:user:com.example.backup",
  name: "com.example.backup",
  kind: "scheduled",
  state: "failed",
  schedule: "Sundays at 08:23",
  detail: "Last exit 2",
  path: "/fixture/Library/LaunchAgents/com.example.backup.plist",
});
const system = job({
  id: "launchd:system:com.example.update",
  name: "com.example.update",
  scope: "system",
  kind: "scheduled",
  state: "idle",
  schedule: "Every hour",
});

it("deletes your own launch agent after you confirm, then reads the list again", async () => {
  const getHostAutomations = vi.fn(async (): Promise<HostAutomations> => ({
    available: true,
    checkedAt: null,
    items: getHostAutomations.mock.calls.length > 1 ? [system] : [mine, system],
  }));
  const deleteHostAutomation = vi.fn(async () => ({ ok: true as const }));
  using _bridge = bridge(getHostAutomations, { deleteHostAutomation });
  using _confirm = stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  await using screen = await render(<HostAutomationsSection />);

  await expect
    .element(screen.getByRole("button", { name: "Delete com.example.update" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Delete com.example.backup" }).click();
  await vi.waitFor(() => expect(deleteHostAutomation).toHaveBeenCalledWith(mine));
  await vi.waitFor(() => expect(getHostAutomations).toHaveBeenCalledTimes(2));
  await expect.element(screen.getByText("com.example.backup")).not.toBeInTheDocument();
});

it("keeps the job and shows why when deleting fails or you cancel", async () => {
  const deleteHostAutomation = vi.fn(async () => ({
    ok: false as const,
    error: "This job changed since the list was read. Refresh and try again.",
  }));
  using _bridge = bridge(async () => ({ available: true, checkedAt: null, items: [mine] }), {
    deleteHostAutomation,
  });
  const confirm = vi.fn(() => false);
  using _confirm = stubGlobal("confirm", confirm);
  await using screen = await render(<HostAutomationsSection />);

  await screen.getByRole("button", { name: "Delete com.example.backup" }).click();
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(deleteHostAutomation).not.toHaveBeenCalled();

  confirm.mockReturnValue(true);
  await screen.getByRole("button", { name: "Delete com.example.backup" }).click();
  await expect
    .element(screen.getByText("This job changed since the list was read. Refresh and try again."))
    .toBeVisible();
  await expect.element(screen.getByText("com.example.backup")).toBeVisible();
});

it("deletes a Codex automation from the same list", async () => {
  const paused = job({
    id: "codex:daily-email",
    name: "Daily Email",
    source: "codex",
    command: null,
    path: "/fixture/.codex/automations/daily-email/automation.toml",
    kind: "scheduled",
    state: "paused",
    schedule: "Daily at 08:00",
  });
  const getHostAutomations = vi.fn(async (): Promise<HostAutomations> => ({
    available: true,
    checkedAt: null,
    items: getHostAutomations.mock.calls.length > 1 ? [] : [paused],
  }));
  const deleteHostAutomation = vi.fn(async () => ({ ok: true as const }));
  using _bridge = bridge(getHostAutomations, { deleteHostAutomation });
  using _confirm = stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  await using screen = await render(<HostAutomationsSection />);

  await screen.getByRole("button", { name: "Delete Daily Email" }).click();
  await vi.waitFor(() => expect(deleteHostAutomation).toHaveBeenCalledWith(paused));
  await vi.waitFor(() => expect(getHostAutomations).toHaveBeenCalledTimes(2));
  await expect.element(screen.getByText("Daily Email")).not.toBeInTheDocument();
});

it("opens any job in a new chat with its details", async () => {
  const onEditInChat = vi.fn();
  using _bridge = bridge(async () => ({ available: true, checkedAt: null, items: [system] }));
  await using screen = await render(<HostAutomationsSection onEditInChat={onEditInChat} />);

  await screen.getByRole("button", { name: "Edit com.example.update in chat" }).click();
  expect(onEditInChat).toHaveBeenCalledWith(system);
});

it("writes a chat prompt that names the job and its file", () => {
  const prompt = hostAutomationChatPrompt(mine);
  expect(prompt).toContain("com.example.backup");
  expect(prompt).toContain("/fixture/Library/LaunchAgents/com.example.backup.plist");
  expect(prompt).toContain("Sundays at 08:23");
  expect(prompt).toContain("/bin/bash /opt/example/run.sh");
  expect(prompt).toContain("Failed · Last exit 2");
});
