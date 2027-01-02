import {
  type CarriedFiles,
  type PersonalRouting,
  chatCanMove,
  carryConversation,
  folderOf,
  type MachineLink,
  returnThread,
} from "@t3tools/client-runtime/state/device-routing";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  type GitTakeOverWorkInput,
  type GitTakeOverWorkResult,
  type ModelSelection,
  type ScopedThreadRef,
  type ServerConfig,
  ThreadId,
} from "@t3tools/contracts";
import { hasExcludedName } from "@t3tools/shared/crossMachineWork";

import { isModelSelectionUnavailable } from "../lib/modelOptions";
import { scopedThreadKey } from "../lib/scopedEntities";
import type { ComposerDraft } from "./use-composer-drafts";
import { uuidv4 } from "../lib/uuid";
import type { QueuedThreadCreation } from "./thread-outbox-model";

export interface MachineMove {
  readonly target: EnvironmentProject;
  readonly label: string;
  readonly conversationOnly?: boolean;
  readonly routing?: PersonalRouting;
  readonly config: ServerConfig | null;
  /** Names whose work stays on its machine, from both machines. */
  readonly excluded: readonly string[];
  readonly links: readonly MachineLink[];
  readonly threads: readonly EnvironmentThreadShell[];
}

type PreparedMove =
  /** Nothing may be sent; the draft stays and the user sees why. */
  | { readonly stop: string }
  | {
      readonly destination: ScopedThreadRef;
      readonly text: string;
      readonly creation?: QueuedThreadCreation;
      /** Why the unfinished files are not there, when only the conversation could move. */
      readonly filesStayed: string | null;
    };

// A retry must name the same new thread, or every lost answer would leave a worktree behind.
const newThreadIds = new Map<string, ThreadId>();

/** Files, picked context and commands belong to one machine, so only words can move. */
export const isPlainText = (draft: Pick<ComposerDraft, "attachments" | "context" | "text">) =>
  draft.attachments.length === 0 &&
  (draft.context?.records.length ?? 0) === 0 &&
  !draft.text.trimStart().startsWith("/");

/** Brings the work over first, so a message is only ever sent to a machine that is ready for it. */
export async function prepareMachineMove(input: {
  readonly move: MachineMove;
  readonly thread: EnvironmentThreadShell;
  readonly messages: Parameters<typeof carryConversation>[0]["messages"];
  readonly text: string;
  readonly modelSelection: ModelSelection;
  readonly hasQueuedMessages: (thread: ScopedThreadRef) => boolean;
  /** Null when the request itself failed. */
  readonly takeOver: (input: GitTakeOverWorkInput) => Promise<GitTakeOverWorkResult | null>;
}): Promise<PreparedMove> {
  const { move, thread } = input;
  const { target, label, config } = move;
  const returning = returnThread(thread, target, move.links, move.threads);
  if ("stop" in returning) return returning;
  const isFolder = folderOf(target) !== null;
  // The other machine judged the thread after its last reply, so it has not seen this message.
  const texts = [input.text, ...input.messages.map((message) => message.text)];
  if (
    (move.conversationOnly &&
      !chatCanMove(move.excluded, thread.title, input.messages, input.text)) ||
    (isFolder && hasExcludedName(move.excluded, texts))
  ) {
    return { stop: "This conversation mentions work that never moves between machines." };
  }
  const { instanceId, model } = input.modelSelection;
  const provider = config?.providers.find((candidate) => candidate.instanceId === instanceId);
  if (
    !provider?.models.some((candidate) => candidate.slug === model) ||
    isModelSelectionUnavailable(config, input.modelSelection, target.id)
  ) {
    return { stop: `${model} is not available on the ${label}. Choose another model first.` };
  }
  if (
    !provider.installed ||
    provider.availability === "unavailable" ||
    provider.auth.status === "unauthenticated"
  ) {
    return { stop: `The agent for ${model} is not installed or signed in on the ${label}.` };
  }
  const carry = (files: CarriedFiles) =>
    carryConversation({
      messages: input.messages,
      request: input.text,
      files,
      returning: returning.threadId !== null,
    });
  if (carry(true) === null) {
    return { stop: "This conversation has not loaded on your phone yet, so it can't move." };
  }

  const sourceKey = scopedThreadKey(thread.environmentId, thread.id);
  const threadId = returning.threadId ?? newThreadIds.get(sourceKey) ?? ThreadId.make(uuidv4());
  if (returning.threadId === null) newThreadIds.set(sourceKey, threadId);
  const destination = { environmentId: target.environmentId, threadId };
  if (input.hasQueuedMessages(destination)) {
    return { stop: `The thread on the ${label} still has messages waiting to send.` };
  }

  const repositories = thread.folderWork?.saved.map((saved) => saved.repository) ?? [];
  let work: GitTakeOverWorkResult = {
    status: "skipped",
    reason: `The ${label} needs a newer version of Screddy to take over files.`,
  };
  if (isFolder && repositories.length === 0) {
    work = { status: "folder", opened: [], stayed: [] };
  } else if (!move.conversationOnly && config?.environment.capabilities.workTakeover === true) {
    const result = await input.takeOver({
      projectId: target.id,
      from: thread.id,
      threadId,
      ...(isFolder ? { repositories } : {}),
    });
    if (result === null) {
      return { stop: `The ${label} could not fetch this thread's work. Try again in a moment.` };
    }
    work = result;
  }
  if (work.status === "stopped") {
    const here = label === "Mac" ? "Cloud" : "Mac";
    return { stop: `${work.reason} To go on where you are, choose Always ${here}.` };
  }
  const stayed = [
    ...(thread.folderWork?.left ?? []),
    ...(work.status === "folder" ? work.stayed : isFolder ? repositories : []),
  ];
  const files: CarriedFiles = isFolder
    ? { opened: work.status === "folder" ? work.opened : [], stayed }
    : work.status === "received" || work.status === "current";
  const text = carry(move.conversationOnly ? false : files)!;
  const filesStayed = move.conversationOnly
    ? null
    : work.status === "skipped"
      ? work.reason
      : work.status === "missing"
        ? "No backup of this thread's files was found."
        : stayed.length > 0
          ? `Files in ${stayed.join(", ")} did not move.`
          : null;
  newThreadIds.delete(sourceKey);
  if (returning.threadId !== null) return { destination, text, filesStayed };
  const opened = work.status === "received" ? work : null;
  return {
    destination,
    text,
    filesStayed,
    creation: {
      projectId: target.id,
      projectTitle: target.title,
      projectCwd: target.workspaceRoot,
      threadTitle: thread.title,
      workspaceMode: "local",
      branch: opened?.branch ?? null,
      worktreePath: opened?.worktreePath ?? null,
    },
  };
}
