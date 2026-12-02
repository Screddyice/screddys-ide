import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";

import { toastManager } from "../components/ui/toast";
import { useComposerDraftStore } from "../composerDraftStore";
import type { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { type DeviceTransferTarget, deviceTransferPrompt } from "./deviceTransfer";

/**
 * Opens a draft on the target machine, in the same project and branch, with the source thread
 * attached and a prompt to continue it. Nothing runs until the user sends it.
 */
export async function startDeviceTransfer(input: {
  readonly newThread: ReturnType<typeof useNewThreadHandler>;
  readonly source: {
    readonly threadRef: ScopedThreadRef;
    readonly title: string;
    readonly branch: string | null;
    readonly machineLabel: string;
  };
  readonly target: DeviceTransferTarget;
}): Promise<void> {
  const { source, target } = input;
  const created = await input.newThread(scopeProjectRef(target.environmentId, target.projectId), {
    branch: source.branch,
    envMode: "local",
    startFromOrigin: false,
    prompt: deviceTransferPrompt({
      sourceLabel: source.machineLabel,
      title: source.title,
      branch: source.branch,
    }),
  });
  if (!created) return;
  useComposerDraftStore
    .getState()
    .addThreadContexts(created.draftId, [threadContextRecord(source.threadRef, source.title)], {
      appendReference: false,
      insertAtCaret: false,
    });
  toastManager.add({
    type: "success",
    title: "Device Transfer ready",
    description: `Send the message to continue on ${target.label}.`,
  });
}
