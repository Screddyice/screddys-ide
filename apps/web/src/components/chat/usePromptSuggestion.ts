import type {
  ScopedThreadRef,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, OrchestrationV2Run, RunId } from "@t3tools/contracts";
import { followUpSuggestion } from "@t3tools/shared/followUpSuggestion";
import { useSyncExternalStore } from "react";

import type { TimelineEntry } from "../../session-logic";
import type { Thread } from "../../types";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useAssistantMessageText, useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { announcedRun } from "./threadActivityAnnouncement";

// Dismissed suggestions, keyed by environment and run, shared by every mounted composer and kept
// across remounts. Run ids derive from thread ids, which can repeat across environments.
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readDismissed = () => dismissedKeys;
const dismissKey = (environmentId: EnvironmentId, runId: RunId) => `${environmentId}\u0000${runId}`;

/**
 * The suggestion while the run that produced it is the thread's latest completed run. A message
 * promoted to Steer leaves its queued run cancelled before it started, still the latest run, so
 * the comparison skips to the last run that ran. Detail can lag the shell, so it skips only once
 * the runs include that cancelled run.
 */
function completedRunForSuggestion(
  latestRun: Thread["latestRun"] | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
): RunId | null {
  const run = announcedRun(latestRun ?? null, runs);
  const skippedUnseenRun =
    latestRun != null &&
    run?.runId !== latestRun.runId &&
    !runs.some(
      (candidate) =>
        candidate.id === latestRun.runId &&
        candidate.status === "cancelled" &&
        candidate.startedAt === null,
    );
  return !skippedUnseenRun && run?.status === "completed" ? run.runId : null;
}

export function offeredPromptSuggestion<Suggestion extends { readonly runId: RunId }>(
  suggestion: Suggestion | null | undefined,
  latestRun: Thread["latestRun"] | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
): Suggestion | null {
  return suggestion && suggestion.runId === completedRunForSuggestion(latestRun, runs)
    ? suggestion
    : null;
}

function firstMarkdownStep(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  const match = /^(?:[-*]|\d+[.)])\s+(\S[^\n]+)$/mu.exec(markdown);
  const step = match?.[1]?.replace(/\s+/g, " ").trim();
  return step && step.length >= 8 ? step : null;
}

/** Choose a follow-up from the run's visible results without making another model request. */
function lastCompletedAssistantItemId(
  runId: RunId,
  visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): string | undefined {
  const items = [...visibleTurnItems].reverse();
  const match =
    items.find(
      ({ item }) => item.runId === runId && item.type === "assistant_message" && !item.streaming,
    ) ?? items.find(({ item }) => item.type === "assistant_message" && !item.streaming);
  return match?.item.id;
}

export function localPromptSuggestion(
  runId: RunId,
  timeline: ReadonlyArray<TimelineEntry>,
  visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>,
  thread?: Pick<Thread, "title" | "goal">,
  waitingOnUser = false,
  assistantText?: string | null,
): string | null {
  const files: string[] = [];
  let hasActivePlan = false;
  let firstPlanStep: string | null = null;
  for (const entry of timeline) {
    if (
      entry.kind === "proposed-plan" &&
      entry.proposedPlan.runId === runId &&
      entry.proposedPlan.status === "active"
    ) {
      hasActivePlan = true;
      firstPlanStep = firstMarkdownStep(entry.proposedPlan.planMarkdown) ?? firstPlanStep;
    }
    if (
      entry.kind === "work" &&
      entry.entry.runId === runId &&
      entry.entry.toolLifecycleStatus === "completed" &&
      (entry.entry.changedFiles?.length ?? 0) > 0
    ) {
      files.push(...(entry.entry.changedFiles ?? []));
    }
  }
  const items = [...visibleTurnItems].reverse();
  const lastAssistant =
    items.find(
      ({ item }) => item.runId === runId && item.type === "assistant_message" && !item.streaming,
    ) ?? items.find(({ item }) => item.type === "assistant_message" && !item.streaming);
  let lastAssistantText = assistantText ?? assistantMessageText(lastAssistant?.item);
  const lastUser =
    items.find(({ item }) => item.runId === runId && item.type === "user_message") ??
    items.find(({ item }) => item.type === "user_message");
  let lastUserPrompt =
    lastUser && lastUser.item.type === "user_message" ? lastUser.item.text : null;
  if (lastAssistantText == null || lastUserPrompt == null) {
    const messages = [...timeline].reverse().filter((entry) => entry.kind === "message");
    if (lastAssistantText == null) {
      const assistant =
        messages.find(
          (entry) =>
            entry.kind === "message" &&
            entry.message.role === "assistant" &&
            !entry.message.streaming &&
            entry.message.runId === runId,
        ) ??
        messages.find(
          (entry) =>
            entry.kind === "message" &&
            entry.message.role === "assistant" &&
            !entry.message.streaming,
        );
      lastAssistantText = assistant && assistant.kind === "message" ? assistant.message.text : null;
    }
    if (lastUserPrompt == null) {
      const user =
        messages.find(
          (entry) =>
            entry.kind === "message" &&
            entry.message.role === "user" &&
            entry.message.runId === runId,
        ) ?? messages.find((entry) => entry.kind === "message" && entry.message.role === "user");
      lastUserPrompt = user && user.kind === "message" ? user.message.text : null;
    }
  }
  return followUpSuggestion({
    goal: thread?.goal?.objective ?? null,
    title: thread?.title ?? null,
    lastAssistant: lastAssistantText,
    lastUserPrompt,
    hasActivePlan,
    firstPlanStep,
    files,
    changedFiles: files.length > 0,
    waitingOnUser,
  });
}

