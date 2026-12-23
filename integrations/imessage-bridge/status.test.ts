import { expect, it } from "vitest";
import { isSameTopic, summarizeUpdate, statusDigest, matchingMemory } from "./status.mjs";
import * as NodeCrypto from "node:crypto";
const thread = { threadId: "issue", title: "Public Repo Issues", status: "running" };
const record = {
  host: "mac",
  ref: NodeCrypto.createHash("sha256").update("issue").digest("hex").slice(0, 16),
  project: "Claude-Mem",
  title: thread.title,
  status: "last_known_completed",
};
it("uses only exact CMEM matches and current status", () => {
  expect(matchingMemory(thread, [{ ...record, ref: "other" }])).toBeUndefined();
  expect(matchingMemory(thread, [{ ...record, host: "src" }])).toBeUndefined();
  expect(statusDigest({ work: [thread] }, [record])).toBe(
    "Running — Claude-Mem · Public Repo Issues",
  );
});
it("keeps the blocker and decision without unrelated work or contradictory filler", () => {
  const text =
    "Three bugs are open. " +
    "There is a long list of candidate issues. ".repeat(18) +
    "Installer changes are blocked pending review. Should I check with the team? Nothing needs you right now.";
  const result = summarizeUpdate(thread, text, [record]);
  expect(result.startsWith("Public Repo Issues: Three bugs are open.")).toBe(true);
  expect(result).toContain("Installer changes are blocked pending review.");
  expect(result.endsWith("Should I check with the team?")).toBe(true);
  expect(result.length).toBeLessThan(400);
});
it("does not guess a subject for an assistant report or drop an approval", () => {
  expect(summarizeUpdate({ title: "" }, "Approve this?", [record])).toBe("Approve this?");
  expect(summarizeUpdate({ title: "We are using grok for archi..." }, "Sync failed.", [])).toBe(
    "Sync failed.",
  );
});
it("keeps waiting work before recent completions and never treats a goal as a result", () => {
  const msg = statusDigest(
    {
      waiting: [{ title: "Deploy", need: "Needs review" }],
      finished: [{ title: "Website", outcome: "Publish production" }],
    },
    [],
  );
  expect(msg.startsWith("Deploy — Needs review")).toBe(true);
  expect(msg).not.toContain("Publish production");
});

it("identifies a named assistant report only when there is a unique thread", async () => {
  const { reportThread } = await import("./status.mjs");
  const report =
    "Work on Public Repo Issues: Three bugs remain. The proxy fix is on hold. Should I pick another?";
  const owner = reportThread(report, [thread, { title: "Meeting archive", threadId: "other" }]);
  expect(owner).toEqual(thread);
  expect(reportThread(report, [thread, { ...thread, threadId: "other" }])).toBeUndefined();
  expect(reportThread("Anything new?", [thread])).toBeUndefined();
  expect(summarizeUpdate(thread, report, [record])).toBe(
    "Public Repo Issues: Three bugs remain. The proxy fix is on hold. Should I pick another?",
  );
});

it("keeps the concrete proposal a question refers to", () => {
  const result = summarizeUpdate(
    thread,
    "I checked the list. Three bugs remain. I suggest the proxy fix. Installer work is on hold. Should I start on that one? Also, should I edit the README?",
    [record],
  );
  expect(result).toContain(
    "Three bugs remain. I suggest the proxy fix. Installer work is on hold. Should I start on that one?",
  );
  expect(result).not.toContain("README");
});

it("leaves the title off when the last text was about the same chat", () => {
  expect(summarizeUpdate(thread, "The proxy fix is merged.", [record], { named: false })).toBe(
    "The proxy fix is merged.",
  );
  const report = "Public Repo Issues: The proxy fix is merged.";
  expect(summarizeUpdate(thread, report, [record], { named: false })).toBe(
    "The proxy fix is merged.",
  );
});

it("uses the project only when the chat has no usable title", () => {
  const untitled = { ...thread, title: "We are using grok for archi..." };
  const memory = { ...record, title: untitled.title };
  expect(summarizeUpdate(untitled, "Sync failed.", [memory])).toBe("Claude-Mem: Sync failed.");
});

it("counts as the same topic only while that text is still the latest and recent", () => {
  const now = Date.UTC(2026, 11, 15, 20);
  const last = { threadId: "issue", text: "Three bugs remain.", at: now - 60_000 };
  expect(isSameTopic(last, "issue", "Three bugs remain.", now)).toBe(true);
  expect(isSameTopic(last, "other", "Three bugs remain.", now)).toBe(false);
  expect(isSameTopic(last, "issue", "The deploy is done.", now)).toBe(false);
  expect(isSameTopic(last, "issue", "Three bugs remain.", now + 4 * 60 * 60_000)).toBe(false);
  expect(isSameTopic(undefined, "issue", "", now)).toBe(false);
});

it.each([
  [
    "I checked the logs. The deploy is live and users can sign in again. Latency is back to normal. The dashboard looks fine.",
    "The deploy is live and users can sign in again.",
  ],
  [
    "I looked at the failing tests. Two of them were caused by a stale snapshot. I updated the snapshot and the suite is green now. The change is on the branch.",
    "I updated the snapshot and the suite is green now.",
  ],
  [
    "We reviewed the migration. It ran on staging without errors. The data checks match. Nothing else changed.",
    "It ran on staging without errors.",
  ],
])("keeps the result when a long update opens with what was checked", (text, outcome) => {
  expect(summarizeUpdate(thread, text, [record])).toContain(outcome);
});
