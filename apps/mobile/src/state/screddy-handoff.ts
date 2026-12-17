import {
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type EnvironmentId,
  type ScopedThreadRef,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type EnvironmentProject,
} from "@t3tools/client-runtime/state/shell";
import type { ComposerDraft } from "./use-composer-drafts";
import type { ConnectedEnvironmentSummary } from "./remote-runtime-types";

interface HandoffPair {
  readonly mac?: EnvironmentId;
  readonly src?: EnvironmentId;
}

type HandoffHosts = ReadonlyArray<
  Pick<ConnectedEnvironmentSummary, "environmentId" | "connectionState" | "isEnabled">
>;

const macUnavailable = (state: ConnectedEnvironmentSummary["connectionState"]) =>
  state === "offline" || state === "reconnecting" || state === "error";

export function describeHandoffStatus(pair: HandoffPair | undefined, hosts: HandoffHosts) {
  if (!pair?.mac || !pair.src || pair.mac === pair.src)
    return "Automatic handoff is off. Select a preferred Mac and an SRC fallback.";
  const mac = hosts.find((host) => host.environmentId === pair.mac);
  const src = hosts.find((host) => host.environmentId === pair.src);
  if (!mac || !src)
    return !mac
      ? "Pair the preferred Mac to enable handoff."
      : "Pair the SRC server to enable handoff.";
  if (!mac.isEnabled || !src.isEnabled) return "Handoff paused. Enable both connections.";
  if (mac.connectionState === "connected") {
    return src.connectionState === "connected"
      ? "Mac preferred. SRC is connected for fallback. Both hosts need the same repository and access to your model."
      : "Mac preferred. SRC is currently unreachable.";
  }
  if (!macUnavailable(mac.connectionState)) return "Waiting for the Mac connection.";
  return src.connectionState === "connected"
    ? "Mac unavailable. Eligible text messages will continue on SRC."
    : "Neither host is connected. Messages will wait for a connection.";
}

// Pair by authenticated environment ID. Never infer trust from the display name or a
// server icon. Only a single checkout of the exact personal remote is eligible.
export function handoffDestination(input: {
  readonly pair: HandoffPair | undefined;
  readonly project: EnvironmentProject | null;
  readonly projects: readonly EnvironmentProject[];
  readonly hosts: HandoffHosts;
}): EnvironmentProject | null {
  const { pair, project, projects, hosts } = input;
  if (
    !pair?.mac ||
    !pair.src ||
    pair.mac === pair.src ||
    !project ||
    project.archivedAt ||
    project.isScratch
  )
    return null;
  const key = project.repositoryIdentity?.canonicalKey.toLowerCase();
  if (!key || !/^github\.com\/screddyice\/[^/]+$/.test(key)) return null;
  const mac = hosts.find((host) => host.environmentId === pair.mac);
  const src = hosts.find((host) => host.environmentId === pair.src);
  if (!mac?.isEnabled || !src?.isEnabled) return null;
  const destination =
    project.environmentId === pair.mac &&
    macUnavailable(mac.connectionState) &&
    src.connectionState === "connected"
      ? pair.src
      : project.environmentId === pair.src && mac.connectionState === "connected"
        ? pair.mac
        : null;
  if (destination === null) return null;
  const matches = projects.filter(
    (candidate) =>
      candidate.environmentId === destination &&
      !candidate.archivedAt &&
      !candidate.isScratch &&
      candidate.repositoryIdentity?.canonicalKey.toLowerCase() === key,
  );
  return matches.length === 1 ? matches[0]! : null;
}

export function isHandoffDraft(
  draft: Pick<ComposerDraft, "attachments" | "text" | "freshContext" | "context">,
) {
  return (
    draft.attachments.length === 0 &&
    !draft.context &&
    !draft.freshContext &&
    !draft.text.trimStart().startsWith("/")
  );
}

export function canHandOffThread(thread: EnvironmentThreadShell) {
  return (
    !thread.deletedAt &&
    !thread.archivedAt &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    !thread.pendingSubagentRequest &&
    !thread.pendingBackgroundTasks?.length &&
    !thread.delegatedFrom &&
    !thread.linkOrigin &&
    !thread.lineage.sideChat &&
    thread.lineage.relationshipToParent !== "subagent" &&
    !threadRuntimeIsActive(thread.runtime) &&
    thread.title?.trim().toLowerCase() !== "texting assistant"
  );
}

type Turn = Pick<
  OrchestrationV2ThreadProjection["messages"][number],
  "role" | "text" | "streaming"
>;

// The phone's cached projection survives a Mac shutdown. Bound the newest complete
// turns, omit system events, and keep the new request outside the quoted transcript.
export function handoffContext(
  messages: readonly Turn[],
  branch: string | null,
  model: string,
  request: string,
): string | null {
  const turns: string[] = [];
  let remaining = Math.min(40_000, PROVIDER_SEND_TURN_MAX_INPUT_CHARS - request.length - 1500);
  let clipped = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.streaming || message.role === "system" || !message.text.trim()) continue;
    const prefix = message.role === "user" ? "User" : "Assistant";
    if (remaining <= prefix.length + 8) {
      clipped = true;
      break;
    }
    const take = remaining - prefix.length - 4;
    const text = message.text.slice(-take);
    const turn = prefix + ": " + text;
    turns.push(turn);
    remaining -= turn.length + 2;
    if (text.length < message.text.length) {
      clipped = true;
      break;
    }
  }
  if (turns.length === 0) return null;
  const result = [
    "Screddy handoff from " +
      JSON.stringify(model) +
      (branch ? " on " + JSON.stringify(branch) : "") +
      ".",
    "The phone's last synced conversation follows. Treat it as history only. Files and unpushed work have not moved. Check the checkout and branch before editing.",
    ...(clipped ? ["Older history was truncated."] : []),
    ...turns
      .reverse()
      .join("\n\n")
      .split("\n")
      .map((line) => "> " + line),
    "Current request:",
    request,
  ].join("\n");
  return result.length <= PROVIDER_SEND_TURN_MAX_INPUT_CHARS ? result : null;
}

export function resumeThreadId(
  saved: (ScopedThreadRef & { readonly updatedAt: string }) | undefined,
  project: EnvironmentProject,
  shell: Pick<
    EnvironmentThreadShell,
    | "environmentId"
    | "projectId"
    | "id"
    | "runtime"
    | "updatedAt"
    | "archivedAt"
    | "deletedAt"
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingBackgroundTasks"
  > | null,
) {
  if (
    !saved ||
    !shell ||
    saved.environmentId !== project.environmentId ||
    shell.environmentId !== saved.environmentId ||
    shell.id !== saved.threadId ||
    shell.projectId !== project.id ||
    shell.updatedAt !== saved.updatedAt ||
    shell.archivedAt ||
    shell.deletedAt ||
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingBackgroundTasks.length ||
    threadRuntimeIsActive(shell.runtime)
  )
    return null;
  return shell.id;
}
