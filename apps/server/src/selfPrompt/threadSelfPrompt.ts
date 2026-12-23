/**
 * Pure decisions for self-prompting in Auto threads: after a turn finishes,
 * continue toward the stated goal, stop when the goal is met or Shawn is needed,
 * and cap loops that are not making progress. Standard threads never auto-send;
 * they only use followUpSuggestion as Tab-to-accept ghost text.
 */
import type { ThreadPromptMode } from "@t3tools/contracts";
import {
  followUpSuggestion,
  looksLikeGoalComplete,
  looksLikeUserQuestion,
  sameFollowUp,
} from "@t3tools/shared/followUpSuggestion";

import { sha } from "./SelfPromptCore.ts";

const TEXTING_ASSISTANT_TITLE = "Texting assistant";
const DEFAULT_TURN_CAP = 8;
const SELF_PROMPT_MESSAGE_PREFIX = "self-prompt:";

/** Same family of internal-check titles the iMessage bridge skips, kept here so this module does not import the bridge. */
const INTERNAL_TITLE_PATTERNS = [
  /\btool check\b/iu,
  /\binstall check\b/iu,
  /\bsession check\b/iu,
  /\bauto[ -]?tests?\b/iu,
  /\bcanar(?:y|ies)\b/iu,
  /\bprobes?\b/iu,
  /\bsmoke[ -]?(?:tests?|checks?)\b/iu,
  /\bhealth[ -]?checks?\b/iu,
  /\bmemsync probe\b/iu,
  /\bcorpus tool\b/iu,
  /\bjev tool\b/iu,
  /\bdelegated count\b/iu,
  /^\s*texting assistant\s*$/iu,
  /texting assistant check\s*$/iu,
  /^\s*SCR-\d+\s*$/iu,
];

const OPEN_LEDGER_STATUSES = new Set(["queued", "running", "waiting_on_shawn", "blocked", "done"]);

export type ContinuationAction = "continue" | "done" | "blocked" | "cap" | "no_progress" | "skip";

export interface ContinuationInput {
  readonly title: string;
  readonly goal: string | null;
  readonly status: string;
  readonly pendingBlockingRequest: boolean;
  readonly settled: boolean;
  readonly snoozed: boolean;
  readonly archived: boolean;
  readonly mode: ThreadPromptMode;
  readonly ledgerTaskDone: boolean;
  readonly providerGoalComplete: boolean;
  readonly lastAssistantText: string | null;
  readonly previousAssistantText?: string | null;
  readonly consecutiveSelfPrompts: number;
  readonly recentSelfPromptShas: readonly string[];
  readonly turnCap?: number;
  readonly hasActivePlan?: boolean;
  readonly firstPlanStep?: string | null;
  readonly lastUserPrompt?: string | null;
  readonly changedFiles?: boolean | readonly string[];
  readonly files?: readonly string[];
  readonly errors?: readonly string[];
}

export interface ContinuationDecision {
  readonly action: ContinuationAction;
  readonly reason: string;
  readonly baseline?: string;
  /** Plain-language text for Shawn when the thread is blocked or hit a cap. Never includes ids or paths. */
  readonly notify?: string;
}

export function isTextingAssistantTitle(title: string): boolean {
  return title.trim().toLowerCase() === TEXTING_ASSISTANT_TITLE.toLowerCase();
}

export function isInternalThreadTitle(title: string): boolean {
  const name = title.trim();
  return INTERNAL_TITLE_PATTERNS.some((pattern) => pattern.test(name));
}

export function isSelfPromptMessageId(messageId: string): boolean {
  return messageId.startsWith(SELF_PROMPT_MESSAGE_PREFIX);
}

export function selfPromptCommandId(threadId: string, runId: string): string {
  return `${SELF_PROMPT_MESSAGE_PREFIX}${threadId}:${runId}`;
}

/** Open or recently linked work in the iMessage task ledger, keyed by thread id. */
export interface ImessageLedgerOrigin {
  readonly threadIds: ReadonlySet<string>;
  readonly goals: ReadonlyMap<string, string>;
  readonly doneIds: ReadonlySet<string>;
}

export function parseImessageLedgerOrigins(raw: unknown): ImessageLedgerOrigin {
  const threadIds = new Set<string>();
  const goals = new Map<string, string>();
  const doneIds = new Set<string>();
  if (raw === null || typeof raw !== "object") return { threadIds, goals, doneIds };
  const tasks = (raw as { tasks?: unknown }).tasks;
  if (!Array.isArray(tasks)) return { threadIds, goals, doneIds };
  for (const task of tasks) {
    if (task === null || typeof task !== "object") continue;
    const record = task as Record<string, unknown>;
    const threadId = typeof record.threadId === "string" ? record.threadId.trim() : "";
    if (!threadId) continue;
    const status = typeof record.status === "string" ? record.status : "queued";
    if (!OPEN_LEDGER_STATUSES.has(status) && status !== "cancelled" && status !== "abandoned") {
      // Unknown statuses still count as origin so a newer ledger field cannot hide a text-origin thread.
    }
    threadIds.add(threadId);
    const sourceText = typeof record.sourceText === "string" ? record.sourceText.trim() : "";
    const title = typeof record.title === "string" ? record.title.trim() : "";
    const goal = sourceText && sourceText !== title ? sourceText : title;
    if (goal) goals.set(threadId, goal.slice(0, 800));
    if (status === "done") doneIds.add(threadId);
  }
  return { threadIds, goals, doneIds };
}

