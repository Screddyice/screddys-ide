import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES, type ScopedThreadRef } from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";

import { toastManager } from "../components/ui/toast";
import { useComposerDraftStore } from "../composerDraftStore";
import { useDeviceTransferStore } from "../deviceTransferStore";
import type { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { orchestrationEnvironment } from "../state/orchestration";
import { environmentThreadDetails } from "../state/threads";
import { vcsActionManager, vcsEnvironment } from "../state/vcs";
import {
  type DeviceTransferTarget,
  type TransferBranchState,
  deviceTransferPrompt,
  TRANSFER_COMMIT_MESSAGE,
  transferBranchCheck,
  transferCarriesUncommitted,
} from "./deviceTransfer";
import { localTransferTranscript, type TransferHistory } from "./deviceTransferHistory";
import { ensureMachineCanRunThreads } from "./machineConnection";
import { threadContextAttachment } from "./threadContextAttachment";
import { randomUUID } from "./utils";

interface PreparedBranch {
  readonly branch: string | null;
  readonly branchState: TransferBranchState;
  readonly uncommitted: boolean;
}

/**
 * Gets the thread's work somewhere the other machine can fetch it. Uncommitted work goes onto a
 * new branch as one commit, which moves the source checkout to that branch; commits already made
 * are pushed. A checkout that has left the thread's branch is never touched.
 */
async function prepareSourceBranch(source: {
  readonly threadRef: ScopedThreadRef;
  readonly branch: string | null;
  readonly cwd: string | null;
}): Promise<PreparedBranch> {
  const untouched = { branch: source.branch, branchState: "unknown", uncommitted: false } as const;
  if (source.cwd === null) return untouched;
  const scope = { environmentId: source.threadRef.environmentId, cwd: source.cwd };
  const status = await executeAtomQuery(
    appAtomRegistry,
    vcsEnvironment.status({ environmentId: scope.environmentId, input: { cwd: scope.cwd } }),
    { label: "Check the branch before a Device Transfer", reportFailure: false, refresh: true },
  );
  if (status._tag === "Failure" || !status.value.isRepo) return untouched;
  const uncommitted = status.value.hasWorkingTreeChanges;
  const check = transferBranchCheck(source.branch, status.value);
  const run = (
    input:
      | { action: "push" }
      | { action: "commit_push"; featureBranch: true; commitMessage: string },
  ) =>
    runAtomCommand(
      appAtomRegistry,
      vcsActionManager.runStackedAction(scope),
      {
        actionId: randomUUID(),
        threadId: source.threadRef.threadId,
        // The server refuses if the checkout left the thread's branch after the check above.
        ...(source.branch ? { expectedBranch: source.branch } : {}),
        ...input,
      },
      { label: "Push the branch for a Device Transfer", reportFailure: false },
    );
  if (transferCarriesUncommitted(check, uncommitted)) {
    const carried = await run({
      action: "commit_push",
      featureBranch: true,
      commitMessage: TRANSFER_COMMIT_MESSAGE,
    });
    const branch = carried._tag === "Failure" ? undefined : carried.value.branch.name;
    if (branch !== undefined) return { branch, branchState: "carried", uncommitted: false };
    // The commit did not happen or its branch is unknown: say the work stayed behind.
    return { branch: source.branch, branchState: "push-failed", uncommitted: true };
  }
  if (check !== "push") return { branch: source.branch, branchState: check, uncommitted };
  const pushed = await run({ action: "push" });
  // A server too old to know `expectedBranch` could still have pushed another branch.
  const pushedBranch = pushed._tag === "Failure" ? undefined : pushed.value.push.branch;
  return {
    branch: source.branch,
    branchState:
      pushed._tag === "Failure"
        ? "push-failed"
        : pushedBranch !== undefined && pushedBranch !== source.branch
          ? "unknown"
          : "pushed",
    uncommitted,
  };
}

/**
 * The source thread's history as a file the next machine can read on its own: the source's full
 * transcript, or this device's last copy when the source cannot be reached (offline, too large).
 */
async function sourceHistoryFile(source: {
  readonly offline?: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
}): Promise<{ readonly file: File | null; readonly history: TransferHistory }> {
  const { environmentId, threadId } = source.threadRef;
  const live = source.offline
    ? null
    : await runAtomCommand(
        appAtomRegistry,
        orchestrationEnvironment.threadTranscript,
        { environmentId, input: { threadId } },
        { label: "Read the thread for a Device Transfer", reportFailure: false },
      );
  if (live?._tag === "Success") {
    return { file: threadContextAttachment(environmentId, live.value), history: { kind: "full" } };
  }
  const local = localTransferTranscript({
    threadId,
    title: source.title,
    updatedAt: DateTime.nowUnsafe(),
    items: appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(source.threadRef)),
    maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  });
  if (local === null) return { file: null, history: { kind: "none" } };
  return {
    file: threadContextAttachment(environmentId, local.transcript),
    history: { kind: "local", omitted: local.omitted },
  };
}

