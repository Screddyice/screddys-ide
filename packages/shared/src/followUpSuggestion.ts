/**
 * A follow-up prompt from the thread's goal and latest assistant reply. Used as composer
 * ghost text (Tab accepts it; it never sends) and as the baseline for iMessage self-prompts.
 */
export interface FollowUpSuggestionInput {
  readonly goal?: string | null;
  readonly title?: string | null;
  readonly lastAssistant?: string | null;
  readonly hasActivePlan?: boolean;
  readonly changedFiles?: boolean;
}

const DONE_SIGNAL =
  /\b(?:the (?:goal|task|request|work) is (?:done|complete|finished)|i(?:'ve| have) completed the (?:goal|task|request)|all (?:done|set)(?:\.|$)|this (?:completes|finishes) the (?:goal|task|request))\b/iu;

/** Phrase cues that the assistant is blocked on the user, even without a trailing "?". */
const USER_QUESTION_PHRASE =
  /(?:should i|do you want|can you confirm|which (?:one|option)|please (?:confirm|approve|sign in)|need(?:s)? you|waiting on you|your (?:password|approval|decision|ok))\b/iu;

const FENCED_CODE = /(```|~~~)[\s\S]*?(?:\1|$)/g;
const INLINE_CODE = /`[^`\n]*`?/g;
const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g;
const TRAILING_MARKDOWN = /[\s*_~)\]>"'\u201d\u2019]+$/u;

const FINISHED_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/** Drop fenced/inline code and unwrap links so a "?" in code is not a question to the user. */
function assistantProse(text: string): string {
  return text
    .replace(FENCED_CODE, "\n")
    .replace(INLINE_CODE, " ")
    .replace(MARKDOWN_LINK, "$1")
    .replace(TRAILING_MARKDOWN, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function looksLikeGoalComplete(text: string | null | undefined): boolean {
  if (!text) return false;
  return DONE_SIGNAL.test(text.replace(/\s+/g, " ").trim());
}

export function looksLikeUserQuestion(text: string | null | undefined): boolean {
  if (!text) return false;
  const prose = assistantProse(text);
  if (!prose) return false;
  if (prose.endsWith("?") || prose.endsWith("\uff1f")) return true;
  return USER_QUESTION_PHRASE.test(prose);
}

export function threadHasAssistantAnswer(text: string | null | undefined): boolean {
  return Boolean(text?.replace(/\s+/g, " ").trim());
}

export function isFinishedRunStatus(status: string | null | undefined): boolean {
  return status != null && FINISHED_RUN_STATUSES.has(status);
}

export interface ThreadNeedsYouInput {
  readonly lastAssistantText?: string | null;
  readonly pendingBlockingRequest?: boolean;
  readonly status?: string | null;
  readonly hasActionableProposedPlan?: boolean;
  /** A turn finished (completed, failed, interrupted, cancelled, or rolled back). */
  readonly runFinished?: boolean;
  readonly providerGoalBlocked?: boolean;
}

/**
 * The chat is waiting on the user: a question, a blocking request, a plan to approve,
 * a blocked goal, or a finished turn that never produced an answer.
 * Goal-done and waiting-on-user detection live here so settlement, the thread list,
 * and iMessage self-prompting share one rule.
 */
export function threadNeedsYou(input: ThreadNeedsYouInput): boolean {
  if (input.pendingBlockingRequest === true) return true;
  if (input.status === "waiting") return true;
  if (input.hasActionableProposedPlan === true) return true;
  if (input.providerGoalBlocked === true) return true;
  if (looksLikeUserQuestion(input.lastAssistantText)) return true;
  // `undefined` means the last reply was not loaded, so it cannot count as "no answer".
  if (
    input.runFinished === true &&
    input.lastAssistantText !== undefined &&
    !threadHasAssistantAnswer(input.lastAssistantText)
  ) {
    return true;
  }
  return false;
}

function clip(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** Pull a concrete next action out of the latest reply, when one is clearly stated. */
export function extractNextAction(text: string | null | undefined): string | null {
  if (!text) return null;
  const patterns = [
    /(?:next(?: up| step)?(?: is| I'll| I will|:)|I(?:'ll| will) next)\s+([^\n]+)/iu,
    /(?:remaining|todo|to do)\s*:\s*([^\n]+)/iu,
    /^(?:[-*]|\d+[.)])\s+(\S[^\n]+)$/mu,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const action = match?.[1]?.replace(/\s+/g, " ").trim().replace(/[.]+$/, "");
    if (action && action.length >= 8 && !looksLikeUserQuestion(action)) return clip(action, 180);
  }
  return null;
}

function goalLabel(input: FollowUpSuggestionInput): string | null {
  const goal = input.goal?.trim();
  if (goal) return clip(goal, 200);
  const title = input.title?.trim();
  return title ? clip(title, 200) : null;
}

/**
 * The sentence shown in an empty composer, or the baseline an iMessage thread would send itself.
 * Returns null when there is nothing useful to offer (including when the assistant is asking
 * the user a question — the user should answer in their own words).
 */
export function followUpSuggestion(input: FollowUpSuggestionInput): string | null {
  if (input.hasActivePlan) return "Walk me through the first step of the plan.";
  if (looksLikeUserQuestion(input.lastAssistant)) return null;
  if (looksLikeGoalComplete(input.lastAssistant)) return null;
  const action = extractNextAction(input.lastAssistant);
  const goal = goalLabel(input);
  if (action && goal) return `Continue toward this goal: ${goal}. Next, ${action}.`;
  if (action) return `Continue with this next step: ${action}.`;
  if (goal) {
    return `Continue toward this goal: ${goal}. Take the next concrete step based on your last reply, and say when the goal is done.`;
  }
  if (input.changedFiles) return "Review the changes and verify that they work.";
  if (input.lastAssistant?.trim()) return "What should I do next based on this?";
  return null;
}
