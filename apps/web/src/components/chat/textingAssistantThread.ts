/** The title the iMessage bridge gives every chat it opens for Shawn's texts. */
const TEXTING_ASSISTANT_TITLE = "Texting assistant";

/**
 * Those chats are private. Work lists and counts leave them out. Jarvis still
 * finds the newest live one by this same title.
 */
export function isTextingAssistantThread(thread: { readonly title: string }): boolean {
  return thread.title.trim().toLowerCase() === TEXTING_ASSISTANT_TITLE.toLowerCase();
}