/**
 * Pushes the thread's work, then opens a draft on the target machine, in the same project and on
 * the pushed branch, with the source thread attached and a prompt to continue it.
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
    readonly offline?: boolean;
  };
  readonly target: DeviceTransferTarget;
  /** The user's own message, sent after the handoff note when the draft is sent. */
  readonly message?: string;
  /** Send the draft as soon as it opens, for a takeover the user did not start by hand. */
  readonly autoSend?: boolean;
  /** Checked again once the target is connected; false abandons the transfer. */
  readonly stillWanted?: () => boolean;
}): Promise<void> {
  const { source, target } = input;
  if (!(await ensureMachineCanRunThreads(target.environmentId, target.label))) {
    throw new Error(
      `${target.label} is unavailable. Check its connection and thread permissions, then try again.`,
    );
  }
  if (input.stillWanted?.() === false) {
    throw new Error("The thread changed while connecting. Try again.");
  }
  const [prepared, carried] = await Promise.all([
    prepareSourceBranch(source),
    sourceHistoryFile(source),
  ]);
  const prompt = [
    deviceTransferPrompt({
      sourceLabel: source.machineLabel,
      title: source.title,
      ...prepared,
      history: carried.history,
    }),
    ...(input.message?.trim() ? [input.message.trim()] : []),
  ].join("\n\n");
  const created = await input.newThread(scopeProjectRef(target.environmentId, target.projectId), {
    transferFrom: source.threadRef,
    branch: prepared.branch,
    envMode: "local",
    startFromOrigin: false,
    prompt,
  });
  if (!created) {
    throw new Error(
      input.autoSend
        ? "Could not open the destination draft. Your message is still here."
        : "Could not open the destination draft. Check the selected machine and try again.",
    );
  }
  const store = useComposerDraftStore.getState();
  if (
    store.getDraftSession(created.draftId)?.environmentId !== target.environmentId ||
    store.getComposerDraft(created.draftId)?.prompt !== prompt
  ) {
    throw new Error("The destination draft changed. Review it before continuing.");
  }
  if (carried.file !== null) {
    const { file } = carried;
    useComposerDraftStore.getState().addFiles(created.draftId, [
      {
        type: "file",
        id: randomUUID(),
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
      },
    ]);
  }
  useComposerDraftStore
    .getState()
    .addThreadContexts(created.draftId, [threadContextRecord(source.threadRef, source.title)], {
      appendReference: false,
      insertAtCaret: false,
    });
  // The source thread shows "Continued on" once this draft has been sent and exists there.
  useDeviceTransferStore
    .getState()
    .remember(
      scopedThreadKey(source.threadRef),
      { environmentId: target.environmentId, threadId: created.threadId, label: target.label },
      (destination) =>
        readThreadShell(scopeThreadRef(destination.environmentId, destination.threadId)) !== null,
    );
  if (input.autoSend) {
    useDeviceTransferStore.getState().queueAutoSend(created.draftId);
    toastManager.add({
      type: "info",
      title: `Continuing on ${target.label}`,
      description:
        carried.history.kind === "none"
          ? `${source.machineLabel} is offline and this device has no copy of the thread, so your message goes without its history.`
          : `${source.machineLabel} is offline, so this thread moved to ${target.label} with your message and its history.`,
    });
    return;
  }
  toastManager.add({
    type: "success",
    title: "Device Transfer ready",
    description:
      prepared.branchState === "push-failed"
        ? `The branch could not be pushed. Send the message to continue on ${target.label} anyway.`
        : prepared.branchState === "carried"
          ? `Your uncommitted work is now a commit on ${prepared.branch}. Send the message to continue on ${target.label}.`
          : carried.history.kind === "none"
            ? `This thread's history could not be read here, so it is not attached. Send the message to continue on ${target.label}.`
            : `Send the message to continue on ${target.label}.`,
  });
}
