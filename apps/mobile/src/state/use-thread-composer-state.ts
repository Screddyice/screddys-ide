import { handoffContext, canHandOffThread, isHandoffDraft } from "./screddy-handoff";
import type { useScreddyHandoff } from "./use-screddy-handoff";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { gitEnvironment } from "./git";
import { isPlainText, type MachineMove, prepareMachineMove } from "./machine-move";
import type { useThreadMachine } from "./use-machine-switch";
import { useComposerAttachmentActions } from "./use-composer-attachment-actions";
import * as Dialog from "../components/ui/Dialog";
import { pairedModel } from "@t3tools/client-runtime/state/device-routing";
import { AuthOrchestrationReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { readEnvironmentScope } from "./session";
import { useAtomValue } from "@effect/atom-react";
import { shouldCompactBeforeSend } from "@t3tools/client-runtime/state/context-window";
import { resolveActiveThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { resolvePendingHandoff } from "@t3tools/client-runtime/handoff";
import {
  deriveProviderSubagentStatus,
  deriveProviderExtensionStatuses,
  deriveResumableRunId,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadRuntime,
  threadRuntimeHasInterruptibleRun,
} from "@t3tools/client-runtime/state/thread-execution";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  orchestrationV2WorktreePending,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";

import {
  parseCodexFeedbackCommand,
  submitCodexFeedback,
  type CodexFeedbackSubmission,
} from "@t3tools/client-runtime/state/threads";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { upgradeLegacyContextMessage } from "@t3tools/shared/composerContextLegacy";
import { modelTargetChanged } from "@t3tools/shared/model";
import { restoreAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { composerContextSendBlockReason, reidentifyComposerContext } from "../lib/composerContext";
import { uuidv4 } from "../lib/uuid";

import { makeQueuedMessageMetadata } from "../lib/commandMetadata";
import {
  describeUnavailableModelSelection,
  isModelSelectionUnavailable,
  handoffModel,
} from "../lib/modelOptions";

import type { DraftComposerImageAttachment } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { buildThreadFeed, createThreadFeedCache } from "../lib/threadActivity";
import {
  acknowledgedThreadMessagesAtom,
  pruneCaughtUpAcknowledgedThreadMessages,
} from "./acknowledged-thread-messages";
import {
  appendPendingThreadMessages,
  selectPendingAcknowledgedMessages,
} from "../features/threads/pending-thread-feed";
import { threadAllowsProviderSwitch } from "./thread-provider-switching";
import { appAtomRegistry } from "./atom-registry";
import { pendingThreadCreationMessage } from "./pending-thread-creation";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentUploadsAtom,
} from "./composer-attachment-uploads";
import {
  appendComposerDraftAttachments,
  insertComposerDraftContext,
  clearComposerDraft,
  clearComposerDraftContent,
  composerContextImportsAtom,
  getComposerDraftSnapshot,
  isFreshSessionPending,
  mergeComposerDraftContent,
  removeComposerDraftAttachment,
  scheduleUnusedComposerAttachmentCleanup,
  setComposerDraftText,
  setFreshSessionPending,
  useComposerDraft,
  useComposerDraftSettings,
} from "./use-composer-drafts";
import { isClearComposerCommand, parseSideChatCommand } from "@t3tools/shared/composerTrigger";
import {
  resolveComposerDispatchMode,
  type ActiveTurnComposerAction,
} from "@t3tools/client-runtime/state/composer-dispatch";
import { Atom } from "effect/reactivity";
import { AsyncResult } from "effect/reactivity";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { prepareTurnAttachments } from "../lib/attachmentUpload";
import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../lib/followUpBehavior";
import { mobilePreferencesAtom } from "./preferences";
import { environmentThreadDetails } from "./threads";
import {
  endQueuedRunEdit,
  getQueuedRunEdit,
  queuedEditDraftKey,
  removeQueuedRunEditAttachment,
  resolveQueuedEditPayload,
  startQueuedRunEditSave,
  useQueuedRunEdit,
} from "./queued-run-edit";
import { setPendingConnectionError } from "./use-remote-environment-registry";
import { clearThreadComposerError, setThreadComposerError } from "./thread-composer-error";
import {
  useSelectedThreadProjection,
  useSelectedThreadVisibleTurnItems,
} from "./use-thread-detail";
import { useThreadSelection } from "./use-thread-selection";
import { enqueueThreadOutboxMessage } from "./thread-outbox";
import { dispatchingQueuedMessageIdAtom, useThreadOutboxMessages } from "./use-thread-outbox";
import { threadEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";

const EMPTY_QUEUE_WORKFLOW_ATOM = Atom.make<null>(null).pipe(
  Atom.withLabel("mobile-thread-queue-workflow:empty"),
);
const EMPTY_CHECKPOINT_SUMMARIES_ATOM = Atom.make<ReadonlyArray<ThreadCheckpointSummary>>([]);
const EMPTY_THREAD_SEQUENCE_ATOM = Atom.make(0);

export function appendReviewCommentToDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<DraftComposerImageAttachment>;
}): void {
  const threadKey = scopedThreadKey(input.environmentId, input.threadId);
  const upgraded = upgradeLegacyContextMessage(input.text);
  if (
    !insertComposerDraftContext(
      threadKey,
      reidentifyComposerContext(upgraded.text, upgraded.records, uuidv4),
    )
  ) {
    Dialog.alert("Too many context items", "Remove some context from the draft and try again.");
    return;
  }
  if (input.attachments && input.attachments.length > 0) {
    const rejectedCount = appendComposerDraftAttachments(threadKey, input.attachments, {
      appendReference: true,
    });
    if (rejectedCount > 0) {
      setPendingConnectionError(
        `${rejectedCount} comment attachment${rejectedCount === 1 ? " was" : "s were"} not added. Messages can contain at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments.`,
      );
    }
  }
}

/** Resolve per call so callbacks created before editing still target the current draft. */
function activeComposerDraftKey(thread: {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
}): string {
  const threadKey = scopedThreadKey(thread.environmentId, thread.id);
  const edit = getQueuedRunEdit(threadKey);
  return edit === null ? threadKey : queuedEditDraftKey(threadKey, edit.runId);
}

function draftStillCurrent(threadKey: string, draft: ReturnType<typeof getComposerDraftSnapshot>) {
  const attachments = draft.attachments;
  if (appAtomRegistry.get(composerContextImportsAtom)[threadKey]) return false;
  const current = getComposerDraftSnapshot(threadKey);
  return (
    current.text === draft.text &&
    JSON.stringify(current.context) === JSON.stringify(draft.context) &&
    JSON.stringify(current.modelSelection) === JSON.stringify(draft.modelSelection) &&
    current.runtimeMode === draft.runtimeMode &&
    current.interactionMode === draft.interactionMode &&
    current.attachments.length === attachments.length &&
    current.attachments.every((attachment, index) => attachment.id === attachments[index]?.id)
  );
}

export function useThreadDraftForThread(input: {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
}) {
  const threadKey =
    input.environmentId && input.threadId
      ? scopedThreadKey(input.environmentId, input.threadId)
      : null;
  const draft = useComposerDraft(threadKey);

  return {
    draftMessage: draft.text,
    draftContext: draft.context,
    draftAttachments: draft.attachments,
  };
}

export function useThreadComposerState(input: {
  readonly handoff?: Pick<
    NonNullable<ReturnType<typeof useScreddyHandoff>>,
    "target" | "resolveModel" | "check" | "resumeId" | "label"
  > | null;
  readonly onHandoff?: (destination: ScopedThreadRef) => void;
  /** Forks the thread into a side chat that gets `prompt`; resolves false when it did not start. */
  readonly startSideChat: (
    source: ScopedThreadRef,
    prompt: string,
    settings: { readonly runtimeMode: RuntimeMode; readonly modelSelection: ModelSelection },
  ) => Promise<boolean>;
  readonly machine?: ReturnType<typeof useThreadMachine>;
  readonly onMoved?: (destination: ScopedThreadRef) => void;
}) {
  const {
    selectedThread: selectedThreadShell,
    selectedThreadCreation,
    selectedThreadDetailRef,
    selectedEnvironmentRuntime,
  } = useThreadSelection();
  const selectedThreadProjection = useSelectedThreadProjection();
  const selectedThreadVisibleTurnItems = useSelectedThreadVisibleTurnItems();
  const acknowledgedMessages = useAtomValue(acknowledgedThreadMessagesAtom);
  const queuedMessagesByThreadKey = useThreadOutboxMessages();
  const dispatchingQueuedMessageId = useAtomValue(dispatchingQueuedMessageIdAtom);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const uploadThreadFeedback = useAtomCommand(threadEnvironment.uploadFeedback, {
    reportFailure: false,
  });
  const editQueuedRun = useAtomCommand(threadEnvironment.editQueuedRun, {
    label: "edit queued message",
    reportFailure: false,
  });
  const [isSavingQueuedEdit, setIsSavingQueuedEdit] = useState(false);
  const savingQueuedEditRef = useRef(false);
  const startingSideChatRef = useRef(false);
  const handingOff = useRef(false);
  const takeOverWork = useAtomCommand(gitEnvironment.takeOverWork, {
    label: "move thread to another machine",
    reportFailure: false,
  });
  const movingRef = useRef(false);
  const [isMoving, setIsMoving] = useState(false);

  const selectedThreadKey = selectedThreadShell
    ? scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id)
    : null;
  const selectedThreadQueuedMessages = selectedThreadKey
    ? (queuedMessagesByThreadKey[selectedThreadKey] ?? []).filter(
        (message) => message.creation === undefined,
      )
    : [];
  // A reachability check may outlive a reconnect, a policy change, or the screen itself.
  const latestMachine = useRef({ key: selectedThreadKey, machine: input.machine });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pending send needs the committed route after the socket check
  useLayoutEffect(() => {
    latestMachine.current = { key: selectedThreadKey, machine: input.machine };
    return () => {
      latestMachine.current = { key: null, machine: undefined };
    };
  }, [input.machine, selectedThreadKey]);
  const feedbackSubmissions = selectedThreadKey
    ? (feedbackSubmissionsByThreadKey[selectedThreadKey] ?? [])
    : [];
  const dismissFeedback = (id: MessageId) => {
    if (!selectedThreadKey) return;
    setFeedbackSubmissionsByThreadKey((current) => ({
      ...current,
      [selectedThreadKey]: (current[selectedThreadKey] ?? []).filter((entry) => entry.id !== id),
    }));
  };
  const selectedThreadMessages = selectedThreadProjection?.projection.messages;
  const selectedThreadAttempts = selectedThreadProjection?.projection.attempts;
  const selectedThreadNodes = selectedThreadProjection?.projection.nodes;
  const selectedThreadSequence = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_SEQUENCE_ATOM
      : environmentThreadDetails.sequenceAtom(selectedThreadDetailRef),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes the app-wide acknowledged atom when the mounted thread catches up
  useEffect(() => {
    if (selectedThreadKey === null || acknowledgedMessages.length === 0) return;
    pruneCaughtUpAcknowledgedThreadMessages(selectedThreadKey, {
      sequence: selectedThreadSequence,
      messages: selectedThreadMessages,
    });
  }, [acknowledgedMessages, selectedThreadKey, selectedThreadSequence, selectedThreadMessages]);
  const checkpointSummaries = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_CHECKPOINT_SUMMARIES_ATOM
      : environmentThreadDetails.checkpointSummariesAtom(selectedThreadDetailRef),
  );
  // A thread whose creation has not delivered its turn yet: the prompt only
  // exists in the outbox, so it is appended to whatever the server has. The
  // detail is usually present but empty during a worktree checkout, so this
  // cannot be an either/or with the loaded messages.
  const pendingCreationMessage = selectedThreadCreation?.message ?? null;
  const [feedCache] = useState(createThreadFeedCache);
  const selectedThreadFeed = (() => {
    const pendingCreation =
      pendingCreationMessage !== null &&
      !selectedThreadMessages?.some((message) => message.id === pendingCreationMessage.messageId)
        ? [pendingThreadCreationMessage(pendingCreationMessage)]
        : [];
    const feed = buildThreadFeed(selectedThreadVisibleTurnItems, {
      anchoredMessages: pendingCreation,
      attempts: selectedThreadAttempts,
      nodes: selectedThreadNodes,
      checkpointSummaries,
      cache: feedCache,
    });
    const pendingAcknowledgments = selectPendingAcknowledgedMessages(acknowledgedMessages, {
      threadKey: selectedThreadKey,
      queuedMessages: selectedThreadQueuedMessages,
      sequence: selectedThreadSequence,
      projectedMessages: selectedThreadMessages,
    });
    if (pendingAcknowledgments.length === 0) return feed;
    return appendPendingThreadMessages(feed, feed, pendingAcknowledgments).map((entry) =>
      entry.pendingMessage ? { ...entry, acknowledged: true } : entry,
    );
  })();

  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const followUpBehavior = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)
    : DEFAULT_FOLLOW_UP_BEHAVIOR;
  const queueWorkflow = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_QUEUE_WORKFLOW_ATOM
      : environmentThreadDetails.queueWorkflowAtom(selectedThreadDetailRef),
  );
  const queuedRunEdit = useQueuedRunEdit(selectedThreadKey);
  const composerDraftKey =
    selectedThreadKey === null
      ? null
      : queuedRunEdit === null
        ? selectedThreadKey
        : queuedEditDraftKey(selectedThreadKey, queuedRunEdit.runId);
  const selectedDraft = useComposerDraftSettings(selectedThreadKey);
  const selectedThreadQueueCount = selectedThreadQueuedMessages.length;
  const selectedThread = selectedThreadShell;
  const modelSelection = selectedDraft.modelSelection ?? selectedThread?.modelSelection ?? null;
  const activeRunModelSelection = selectedThreadProjection
    ? resolveActiveThreadRun(selectedThreadProjection.projection)?.modelSelection
    : undefined;
  const serverConfig = selectedEnvironmentRuntime?.serverConfig;
  const pendingHandoff = resolvePendingHandoff(
    selectedThreadProjection?.projection,
    isModelSelectionUnavailable(serverConfig, modelSelection, selectedThread?.projectId ?? null)
      ? null
      : modelSelection,
    serverConfig?.providers ?? [],
  );
  const runtimeMode = selectedDraft.runtimeMode ?? selectedThread?.runtimeMode ?? null;
  // Plan mode is not offered to users; every send runs in build mode.
  const interactionMode = selectedThread ? DEFAULT_PROVIDER_INTERACTION_MODE : null;
  const canSwitchThreadProvider = threadAllowsProviderSwitch({
    thread: selectedThreadShell,
    projection: selectedThreadProjection?.projection,
  });
  const selectedThreadRuntime = selectedThreadProjection
    ? deriveThreadRuntime(selectedThreadProjection.projection)
    : (selectedThreadShell?.runtime ?? null);
  const selectedThreadActivityRun = selectedThreadProjection
    ? deriveThreadActivityRun(selectedThreadProjection.projection)
    : (selectedThreadShell?.latestRun ?? null);

  const isCompacting = (() => {
    const queuedCompact = selectedThreadQueuedMessages.some(
      (message) =>
        message.messageId === dispatchingQueuedMessageId &&
        message.text.trim().toLowerCase() === "/compact" &&
        message.attachments.length === 0,
    );
    if (queuedCompact) return true;
    const activeRunId = selectedThreadRuntime?.activeRunId;
    if (!activeRunId || !threadRuntimeIsActive(selectedThreadRuntime)) return false;
    if (
      selectedThreadVisibleTurnItems.some(
        ({ item }) =>
          item.runId === activeRunId && item.type === "compaction" && item.status === "running",
      )
    ) {
      return true;
    }
    const compactMessage = selectedThreadVisibleTurnItems.findLast(
      ({ item }) =>
        item.runId === activeRunId &&
        item.type === "user_message" &&
        item.text.trim().toLowerCase() === "/compact" &&
        item.attachments.length === 0,
    );
    if (!compactMessage) return false;
    return !selectedThreadVisibleTurnItems.some(
      ({ item }) =>
        item.runId === activeRunId &&
        item.type === "compaction" &&
        (item.status === "completed" ||
          item.status === "failed" ||
          item.status === "interrupted" ||
          item.status === "cancelled"),
    );
  })();
  // A compacting turn cannot take steering input, so follow-ups queue meanwhile.
  const canSteerActiveTurn =
    queueWorkflow?.canPromoteToSteer === true &&
    !isCompacting &&
    !modelTargetChanged(activeRunModelSelection, modelSelection);
  // A stop or a restart holds the queue, completion wakes included, until it
  // is resumed; the queue sheet lists only the user's own messages.
  const queueHeld = queueWorkflow?.isHeld === true;
  const resumableRunId = selectedThreadProjection
    ? deriveResumableRunId(selectedThreadProjection.projection, selectedThreadRuntime)
    : null;

  const runlessWorkStartedAt = selectedThreadProjection
    ? deriveRunlessWorkStartedAt(selectedThreadProjection.projection)
    : null;
  const activeWorkStartedAt = (() => {
    if (!selectedThreadShell) {
      return null;
    }
    return (
      resolveThreadWorkingStartedAt({
        latestRun: selectedThreadActivityRun,
        runtime: selectedThreadRuntime,
      }) ?? runlessWorkStartedAt
    );
  })();
  const runlessWorkActive = runlessWorkStartedAt !== null;

  const providerSubagentStatus = selectedThreadProjection
    ? deriveProviderSubagentStatus(selectedThreadProjection.projection)
    : null;

  const activeThreadBusy = threadRuntimeIsActive(selectedThreadRuntime);
  const handoff =
    selectedThreadShell &&
    !selectedThreadCreation &&
    !activeThreadBusy &&
    !runlessWorkActive &&
    !isCompacting &&
    !queueHeld &&
    !resumableRunId &&
    selectedThreadQueueCount === 0 &&
    !queuedRunEdit &&
    canHandOffThread(selectedThreadShell)
      ? input.handoff
      : null;
  const interruptibleRunId = threadRuntimeHasInterruptibleRun(selectedThreadRuntime)
    ? (selectedThreadRuntime?.activeRunId ?? null)
    : null;

  const cancelQueuedRunEdit = () => {
    if (selectedThreadKey === null || savingQueuedEditRef.current) return;
    endQueuedRunEdit(selectedThreadKey);
  };

  const onRemoveQueuedEditAttachment = (attachmentId: string) => {
    if (selectedThreadKey === null) return;
    removeQueuedRunEditAttachment(selectedThreadKey, attachmentId);
  };

  const saveQueuedRunEdit = async () => {
    const thread = selectedThreadShell;
    if (!thread || savingQueuedEditRef.current) return;
    const threadKey = scopedThreadKey(thread.environmentId, thread.id);
    const edit = getQueuedRunEdit(threadKey);
    if (edit === null) return;
    const draft = getComposerDraftSnapshot(queuedEditDraftKey(threadKey, edit.runId));
    const text = draft.text.trim();
    if (
      text.length === 0 &&
      edit.existingAttachments.length === 0 &&
      draft.attachments.length === 0
    ) {
      Dialog.alert("Add a message", "A queued message cannot be left empty.");
      return;
    }
    if (
      edit.existingAttachments.length + draft.attachments.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      Dialog.alert(
        "Too many attachments",
        `Remove attachments until there are at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}.`,
      );
      return;
    }
    const finishSave = startQueuedRunEditSave(threadKey);
    if (finishSave === null) return;
    savingQueuedEditRef.current = true;
    setIsSavingQueuedEdit(true);
    const capabilities = selectedEnvironmentRuntime?.serverConfig?.environment.capabilities;
    const prepared = await settlePromise(() =>
      prepareTurnAttachments({
        environmentId: thread.environmentId,
        attachments: draft.attachments,
        supportsImageUploads: capabilities !== undefined,
      }),
    );
    if (AsyncResult.isFailure(prepared)) {
      savingQueuedEditRef.current = false;
      setIsSavingQueuedEdit(false);
      finishSave(false);
      const error = squashAtomCommandFailure(prepared);
      Dialog.alert(
        "Could not save the queued message",
        error instanceof Error ? error.message : "Your edit is still in the composer.",
      );
      return;
    }
    if (prepared.value.status !== "ready") {
      savingQueuedEditRef.current = false;
      setIsSavingQueuedEdit(false);
      finishSave(false);
      return;
    }
    const payload = resolveQueuedEditPayload({
      edit,
      draftContext: draft.context,
      draftAttachments: draft.attachments,
      uploaded: prepared.value.attachments,
    });
    const result = await editQueuedRun({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        runId: edit.runId,
        text: restoreAttachmentOnlyBootstrapPrompt(text, payload.attachments.length > 0),
        edit: {
          messageId: edit.messageId,
          attachments: payload.attachments,
          ...(payload.context ? { context: payload.context } : {}),
        },
      },
    });
    savingQueuedEditRef.current = false;
    setIsSavingQueuedEdit(false);
    if (result._tag !== "Success") {
      // The run left the queue during the save; its exit already told the composer what happened.
      if (!finishSave(false)) return;
      Dialog.alert(
        "Could not save the queued message",
        "It may have already started. Your edit is still in the composer.",
      );
      return;
    }
    // False when the edit was cancelled or begun again meanwhile; its draft is the newer edit's.
    if (finishSave(true)) {
      clearComposerDraft(queuedEditDraftKey(threadKey, edit.runId), {
        deferAttachmentCleanup: true,
      });
    }
    scheduleUnusedComposerAttachmentCleanup(draft.attachments);
  };

  const moveThread = async (
    move: MachineMove,
    message: {
      readonly threadKey: string;
      readonly draft: ReturnType<typeof getComposerDraftSnapshot>;
      readonly text: string;
      readonly thread: EnvironmentThreadShell;
      readonly modelSelection: ModelSelection;
    },
  ) => {
    if (movingRef.current) return;
    const { threadKey, draft, text, thread } = message;
    const dest = move.target.environmentId;
    const modelSelection = move.routing
      ? pairedModel(
          move.routing,
          move.target,
          message.modelSelection,
          new Map([
            [dest, move.config?.providers ?? []],
            [thread.environmentId, selectedEnvironmentRuntime?.serverConfig?.providers ?? []],
          ]),
          move.config?.settings,
        )
      : handoffModel(
          move.config,
          message.modelSelection,
          move.target.id,
          selectedEnvironmentRuntime?.serverConfig,
        );
    const stop = (reason: string) =>
      Dialog.alert(`Not moved to the ${move.label}`, `${reason} Your message is still here.`);
    if (
      !modelSelection ||
      !readEnvironmentScope(dest, AuthOrchestrationReadScope) ||
      !readEnvironmentScope(dest, AuthOrchestrationOperateScope)
    ) {
      stop("Check the connection, account and model on the destination.");
      return;
    }
    if (
      move.conversationOnly &&
      (activeThreadBusy ||
        runlessWorkActive ||
        isCompacting ||
        queueHeld ||
        resumableRunId ||
        queuedRunEdit ||
        !isHandoffDraft(draft))
    ) {
      stop("Finish the current action or choose this machine to keep the message here.");
      return;
    }
    if (!isPlainText(draft)) {
      stop("Only plain text can move with a thread.");
      return;
    }
    if (selectedThreadQueueCount > 0 || isFreshSessionPending(threadKey)) {
      stop("This thread has something waiting to send first.");
      return;
    }
    movingRef.current = true;
    setIsMoving(true);
    const prepared = await settlePromise(() =>
      prepareMachineMove({
        move,
        thread,
        messages: selectedThreadMessages ?? [],
        text,
        modelSelection,
        hasQueuedMessages: (ref) =>
          (queuedMessagesByThreadKey[scopedThreadKey(ref.environmentId, ref.threadId)]?.length ??
            0) > 0,
        takeOver: async (request) => {
          const result = await takeOverWork({
            environmentId: move.target.environmentId,
            input: request,
          });
          return AsyncResult.isSuccess(result) ? result.value : null;
        },
      }),
    );
    const finish = () => {
      movingRef.current = false;
      setIsMoving(false);
    };
    const ready = AsyncResult.isSuccess(prepared)
      ? prepared.value
      : { stop: "Something went wrong." };
    if ("stop" in ready) {
      finish();
      stop(ready.stop);
      return;
    }
    // Moving takes seconds, so the user may have kept typing; send nothing they did not finish.
    if (!draftStillCurrent(threadKey, draft)) {
      finish();
      stop("You changed the message while it was moving. Send it again.");
      return;
    }
    const { destination, creation, filesStayed } = ready;
    const metadata = makeQueuedMessageMetadata();
    const queued = await settlePromise(() =>
      enqueueThreadOutboxMessage({
        ...destination,
        messageId: MessageId.make(metadata.messageId),
        commandId: CommandId.make(metadata.commandId),
        createdAt: metadata.createdAt,
        text: ready.text,
        attachments: [],
        modelSelection,
        runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        ...(creation ? { creation } : {}),
      }),
    );
    finish();
    if (AsyncResult.isFailure(queued)) {
      stop("The message could not be saved on this phone.");
      return;
    }
    if (draftStillCurrent(threadKey, draft)) clearComposerDraftContent(threadKey);
    input.machine?.remember(destination);
    input.onMoved?.(destination);
    if (filesStayed !== null) {
      Dialog.alert(
        `Continued on the ${move.label}, but some files stayed`,
        `${filesStayed} Work that was never pushed is still on the other machine.`,
      );
    }
  };

  const onSendMessage = async (
    followUpOverride?: ActiveTurnComposerAction,
    beforeDispatch?: (
      text: string,
      hasAttachmentsOrContext: boolean,
    ) => Promise<boolean | "responded">,
    onWillEnqueue?: () => void,
  ) => {
    if (movingRef.current) return null;
    if (
      selectedThreadShell &&
      selectedEnvironmentRuntime?.connectionState === "connected" &&
      !readEnvironmentScope(selectedThreadShell.environmentId, AuthOrchestrationOperateScope)
    )
      return null;
    if (!selectedThreadShell) {
      return null;
    }
    // Before thread creation succeeds, follow-ups could become orphaned and be dropped by the drain.
    if (selectedThreadCreation !== null) {
      return null;
    }

    const editKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    if (getQueuedRunEdit(editKey) !== null) {
      await saveQueuedRunEdit();
      return null;
    }

    const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    const draft = getComposerDraftSnapshot(threadKey);
    if (appAtomRegistry.get(composerContextImportsAtom)[threadKey]) return null;
    const thread = selectedThreadShell;
    const text = draft.text.trim();
    const attachments = draft.attachments;
    if (
      composerAttachmentUploadBlockReason({
        environmentId: selectedThreadShell.environmentId,
        attachments,
        connected: selectedEnvironmentRuntime?.connectionState === "connected",
        serverConfig: selectedEnvironmentRuntime?.serverConfig ?? null,
        states: appAtomRegistry.get(composerAttachmentUploadsAtom),
      }) !== null
    )
      return null;
    if (text.length === 0 && attachments.length === 0) {
      return null;
    }
    const modelSelection = draft.modelSelection ?? thread.modelSelection;
    const queuesModelChange = modelTargetChanged(activeRunModelSelection, modelSelection);
    const serverConfig = selectedEnvironmentRuntime?.serverConfig;
    const modelUnavailable =
      selectedEnvironmentRuntime?.connectionState === "connected" &&
      isModelSelectionUnavailable(serverConfig, modelSelection, thread.projectId);
    const alertModelUnavailable = () => {
      const { title, detail } = describeUnavailableModelSelection(
        serverConfig,
        modelSelection,
        thread.projectId,
      );
      Dialog.alert(title, detail);
    };
    // A redirect's text answers its approval, so `/side` there is that text, not the command.
    const sideChatCommand = beforeDispatch === undefined ? parseSideChatCommand(text) : null;
    if (sideChatCommand) {
      if (sideChatUnavailableReason !== null) {
        Dialog.alert("Side chat not started", sideChatUnavailableReason);
      } else if (attachments.length > 0 || (draft.context?.records.length ?? 0) > 0) {
        Dialog.alert(
          "Side chats take text only",
          "Remove the attachments and context, then send it again.",
        );
      } else if (sideChatCommand.prompt.length === 0) {
        Dialog.alert("Ask a side question", "Type the question after /side, then send it.");
      } else if (modelUnavailable) {
        alertModelUnavailable();
      } else if (!startingSideChatRef.current) {
        startingSideChatRef.current = true;
        const started = await input
          .startSideChat(
            { environmentId: thread.environmentId, threadId: thread.id },
            sideChatCommand.prompt,
            {
              runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
              modelSelection,
            },
          )
          .finally(() => {
            startingSideChatRef.current = false;
          });
        // Clear only what was sent; the draft may have changed while the side chat started.
        const current = getComposerDraftSnapshot(threadKey);
        if (
          started &&
          current.text === draft.text &&
          current.attachments.length === 0 &&
          (current.context?.records.length ?? 0) === 0
        ) {
          clearComposerDraftContent(threadKey);
        }
      }
      return null;
    }
    // A redirect's text answers its approval, so /clear there is that text, not the command.
    if (
      beforeDispatch === undefined &&
      selectedEnvironmentRuntime?.serverConfig?.environment.capabilities.freshContext === true &&
      thread.latestRun != null &&
      attachments.length === 0 &&
      draft.context === undefined &&
      isClearComposerCommand(text)
    ) {
      setFreshSessionPending(threadKey, true);
      clearComposerDraftContent(threadKey);
      return null;
    }
    // Recovery preserves over-cap attachments; require trimming or outbox delivery would reject indefinitely.
    if (attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      Dialog.alert(
        "Too many attachments",
        `Remove attachments until there are at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}.`,
      );
      return null;
    }

    const contextBlockReason = composerContextSendBlockReason(draft.context);
    if (contextBlockReason) {
      Dialog.alert("Too much context", contextBlockReason);
      return null;
    }

    if (beforeDispatch === undefined && input.machine?.control?.route.kind === "blocked") {
      Dialog.alert("Message not sent", input.machine.control.route.note);
      return null;
    }
    const machine = input.machine;
    let move = machine?.move;
    if (
      beforeDispatch === undefined &&
      machine?.control?.mode === "auto" &&
      machine.control.route.machine === "mac" &&
      isPlainText(draft) &&
      selectedThreadQueueCount === 0 &&
      !isFreshSessionPending(threadKey)
    ) {
      // Decide before either outbox owns the request. A timed-out delivery is never safe to repeat.
      const fallback = machine.cloudFallback();
      const mac = move?.target.environmentId ?? thread.environmentId;
      if (fallback || move) {
        movingRef.current = true;
        const answered = await machine.confirmMac(mac).finally(() => {
          movingRef.current = false;
        });
        const { key, machine: current } = latestMachine.current;
        if (
          key !== threadKey ||
          current?.control?.mode !== "auto" ||
          !draftStillCurrent(threadKey, draft) ||
          getQueuedRunEdit(threadKey) !== null ||
          isFreshSessionPending(threadKey)
        )
          return null;
        if (answered === null) {
          Dialog.alert("Message not sent", "Could not check the Mac. Your draft is still here.");
          return null;
        }
        if (answered) {
          if (!readEnvironmentScope(mac, AuthOrchestrationOperateScope)) return null;
          if (move) {
            if (
              current.move?.target.environmentId !== mac ||
              current.move.target.id !== move.target.id
            )
              return null;
            move = current.move;
          }
        } else if (fallback) {
          move = current.cloudFallback();
          if (
            !move ||
            move.target.environmentId !== fallback.target.environmentId ||
            move.target.id !== fallback.target.id ||
            !readEnvironmentScope(move.target.environmentId, AuthOrchestrationOperateScope)
          ) {
            Dialog.alert(
              "Message not sent",
              "Cloud is no longer available. Your draft is still here.",
            );
            return null;
          }
        } else {
          // Already on Cloud and about to go back to a Mac that just disappeared.
          if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope))
            return null;
          move = null;
        }
      }
    }
    if (beforeDispatch === undefined && move) {
      await moveThread(move, { threadKey, draft, text, thread, modelSelection });
      return null;
    }

    // Sending is the ownership boundary. Connectivity changes by themselves must never
    // launch another run or replay a message already in the original outbox.
    if (
      handoff &&
      input.onHandoff &&
      !beforeDispatch &&
      !followUpOverride &&
      !isFreshSessionPending(threadKey) &&
      isHandoffDraft(draft)
    ) {
      if (handingOff.current) return null;
      const destinationModel = handoff.resolveModel(modelSelection);
      const problem = handoff.check(destinationModel);
      if (problem) {
        Dialog.alert("Handoff unavailable", problem);
        return null;
      }
      const message = handoffContext(
        selectedThreadMessages ?? [],
        thread.branch ?? null,
        thread.modelSelection.model,
        text,
        handoff.resumeId !== null,
      );
      if (!message) {
        Dialog.alert(
          "History unavailable",
          "Keep this draft and reconnect the original machine to sync its history, or shorten the message.",
        );
        return null;
      }
      const { target } = handoff;
      const resumeId = handoff.resumeId;
      if (
        resumeId &&
        queuedMessagesByThreadKey[scopedThreadKey(target.environmentId, resumeId)]?.length
      ) {
        Dialog.alert(
          "Handoff waiting",
          "The other thread has messages waiting to send. Your draft is still here.",
        );
        return null;
      }
      const destination = {
        environmentId: target.environmentId,
        threadId: resumeId ?? ThreadId.make(uuidv4()),
      };
      const metadata = makeQueuedMessageMetadata();
      handingOff.current = true;
      const queued = await settlePromise(() =>
        enqueueThreadOutboxMessage({
          ...destination,
          commandId: CommandId.make(metadata.commandId),
          messageId: MessageId.make(metadata.messageId),
          createdAt: metadata.createdAt,
          text: message,
          attachments: [],
          modelSelection: destinationModel,
          runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
          interactionMode: thread.interactionMode,
          ...(resumeId
            ? {}
            : {
                creation: {
                  projectId: target.id,
                  projectTitle: target.title,
                  projectCwd: target.workspaceRoot,
                  workspaceMode: "local",
                  branch: thread.branch ?? null,
                  worktreePath: null,
                },
              }),
        }),
      );
      handingOff.current = false;
      if (AsyncResult.isFailure(queued)) {
        Dialog.alert("Could not save handoff", "Your draft is still here. Try again.");
        return null;
      }
      const current = getComposerDraftSnapshot(threadKey);
      if (current.text === draft.text && !current.context && !current.attachments.length) {
        clearComposerDraftContent(threadKey);
      }
      input.onHandoff(destination);
      return null;
    }

    if (modelUnavailable) {
      alertModelUnavailable();
      return null;
    }
    const provider = serverConfig?.providers.find(
      (entry) => entry.instanceId === modelSelection.instanceId,
    );
    const feedbackCommand =
      attachments.length === 0 && provider?.driver === "codex"
        ? parseCodexFeedbackCommand(text)
        : null;
    if (feedbackCommand) {
      if (!readEnvironmentScope(selectedThreadShell.environmentId, AuthOrchestrationOperateScope))
        return null;
      if (thread.activeProviderThreadId === null) {
        Dialog.alert("Start a Codex thread first", "Send a message before you submit feedback.");
        return null;
      }
      const metadata = makeQueuedMessageMetadata();
      await submitCodexFeedback({
        submission: {
          id: MessageId.make(metadata.messageId),
          command: text,
          createdAt: metadata.createdAt,
        },
        clearDraft: () => clearComposerDraftContent(threadKey),
        onUpdate: (submission) => {
          setFeedbackSubmissionsByThreadKey((current) => {
            const existing = current[threadKey] ?? [];
            const found = existing.some((entry) => entry.id === submission.id);
            return {
              ...current,
              [threadKey]: found
                ? existing.map((entry) => (entry.id === submission.id ? submission : entry))
                : [...existing, submission],
            };
          });
        },
        upload: () =>
          uploadThreadFeedback({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, ...feedbackCommand },
          }),
      });
      return null;
    }

    if (beforeDispatch !== undefined && !queuesModelChange) {
      const response = await beforeDispatch(
        text,
        attachments.length > 0 || draft.context !== undefined,
      );
      if (!response) return null;
      // A context paste still landing, or any draft or settings change while approvals were
      // declined, means this snapshot is no longer what the user sent.
      if (!draftStillCurrent(threadKey, draft)) return null;
      if (response === "responded") {
        clearComposerDraftContent(threadKey);
        return null;
      }
    }

    // Resolve at send time because outbox delivery may be delayed.
    // Steering uses "auto" so an ended turn queues a run instead of restoring the draft.
    // An approval redirect must steer the waiting turn instead of queueing behind it.
    const activeTurnDefault = beforeDispatch !== undefined ? "steer" : followUpBehavior;
    const followUpAction = resolveComposerDispatchMode({
      running: activeThreadBusy && canSteerActiveTurn,
      alternateModifier: followUpOverride !== undefined && followUpOverride !== activeTurnDefault,
      activeTurnDefault,
    });
    const setupRunning = [selectedThreadActivityRun?.status, selectedThreadRuntime?.status].some(
      (status) => status === "preparing" || status === "starting",
    );
    const followUpDispatchMode =
      setupRunning || queuesModelChange
        ? "queue"
        : followUpAction === "auto"
          ? null
          : followUpAction === "queue"
            ? "queue"
            : "auto";

    // A redirect belongs to the approval it answers; the armed session waits for the next message.
    const freshContext = beforeDispatch === undefined && isFreshSessionPending(threadKey);
    const metadata = makeQueuedMessageMetadata();
    // A fresh session drops the context a compaction would summarize.
    const compactBeforeSend =
      !freshContext &&
      followUpDispatchMode === null &&
      selectedEnvironmentRuntime?.connectionState === "connected" &&
      selectedThreadProjection !== null &&
      serverConfig != null &&
      shouldCompactBeforeSend({
        projection: selectedThreadProjection.projection,
        visibleTurnItems: selectedThreadVisibleTurnItems,
        selection: modelSelection,
        providers: serverConfig.providers,
        settings: serverConfig.settings,
        text,
        threadIdle:
          !activeThreadBusy &&
          !runlessWorkActive &&
          !isCompacting &&
          selectedThreadQueuedMessages.length === 0,
        now: metadata.createdAt,
      });
    const messageId = MessageId.make(metadata.messageId);
    onWillEnqueue?.();
    clearThreadComposerError(threadKey);
    const enqueuePromise = enqueueThreadOutboxMessage({
      environmentId: selectedThreadShell.environmentId,
      threadId: selectedThreadShell.id,
      messageId,
      commandId: CommandId.make(metadata.commandId),
      text,
      attachments,
      context: draft.context,
      modelSelection,
      runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      ...(compactBeforeSend
        ? { compactBeforeSend, dispatchMode: "queue" as const }
        : followUpDispatchMode === null
          ? {}
          : { dispatchMode: followUpDispatchMode }),
      ...(freshContext ? { freshContext: true } : {}),
      createdAt: metadata.createdAt,
    });
    clearComposerDraftContent(threadKey, { deferAttachmentCleanup: true });
    if (freshContext) setFreshSessionPending(threadKey, false);
    enqueuePromise.then(
      () => scheduleUnusedComposerAttachmentCleanup(attachments),
      (error: unknown) => {
        // Restore with uncapped append; capped merge could drop attachments added during the failed write.
        void mergeComposerDraftContent(threadKey, {
          text,
          context: draft.context,
          attachments: [],
        });
        appendComposerDraftAttachments(threadKey, attachments, { allowOverflow: true });
        if (freshContext) setFreshSessionPending(threadKey, true);
        setThreadComposerError(
          threadKey,
          error instanceof Error ? error.message : "Failed to save the queued message.",
        );
      },
    );
    return messageId;
  };

  // Side chats do not nest or start from subagents, and need a server that forks them.
  const sideChatUnavailableReason = (() => {
    const serverConfig = selectedEnvironmentRuntime?.serverConfig;
    if (selectedThreadShell?.lineage.sideChat === true)
      return "Side chats cannot start side chats.";
    if (selectedThreadShell?.lineage.relationshipToParent === "subagent") {
      return "Subagent threads cannot start side chats.";
    }
    if (!selectedThreadShell || !serverConfig) {
      return "Side chats are not ready yet. Try again in a moment.";
    }
    if (serverConfig.environment.capabilities.sideChats !== true) {
      return "Update this environment's T3 Code server to use side chats.";
    }
    if (selectedThreadCreation !== null) return "Side chats start after the first message.";
    if (
      orchestrationV2WorktreePending(
        selectedThreadShell.worktreePath ?? null,
        selectedThreadProjection?.projection.runs ?? [],
      )
    ) {
      return "Available once the thread's worktree is set up.";
    }
    return null;
  })();

  const onChangeDraftMessage = (value: string) => {
    if (!selectedThreadShell) {
      return;
    }

    const threadKey = activeComposerDraftKey(selectedThreadShell);
    if (value !== "" && getComposerDraftSnapshot(threadKey).text === "") {
      input.machine?.lookForMac();
    }
    setComposerDraftText(threadKey, value);
  };

  const { onPickDraftMedia, onPickDraftFiles, onNativePasteImages, onNativePasteText } =
    useComposerAttachmentActions({
      draftKey: selectedThreadShell ? activeComposerDraftKey(selectedThreadShell) : null,
      serverConfig: selectedEnvironmentRuntime?.serverConfig,
    });

  const onRemoveDraftImage = (imageId: string) => {
    if (!selectedThreadShell) {
      return;
    }

    const threadKey = activeComposerDraftKey(selectedThreadShell);
    removeComposerDraftAttachment(threadKey, imageId);
  };

  return {
    handoffLabel: handoff?.label ?? null,
    isMoving,
    feedbackSubmissions,
    dismissFeedback,
    selectedThreadFeed,
    selectedThreadActivityRun,
    selectedThreadQueueCount,
    selectedThreadQueuedMessages,
    dispatchingQueuedMessageId,
    activeWorkStartedAt,
    runlessWorkActive,
    extensionStatuses: deriveProviderExtensionStatuses(
      selectedThreadProjection?.projection ?? null,
    ),
    providerSubagentStatus,
    isCompacting,
    composerDraftKey,
    followUpBehavior,
    canSteerActiveTurn,
    queueHeld,
    resumableRunId,
    queuedRunEdit,
    isSavingQueuedEdit,
    cancelQueuedRunEdit,
    onRemoveQueuedEditAttachment,
    modelSelection,
    pendingHandoff,
    canSwitchThreadProvider,
    runtimeMode,
    interactionMode,
    activeThreadBusy,
    interruptibleRunId,
    onChangeDraftMessage,
    onPickDraftMedia,
    onPickDraftFiles,
    onNativePasteImages,
    onNativePasteText,
    onRemoveDraftImage,
    onSendMessage,
    sideChatUnavailableReason,
  };
}