export function countTrailingSelfPrompts(messageIds: readonly string[]): number {
  let count = 0;
  for (let index = messageIds.length - 1; index >= 0; index -= 1) {
    const id = messageIds[index];
    if (!id || !isSelfPromptMessageId(id)) break;
    count += 1;
  }
  return count;
}

function assistantLooksStuck(current: string | null, previous: string | null | undefined): boolean {
  if (!current || !previous) return false;
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 400).toLowerCase();
  const left = normalize(current);
  const right = normalize(previous);
  return left.length >= 40 && left === right;
}

function notifyFor(title: string, kind: "blocked" | "cap" | "no_progress"): string {
  const name = title.trim() || "that work";
  if (kind === "blocked") {
    return `${name} is waiting on you. Please check the chat and send what's needed so it can continue.`;
  }
  if (kind === "cap") {
    return `${name} stopped after several automatic follow-ups with no new instruction from you. Open the chat if you want it to keep going.`;
  }
  return `${name} stopped because it was repeating the same follow-up without making progress. Open the chat if you want it to keep going.`;
}

/** The thread's own choice wins; without one, only work texted in from iMessage prompts itself. */
export function selfPromptMode(
  chosen: ThreadPromptMode | undefined,
  isImessageOrigin: boolean,
): ThreadPromptMode {
  return chosen ?? (isImessageOrigin ? "auto" : "standard");
}

const TERMINAL_STATUSES = new Set(["completed", "failed", "waiting", "interrupted"]);
const BUSY_STATUSES = new Set(["preparing", "queued", "starting", "running"]);

export function decideContinuation(input: ContinuationInput): ContinuationDecision {
  if (input.mode === "standard") {
    return {
      action: "skip",
      reason: "standard threads only offer Tab suggestions and never auto-send",
    };
  }
  if (isTextingAssistantTitle(input.title) || isInternalThreadTitle(input.title)) {
    return {
      action: "skip",
      reason: "texting-assistant and internal check chats are not self-prompted",
    };
  }
  if (input.archived || input.settled || input.snoozed) {
    return { action: "skip", reason: "the chat is archived, settled or snoozed" };
  }
  if (BUSY_STATUSES.has(input.status)) {
    return { action: "skip", reason: "the chat is still running" };
  }
  if (input.status === "idle" || !TERMINAL_STATUSES.has(input.status)) {
    return { action: "skip", reason: "no finished turn to continue from" };
  }
  if (
    input.ledgerTaskDone ||
    input.providerGoalComplete ||
    looksLikeGoalComplete(input.lastAssistantText)
  ) {
    return { action: "done", reason: "the stated goal is complete" };
  }
  if (
    input.pendingBlockingRequest ||
    input.status === "waiting" ||
    looksLikeUserQuestion(input.lastAssistantText)
  ) {
    return {
      action: "blocked",
      reason: "the chat needs a decision or information from you",
      notify: notifyFor(input.title, "blocked"),
    };
  }
  const cap = input.turnCap ?? DEFAULT_TURN_CAP;
  if (input.consecutiveSelfPrompts >= cap) {
    return {
      action: "cap",
      reason: `reached the ${cap}-turn automatic follow-up cap`,
      notify: notifyFor(input.title, "cap"),
    };
  }
  if (assistantLooksStuck(input.lastAssistantText, input.previousAssistantText)) {
    return {
      action: "no_progress",
      reason: "the automatic follow-up would repeat without progress",
      notify: notifyFor(input.title, "no_progress"),
    };
  }
  const suggestion = followUpSuggestion({
    goal: input.goal,
    title: input.title,
    lastAssistant: input.lastAssistantText,
    hasActivePlan: input.hasActivePlan,
    firstPlanStep: input.firstPlanStep,
    changedFiles: input.changedFiles,
    files: input.files,
    errors: input.errors,
    waitingOnUser: input.pendingBlockingRequest || input.status === "waiting",
    runFailed: input.status === "failed" || input.status === "interrupted",
  });
  if (!suggestion) {
    return { action: "skip", reason: "no concrete next action to send" };
  }
  if (input.lastUserPrompt && sameFollowUp(suggestion, input.lastUserPrompt)) {
    if (input.recentSelfPromptShas.includes(sha(suggestion))) {
      return {
        action: "no_progress",
        reason: "the automatic follow-up would repeat without progress",
        notify: notifyFor(input.title, "no_progress"),
      };
    }
    return { action: "skip", reason: "the last prompt already asked for this action" };
  }
  const baseline = suggestion;
  if (input.recentSelfPromptShas.includes(sha(baseline))) {
    return {
      action: "no_progress",
      reason: "the automatic follow-up would repeat without progress",
      notify: notifyFor(input.title, "no_progress"),
    };
  }
  return { action: "continue", reason: "the goal is still open", baseline };
}
