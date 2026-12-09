import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadTranscript,
  ThreadId,
} from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";

/** What history a Device Transfer carried to the next machine. */
export type TransferHistory =
  | { readonly kind: "full" }
  | { readonly kind: "local"; readonly omitted: number }
  | { readonly kind: "none" };

const HEADER_BYTES = 4 * 1024;
const encoder = new TextEncoder();

/**
 * The history this device last saw, for when the source machine cannot be reached. Keeps the
 * newest items within `maxBytes`; null when this device holds none of the thread.
 */
export function localTransferTranscript(input: {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly updatedAt: DateTime.Utc;
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly maxBytes: number;
}): { readonly transcript: OrchestrationV2ThreadTranscript; readonly omitted: number } | null {
  if (input.items.length === 0) return null;
  let budget = input.maxBytes - HEADER_BYTES;
  let first = input.items.length;
  while (first > 0) {
    const size = encoder.encode(JSON.stringify(input.items[first - 1])).length + 1;
    if (size > budget) break;
    budget -= size;
    first -= 1;
  }
  if (first === input.items.length) return null;
  return {
    transcript: {
      threadId: input.threadId,
      title: input.title,
      updatedAt: input.updatedAt,
      items: input.items.slice(first),
    },
    omitted: first,
  };
}
