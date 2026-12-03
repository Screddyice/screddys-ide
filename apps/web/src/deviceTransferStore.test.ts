import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  forgetTransfer,
  parseTransfers,
  rememberTransfer,
  transferDestination,
} from "./deviceTransferStore";

const move = (thread: string) => ({
  environmentId: EnvironmentId.make("cloud"),
  threadId: ThreadId.make(thread),
  label: "Cloud box",
});

it("keeps earlier destinations, so an abandoned second transfer cannot hide a sent one", () => {
  let transfers = rememberTransfer({}, "mac:t1", move("sent"));
  transfers = rememberTransfer(transfers, "mac:t2", move("other"));
  transfers = rememberTransfer(transfers, "mac:t1", move("abandoned-draft"));
  expect(transfers["mac:t1"]?.map((entry) => entry.threadId)).toEqual(["abandoned-draft", "sent"]);
  // The newest destination that actually became a thread is the one to show.
  const exists = (sent: ReadonlySet<string>) =>
    transferDestination(transfers["mac:t1"] ?? [], (entry) => sent.has(entry.threadId))?.threadId;
  expect(exists(new Set(["sent"]))).toBe("sent");
  expect(exists(new Set(["sent", "abandoned-draft"]))).toBe("abandoned-draft");
  expect(exists(new Set())).toBeUndefined();
  expect(forgetTransfer(transfers, "mac:t1")).toEqual({ "mac:t2": [move("other")] });
});

it("keeps at most three destinations per thread", () => {
  let transfers = {};
  for (const name of ["a", "b", "c", "d"])
    transfers = rememberTransfer(transfers, "mac:t1", move(name));
  expect(
    Object.values(transfers)
      .flat()
      .map((entry) => (entry as { threadId: string }).threadId),
  ).toEqual(["d", "c", "b"]);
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
      good: [{ environmentId: "cloud", threadId: "t", label: "Cloud box" }, { nope: true }],
      // The first version saved one destination per thread, not a list.
      old: { environmentId: "cloud", threadId: "t", label: "Cloud box" },
      bad: [{ environmentId: 4, threadId: "t", label: "x" }],
      worse: "nope",
    }),
  ).toEqual({ good: [move("t")], old: [move("t")] });
  expect(parseTransfers(null)).toEqual({});
});
