import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { it, expect, vi } from "vite-plus/test";
import { startDeviceTransfer } from "./startDeviceTransfer";
vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: { get: () => [] } }));
vi.mock("../state/threads", () => ({
  environmentThreadDetails: { visibleTurnItemsAtom: () => null },
}));
vi.mock("../state/entities", () => ({}));
vi.mock("../state/orchestration", () => ({}));
vi.mock("../state/vcs", () => ({}));
vi.mock("../composerDraftStore", () => ({}));
vi.mock("../deviceTransferStore", () => ({}));
vi.mock("../components/ui/toast", () => ({}));
const machine = vi.hoisted(() => ({ ready: true }));
vi.mock("./machineConnection", () => ({
  ensureMachineCanRunThreads: async () => machine.ready,
}));
const transfer = (overrides: Partial<Parameters<typeof startDeviceTransfer>[0]> = {}) =>
  startDeviceTransfer({
    newThread: async () => null,
    source: {
      threadRef: { environmentId: EnvironmentId.make("mac"), threadId: ThreadId.make("test") },
      cwd: null,
      title: "test",
      machineLabel: "Mac",
      branch: null,
      offline: true,
    },
    target: {
      environmentId: EnvironmentId.make("cloud"),
      projectId: ProjectId.make("project"),
      label: "Cloud",
    },
    ...overrides,
  });

it.each([true, false])("reports a lost destination draft when autoSend is %s", async (autoSend) => {
  machine.ready = true;
  await expect(transfer({ autoSend })).rejects.toThrow("Could not open the destination draft");
});

it.each([
  [false, true, "Cloud is unavailable"],
  [true, false, "The thread changed while connecting"],
])(
  "opens no draft when the machine is ready: %s and still wanted: %s",
  async (ready, wanted, message) => {
    machine.ready = ready;
    const newThread = vi.fn(async () => null);
    await expect(transfer({ newThread, stillWanted: () => wanted })).rejects.toThrow(message);
    expect(newThread).not.toHaveBeenCalled();
  },
);
