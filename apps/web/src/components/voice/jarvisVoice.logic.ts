import type { MissionControlThreadStatus } from "../MissionControl.logic";

/** The chat the iMessage bridge opens for you; Jarvis talks to the same one. */
const TEXTING_ASSISTANT_TITLE = "Texting assistant";

interface AssistantCandidate {
  readonly title: string;
  readonly archivedAt: unknown;
  readonly deletedAt: unknown;
}

/**
 * The iMessage bridge titles every chat it makes for your texts "Texting assistant", including
 * the new one after a model switch. That chat is private, so work lists and counts leave it out.
 */
export function isTextingAssistantThread(thread: { readonly title: string }): boolean {
  return thread.title.trim().toLowerCase() === TEXTING_ASSISTANT_TITLE.toLowerCase();
}

/** The newest live "Texting assistant" chat; `threads` comes newest first. */
export function findTextingAssistant<T extends AssistantCandidate>(
  threads: readonly T[],
): T | undefined {
  return threads.find(
    (thread) =>
      thread.title === TEXTING_ASSISTANT_TITLE &&
      thread.archivedAt === null &&
      thread.deletedAt === null,
  );
}

export interface JarvisAvailability {
  /** A new voice turn can be sent now. */
  readonly canStart: boolean;
  /** The chat waits on an approval or an answer, so voice pauses. */
  readonly needsAttention: boolean;
  /** What to show under the core when voice is off. */
  readonly note: string;
}

/** Whether Jarvis can talk to the assistant chat, given that chat's status. */
export function jarvisAvailability(status: MissionControlThreadStatus | null): JarvisAvailability {
  switch (status) {
    case null:
      return {
        canStart: false,
        needsAttention: false,
        note: "Text Screddy once to create the Texting assistant chat.",
      };
    case "offline":
      return { canStart: false, needsAttention: false, note: "The assistant's IDE is offline." };
    case "approval":
    case "input":
    case "request":
      return {
        canStart: false,
        needsAttention: true,
        note: "The assistant is waiting on you in its chat.",
      };
    case "preparing":
    case "working":
      return { canStart: false, needsAttention: false, note: "The assistant is busy." };
    default:
      return { canStart: true, needsAttention: false, note: "Press the core to talk." };
  }
}
