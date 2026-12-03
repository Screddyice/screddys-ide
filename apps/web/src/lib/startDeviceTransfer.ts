import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";

import { toastManager } from "../components/ui/toast";
import { useComposerDraftStore } from "../composerDraftStore";
import { useDeviceTransferStore } from "../deviceTransferStore";
import type { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { vcsActionManager, vcsEnvironment } from "../state/vcs";
import {
  type DeviceTransferTarget,
  type TransferBranchState,
  deviceTransferPrompt,
  transferBranchCheck,
} from "./deviceTransfer";
import { randomUUID } from "./utils";

/** Pushes the thread's branch when its checkout is still on it and ahead, and reports what the other machine can expect. */
async function prepareSourceBranch(source: {
  readonly threadRef: ScopedThreadRef;
  readonly branch: string | null;
  readonly cwd: string | null;
}): Promise<{ readonly branchState: TransferBranchState; readonly uncommitted: boolean }> {
  if (source.cwd === null) return { branchState: "unknown", uncommitted: false };
  const scope = { environmentId: source.threadRef.environmentId, cwd: source.cwd };
  const status = await executeAtomQuery(
    appAtomRegistry,
    vcsEnvironment.status({ environmentId: scope.environmentId, input: { cwd: scope.cwd } }),
    { label: "Check the branch before a Device Transfer", reportFailure: false, refresh: true },
  );
  if (status._tag === "Failure" || !status.value.isRepo) {
    return { branchState: "unknown", uncommitted: false };
  }
  const uncommitted = status.value.hasWorkingTreeChanges;
  const check = transferBranchCheck(source.branch, status.value);
  if (check !== "push") return { branchState: check, uncommitted };
  const pushed = await runAtomCommand(
    appAtomRegistry,
    vcsActionManager.runStackedAction(scope),
    { actionId: randomUUID(), action: "push", threadId: source.threadRef.threadId },
    { label: "Push the branch for a Device Transfer", reportFailure: false },
  );
  return { branchState: pushed._tag === "Failure" ? "push-failed" : "pushed", uncommitted };
}

/**
 * Pushes the source branch if it is ahead, then opens a draft on the target machine, in the same
 * project and branch, with the source thread attached and a prompt to continue it. Uncommitted
 * work is never committed for the user; the prompt says it stayed behind.
 */
export async function startDeviceTransfer(input: {
  readonly newThread: ReturnType<typeof useNewThreadHandler>;
  readonly source: {
    readonly threadRef: ScopedThreadRef;
    readonly title: string;
    readonly branch: string | null;
    /** The source checkout (worktree or project folder); null skips the branch check. */
    readonly cwd: string | null;
    readonly machineLabel: string;
  };
  readonly target: DeviceTransferTarget;
}): Promise<void> {
  const { source, target } = input;
  const prepared = await prepareSourceBranch(source);
  const created = await input.newThread(scopeProjectRef(target.environmentId, target.projectId), {
    branch: source.branch,
    envMode: "local",
    startFromOrigin: false,
    prompt: deviceTransferPrompt({
      sourceLabel: source.machineLabel,
      title: source.title,
      branch: source.branch,
      ...prepared,
    }),
  });
  if (!created) return;
  useComposerDraftStore
    .getState()
    .addThreadContexts(created.draftId, [threadContextRecord(source.threadRef, source.title)], {
      appendReference: false,
      insertAtCaret: false,
    });
  // The source thread shows "Continued on" once this draft has been sent and exists there.
  useDeviceTransferStore.getState().remember(scopedThreadKey(source.threadRef), {
    environmentId: target.environmentId,
    threadId: created.threadId,
    label: target.label,
  });
  toastManager.add({
    type: "success",
    title: "Device Transfer ready",
    description:
      prepared.branchState === "push-failed"
        ? `The branch could not be pushed. Send the message to continue on ${target.label} anyway.`
        : `Send the message to continue on ${target.label}.`,
  });
}
