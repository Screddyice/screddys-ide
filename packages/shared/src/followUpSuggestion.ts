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

const USER_QUESTION =
  /(?:\?|should i|do you want|can you confirm|which (?:one|option)|please (?:confirm|approve|sign in)|need(?:s)? you|waiting on you|your (?:password|approval|decision|ok))\b/iu;

export function looksLikeGoalComplete(text: string | null | undefined): boolean {
  if (!text) return false;
  return DONE_SIGNAL.test(text.replace(/\s+/g, " ").trim());
}

export function looksLikeUserQuestion(text: string | null | undefined): boolean {
  if (!text) return false;
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.endsWith("?")) return true;
  return USER_QUESTION.test(trimmed);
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
