// Which IDE threads count as "open", and what is written to memory about them.

const MAX_NAMES = 40;

const readPayload = (json) => {
  try {
    return JSON.parse(json) ?? {};
  } catch {
    return {};
  }
};

const MAX_RECENT = 15;

const describe = ({ row, payload }) => ({
  title: row.title,
  project: row.projectTitle ?? null,
  branch: typeof payload.branch === "string" ? payload.branch : null,
  lastActive:
    typeof payload.lastVisitedAt === "string" && payload.lastVisitedAt > row.updatedAt
      ? payload.lastVisitedAt
      : row.updatedAt,
});
const newestFirst = (a, b) => b.lastActive.localeCompare(a.lastActive);
const topLevel = (rows) =>
  rows
    .map((row) => ({ row, payload: readPayload(row.payloadJson) }))
    .filter(({ payload }) => !payload.lineage?.parentThreadId);

/** Top-level threads the sidebar still shows as active: not settled, not snoozed. */
export function openThreads(rows, now = new Date().toISOString()) {
  return topLevel(rows)
    .filter(({ payload }) => {
      if (typeof payload.snoozedUntil === "string" && payload.snoozedUntil > now) return false;
      const settled = typeof payload.settledAt === "string" ? payload.settledAt : null;
      const reopened = typeof payload.unsettledAt === "string" ? payload.unsettledAt : null;
      return settled === null || (reopened !== null && reopened > settled);
    })
    .map(describe)
    .toSorted(newestFirst);
}

/** The threads last looked at or worked in, settled or not: where the work most recently was. */
export function recentThreads(rows) {
  return topLevel(rows).map(describe).toSorted(newestFirst).slice(0, MAX_RECENT);
}

const names = (threads) =>
  threads
    .map((thread) => (thread.project ? `${thread.title} (${thread.project})` : thread.title))
    .join("\n");

/** Names and projects only: no prompts, replies or paths leave the IDE's database. */
export function memoryFields({ open, recent }, { hub, now }) {
  return {
    hub,
    read_at: now,
    open_thread_count: open.length,
    open_threads: names(open.slice(0, MAX_NAMES)),
    recent_threads: names(recent),
  };
}
