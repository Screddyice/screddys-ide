import { type OrchestrationV2ProjectedTurnItem, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { localTransferTranscript } from "./deviceTransferHistory";

const row = (position: number, text: string) =>
  ({
    position,
    item: { type: "user_message", text },
  }) as unknown as OrchestrationV2ProjectedTurnItem;

const base = {
  threadId: ThreadId.make("thread"),
  title: "Fix the voice button",
  updatedAt: DateTime.makeUnsafe("2026-12-08T00:00:00.000Z"),
};

it("keeps this device's newest history within the size limit and counts what it left out", () => {
  const items = [0, 1, 2, 3].map((position) => row(position, "x".repeat(1_000)));
  const kept = localTransferTranscript({ ...base, items, maxBytes: 4 * 1024 + 2_200 });
  expect(kept?.transcript.items.map((item) => item.position)).toEqual([2, 3]);
  expect(kept?.omitted).toBe(2);
  expect(localTransferTranscript({ ...base, items, maxBytes: 1_000_000 })?.omitted).toBe(0);
});

it("carries nothing when this device never saw the thread or not even its last item fits", () => {
  expect(localTransferTranscript({ ...base, items: [], maxBytes: 1_000_000 })).toBeNull();
  expect(
    localTransferTranscript({
      ...base,
      items: [row(0, "x".repeat(10_000))],
      maxBytes: 4 * 1024 + 100,
    }),
  ).toBeNull();
});