// The structure snapshot drops assistant text so a streaming reply does not
// invalidate every reader. Rows that still carry it, including the unit
// fixtures, can fill the local fallback.
function assistantMessageText(
  item: ThreadStructureVisibleTurnItem["item"] | undefined,
): string | null {
  if (item?.type !== "assistant_message" || !("text" in item)) return null;
  return typeof item.text === "string" ? item.text : null;
}

/**
 * Follow-up for the latest completed run, preferring an opted-in provider prediction.
 */
export function usePromptSuggestion({
  enabled,
  environmentId,
  thread,
  threadRef,
  latestRun,
  runs,
  timeline,
  visibleTurnItems,
}: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly thread: Thread | undefined;
  readonly threadRef?: ScopedThreadRef | null;
  readonly latestRun: Thread["latestRun"];
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly timeline: ReadonlyArray<TimelineEntry>;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
}): { readonly suggestion: string | null; readonly dismiss: () => void } {
  // Servers without the setting decode it as missing, which keeps suggestions on.
  const serverAllowsSuggestions =
    useServerConfigs().get(environmentId)?.settings.followUpSuggestionsEnabled !== false;
  const active = enabled && serverAllowsSuggestions;
  // Tab is the only way to accept one, so skip devices with no mouse or trackpad at all.
  const hasFinePointer = useMediaQuery("(any-pointer: fine)");
  // The server drafts this on a capable model after the turn. The labs flag only gates the
  // thread provider's own sample. An empty result keeps the local sentence.
  const { data } = useEnvironmentQuery(
    // A local draft has no run, and so no suggestion, until its first send.
    active && hasFinePointer && thread && latestRun
      ? orchestrationEnvironment.v2.promptSuggestion({
          environmentId,
          input: { threadId: thread.id },
        })
      : null,
  );
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed);
  const runId = active && hasFinePointer ? completedRunForSuggestion(latestRun, runs) : null;
  const key = runId === null ? null : dismissKey(environmentId, runId);
  const assistantItemId =
    runId === null ? undefined : lastCompletedAssistantItemId(runId, visibleTurnItems);
  // Structure turn items omit assistant text so streaming does not rerender the composer.
  // Read it only once the run is complete, when a suggestion can be shown.
  const liveAssistantText = useAssistantMessageText(
    runId !== null && assistantItemId !== undefined ? (threadRef ?? null) : null,
    assistantItemId,
  );
  const providerText = offeredPromptSuggestion(data, latestRun, runs)?.text.trim();
  return {
    suggestion:
      runId !== null && key !== null && !dismissed.has(key)
        ? providerText ||
          localPromptSuggestion(runId, timeline, visibleTurnItems, thread, false, liveAssistantText)
        : null,
    dismiss: () => {
      if (key === null) return;
      dismissedKeys = new Set(dismissedKeys).add(key);
      for (const listener of listeners) listener();
    },
  };
}
