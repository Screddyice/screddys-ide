import { expect, it } from "vite-plus/test";

import { memoryFields, openThreads, recentThreads } from "./threads.mjs";

const row = (title: string, payload: Record<string, unknown> = {}, project = "screddys-ide") => ({
  title,
  projectTitle: project,
  updatedAt: "2026-12-02T10:00:00.000Z",
  payloadJson: JSON.stringify({ lastVisitedAt: "2026-12-02T10:00:00.000Z", ...payload }),
});

it("lists the threads still open in the sidebar, most recently visited first", () => {
  const threads = openThreads([
    {
      ...row("Old but open", { lastVisitedAt: "2026-12-01T09:00:00.000Z" }),
      updatedAt: "2026-12-01T08:00:00.000Z",
    },
    row("Settled", { settledAt: "2026-12-02T07:00:00.000Z" }),
    // Settled and then reopened counts as open again.
    row("Reopened", {
      settledAt: "2026-12-01T07:00:00.000Z",
      unsettledAt: "2026-12-02T08:00:00.000Z",
      lastVisitedAt: "2026-12-02T11:00:00.000Z",
    }),
    row("Subagent", { lineage: { parentThreadId: "parent" } }),
    row("Snoozed", { snoozedUntil: "2999-01-01T00:00:00.000Z" }),
    row("Newest", { lastVisitedAt: "2026-12-02T12:00:00.000Z", branch: "feat/x" }),
    { ...row("Unreadable"), payloadJson: "{not json" },
  ]);
  expect(threads.map((thread) => thread.title)).toEqual([
    "Newest",
    "Reopened",
    "Unreadable",
    "Old but open",
  ]);
  expect(threads[0]).toMatchObject({ project: "screddys-ide", branch: "feat/x" });
});

it("writes names only, capped, with when and where they were read", () => {
  const many = Array.from({ length: 60 }, (_, index) =>
    row(`Thread ${index}`, {
      lastVisitedAt: `2026-12-02T10:${String(index).padStart(2, "0")}:00.000Z`,
    }),
  );
  const fields = memoryFields(
    { open: openThreads(many), recent: recentThreads(many) },
    {
      hub: "Shawn's Mac",
      now: "2026-12-02T20:00:00.000Z",
    },
  );
  expect(fields.recent_threads.split("\n")).toHaveLength(15);
  expect(fields.open_thread_count).toBe(60);
  expect(fields.hub).toBe("Shawn's Mac");
  expect(fields.read_at).toBe("2026-12-02T20:00:00.000Z");
  const lines = fields.open_threads.split("\n");
  expect(lines).toHaveLength(40);
  expect(lines[0]).toBe("Thread 59 (screddys-ide)");
  // Every value is a plain string or number, which is all the memory store accepts.
  expect(Object.values(fields).every((value) => ["string", "number"].includes(typeof value))).toBe(
    true,
  );
});

it("still names where the work last was when every thread has been settled", () => {
  const rows = [
    row("Yesterday", {
      settledAt: "2026-12-01T12:00:00.000Z",
      lastVisitedAt: "2026-12-01T11:00:00.000Z",
    }),
    row("Tonight", {
      settledAt: "2026-12-02T23:00:00.000Z",
      lastVisitedAt: "2026-12-02T22:00:00.000Z",
    }),
    row("Subagent", {
      lineage: { parentThreadId: "parent" },
      lastVisitedAt: "2026-12-02T23:30:00.000Z",
    }),
  ].map((entry) => ({ ...entry, updatedAt: "2026-12-01T00:00:00.000Z" }));
  expect(openThreads(rows)).toEqual([]);
  expect(recentThreads(rows).map((thread) => thread.title)).toEqual(["Tonight", "Yesterday"]);
});
