import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { forgetTransfer, parseTransfers, rememberTransfer } from "./deviceTransferStore";

const move = (thread: string) => ({
  environmentId: EnvironmentId.make("cloud"),
  threadId: ThreadId.make(thread),
  label: "Cloud box",
});

it("remembers the latest place a thread moved to, and forgets on request", () => {
  let transfers = rememberTransfer({}, "mac:t1", move("first"));
  transfers = rememberTransfer(transfers, "mac:t2", move("other"));
  transfers = rememberTransfer(transfers, "mac:t1", move("second"));
  expect(transfers["mac:t1"]?.threadId).toBe("second");
  expect(forgetTransfer(transfers, "mac:t1")).toEqual({ "mac:t2": move("other") });
});

it("keeps only the newest transfers so the saved list cannot grow without limit", () => {
  let transfers = {};
  for (let index = 0; index < 205; index += 1) {
    transfers = rememberTransfer(transfers, `mac:t${index}`, move(`n${index}`));
  }
  expect(Object.keys(transfers)).toHaveLength(200);
  expect(transfers).not.toHaveProperty("mac:t0");
  expect(transfers).toHaveProperty("mac:t204");
});

it("drops saved entries it cannot read instead of trusting them", () => {
  expect(
    parseTransfers({
      good: { environmentId: "cloud", threadId: "t", label: "Cloud box" },
      bad: { environmentId: 4, threadId: "t", label: "x" },
      worse: "nope",
    }),
  ).toEqual({ good: move("t") });
  expect(parseTransfers(null)).toEqual({});
});
