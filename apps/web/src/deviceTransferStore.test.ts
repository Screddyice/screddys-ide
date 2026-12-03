import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  forgetTransfer,
  markTransferSent,
  parseTransfers,
  rememberTransfer,
  transferDestination,
  unconfirmedSeenDestination,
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

it("keeps at most three destinations per thread, giving up unsent drafts before a sent one", () => {
  const ids = (transfers: Record<string, ReadonlyArray<{ threadId: string }>>) =>
    transfers["mac:t1"]?.map((entry) => entry.threadId);
  let transfers = rememberTransfer({}, "mac:t1", move("sent"));
  // Three abandoned drafts in a row must not push the sent destination out.
  for (const name of ["draft-1", "draft-2", "draft-3"]) {
    transfers = rememberTransfer(
      transfers,
      "mac:t1",
      move(name),
      (entry) => entry.threadId === "sent",
    );
  }
  expect(ids(transfers)).toEqual(["draft-3", "draft-2", "sent"]);
  // Once seen as sent it stays, whatever can be looked up later.
  transfers = rememberTransfer(transfers, "mac:t1", move("draft-4"));
  expect(ids(transfers)).toEqual(["draft-4", "draft-3", "sent"]);
  // With nothing ever sent, the oldest simply falls off.
  let drafts = {};
  for (const name of ["a", "b", "c", "d"]) drafts = rememberTransfer(drafts, "mac:t1", move(name));
  expect(ids(drafts)).toEqual(["d", "c", "b"]);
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

it("never forgets a destination once it has been seen as a thread, even while it is unreachable", () => {
  let transfers = rememberTransfer({}, "mac:t1", move("sent"));
  // Seen as a real thread once, for example while the user was working in it.
  transfers = markTransferSent(transfers, EnvironmentId.make("cloud"), ThreadId.make("sent"));
  expect(markTransferSent(transfers, EnvironmentId.make("cloud"), ThreadId.make("sent"))).toBe(
    transfers,
  );
  // Later that machine is disconnected, so nothing can vouch for it, and three drafts are abandoned.
  for (const name of ["draft-1", "draft-2", "draft-3"]) {
    transfers = rememberTransfer(transfers, "mac:t1", move(name), () => false);
  }
  expect(transfers["mac:t1"]?.map((entry) => entry.threadId)).toEqual([
    "draft-3",
    "draft-2",
    "sent",
  ]);
  // It is still the destination to show, although it cannot be looked up right now.
  expect(transferDestination(transfers["mac:t1"] ?? [], () => false)?.threadId).toBe("sent");
  // The flag survives being saved and loaded.
  expect(parseTransfers(JSON.parse(JSON.stringify(transfers)))["mac:t1"]?.[2]?.sent).toBe(true);
});

it("saves a destination it sees from the original thread, so the notice outlives a disconnect", () => {
  // Saved before destinations carried a "sent" mark, as existing installs have them.
  let transfers = parseTransfers({
    "mac:t1": [{ environmentId: "cloud", threadId: "done", label: "Cloud box" }],
  });
  const destinations = () => transfers["mac:t1"] ?? [];
  // Opening the original thread while the destination is reachable finds it by lookup.
  const seen = unconfirmedSeenDestination(destinations(), () => true);
  expect(seen?.threadId).toBe("done");
  if (seen) transfers = markTransferSent(transfers, seen.environmentId, seen.threadId);
  // Nothing left to save, so the view does not write again.
  expect(unconfirmedSeenDestination(destinations(), () => true)).toBeUndefined();
  // The destination then disconnects before anything else happens: the notice still has it.
  expect(transferDestination(destinations(), () => false)?.threadId).toBe("done");
  // A destination that cannot be looked up is never marked.
  expect(unconfirmedSeenDestination([move("draft")], () => false)).toBeUndefined();
});
