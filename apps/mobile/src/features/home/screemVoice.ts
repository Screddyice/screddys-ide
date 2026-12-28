import type { OrchestrationV2Run, OrchestrationV2ConversationMessage } from "@t3tools/contracts";
import type { DesktopSnapshot } from "./desktopSnapshot";

export function voiceReply(
  id: string,
  runs: readonly Pick<OrchestrationV2Run, "id" | "userMessageId" | "status">[],
  messages: readonly Pick<
    OrchestrationV2ConversationMessage,
    "runId" | "role" | "text" | "streaming"
  >[],
) {
  const run = runs.find((r) => r.userMessageId === id);
  if (!run) return null;
  switch (run.status) {
    case "failed":
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "This request stopped. Open the assistant thread for details.";
    case "completed":
      return (
        messages
          .findLast(
            (m) => m.runId === run.id && m.role === "assistant" && !m.streaming && m.text.trim(),
          )
          ?.text.trim() || "The assistant finished without a text reply."
      );
    default:
      return null;
  }
}

export function localAnswer(text: string, snapshot: DesktopSnapshot | null) {
  const request = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "");

  if (/^(read|show|list)( my)? (top )?(priorities|tasks)$/.test(request)) {
    if (!snapshot) return "No recent Mac snapshot.";
    const items = request.endsWith("tasks") ? snapshot.tasks : snapshot.priorities;
    return items === null
      ? "This feed is unavailable."
      : items
          .slice(0, 5)
          .map((i) => i.title)
          .join(". ") || "No open items.";
  }
  if (/^(read|show)( my)? (physical )?health( summary)?$/.test(request))
    return (
      snapshot?.health
        ?.slice(0, 3)
        .map((i) => i.source + " " + i.title)
        .join(". ") || "No recent health entries."
    );
  return null;
}
